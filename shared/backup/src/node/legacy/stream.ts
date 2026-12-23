import {
  createReadStream,
  createWriteStream,
  promises as fs,
  type WriteStream,
} from "node:fs";
import { join } from "node:path";
import { createUnzip } from "node:zlib";
import { Unpackr } from "msgpackr";
import settings from "../../../../protocol/settings.ts";
import type { JsonPrimitive } from "../../../../protocol/json.ts";
import type { LegacyBackupSqlRecord } from "../../format/legacyRecords.ts";
import {
  LEGACY_COMPRESSED_DATABASE_HEADER_BYTES,
  LEGACY_RAW_DATABASE_HEADER_BYTES,
  LEGACY_STREAM_COMPRESSED_DATABASE_HEADER_BYTES,
} from "../../format/legacyHeaders.ts";
import { RecordTierWriter, writeToStream } from "./streamTiers.ts";
import {
  AsyncByteReader,
  consumeValue,
  uint16,
  uint32,
} from "./streamCodecs.ts";

const RAW_HEADER = Buffer.from(LEGACY_RAW_DATABASE_HEADER_BYTES);
const COMPRESSED_HEADER = Buffer.from(LEGACY_COMPRESSED_DATABASE_HEADER_BYTES);
const STREAM_COMPRESSED_HEADER = Buffer.from(
  LEGACY_STREAM_COMPRESSED_DATABASE_HEADER_BYTES,
);

const LEGACY_PERSONA_MIRROR_KEYS = new Set<string>(
  settings.LEGACY_PERSONA_MIRROR_KEYS,
);
const unpackr = new Unpackr({ int64AsType: "number", useRecords: false });

/** Object-shaped MessagePack value decoded from a legacy backup stream. */
type LegacyStreamObject = { [key: string]: LegacyStreamValue };

/** Decoded MessagePack value from a legacy backup stream. */
type LegacyStreamValue =
  | JsonPrimitive
  | Uint8Array
  | LegacyStreamValue[]
  | LegacyStreamObject;

function parseLegacyStreamArray(
  value: readonly LegacyStreamValue[],
): LegacyStreamValue[] | null {
  const items: LegacyStreamValue[] = [];
  for (const item of value) {
    const parsed = parseLegacyStreamValue(item);
    if (parsed === null) return null;
    items.push(parsed);
  }
  return items;
}

function parseLegacyStreamRecordShape(
  value: object,
): LegacyStreamObject | null {
  const record: LegacyStreamObject = {};
  for (const [key, item] of Object.entries(value)) {
    const parsed = parseLegacyStreamValue(item);
    if (parsed === null) return null;
    record[key] = parsed;
  }
  return record;
}

/** Deep runtime shape parser for decoded MessagePack values. */
function parseLegacyStreamValue(value: unknown): LegacyStreamValue | null {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    value instanceof Uint8Array
  ) {
    return value;
  }
  if (Array.isArray(value)) return parseLegacyStreamArray(value);
  if (typeof value === "object") return parseLegacyStreamRecordShape(value);
  return null;
}

/** Object-shaped view of a decoded MessagePack value, or null. */
function parseLegacyStreamRecord(
  value: LegacyStreamValue,
): LegacyStreamObject | null {
  if (typeof value !== "object" || value === null) return null;
  if (value instanceof Uint8Array || Array.isArray(value)) return null;
  return value;
}

export class LegacyBackupStreamingUnsupportedError extends Error {
  readonly code: "unsupported_legacy_format" | "portable_branch_graphs_present";
  constructor(
    message: string,
    code:
      | "unsupported_legacy_format"
      | "portable_branch_graphs_present" = "unsupported_legacy_format",
  ) {
    super(message);
    this.code = code;
    this.name = "LegacyBackupStreamingUnsupportedError";
  }
}

export interface StreamLegacyBackupOptions {
  outputPath: string;
  encodeRecord: (record: LegacyBackupSqlRecord) => unknown;
  idFactory: () => string;
  sourceRevision?: number;
  onProgress?: (progress: {
    records: number;
    phase: "reading" | "characters" | "chats" | "messages" | "finalizing";
  }) => void;
}

export interface StreamLegacyBackupResult {
  sourceRevision: number;
  recordCount: number;
  outputPath: string;
}

async function readValueBytes(reader: AsyncByteReader): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  await consumeValue(reader, (bytes) => {
    const copy = bytes.slice();
    chunks.push(copy);
    total += copy.length;
  });
  if (chunks.length === 1) return chunks[0];
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
}

async function decodeValue(
  reader: AsyncByteReader,
): Promise<LegacyStreamValue> {
  const decoded: unknown = unpackr.decode(await readValueBytes(reader));
  const value = parseLegacyStreamValue(decoded);
  if (value === null) {
    throw new Error(
      "Legacy backup database contains an unsupported MessagePack value",
    );
  }

  return value;
}

interface ContainerCountRead {
  prefix: number;
  count: number | null;
}

async function readArrayCount(
  reader: AsyncByteReader,
): Promise<ContainerCountRead> {
  const prefix = await reader.readByte();
  if (prefix >= 0x90 && prefix <= 0x9f) {
    return { prefix, count: prefix & 0x0f };
  }
  if (prefix === 0xdc) {
    return { prefix, count: uint16(await reader.readExact(2)) };
  }
  if (prefix === 0xdd) {
    return { prefix, count: uint32(await reader.readExact(4)) };
  }
  return { prefix, count: null };
}

async function readMapCount(
  reader: AsyncByteReader,
): Promise<ContainerCountRead> {
  const prefix = await reader.readByte();
  if (prefix >= 0x80 && prefix <= 0x8f) {
    return { prefix, count: prefix & 0x0f };
  }
  if (prefix === 0xde) {
    return { prefix, count: uint16(await reader.readExact(2)) };
  }
  if (prefix === 0xdf) {
    return { prefix, count: uint32(await reader.readExact(4)) };
  }
  return { prefix, count: null };
}

async function readContainerCount(
  reader: AsyncByteReader,
  kind: "array" | "map",
): Promise<number> {
  const read =
    kind === "array"
      ? await readArrayCount(reader)
      : await readMapCount(reader);
  if (read.count === null) {
    throw new Error(
      `Expected MessagePack ${kind}, got 0x${read.prefix.toString(16)}`,
    );
  }
  return read.count;
}

async function readString(reader: AsyncByteReader): Promise<string> {
  const value = await decodeValue(reader);
  if (typeof value !== "string") {
    throw new Error("Expected a MessagePack string key");
  }

  return value;
}

async function copyValueToFile(
  reader: AsyncByteReader,
  filePath: string,
): Promise<void> {
  const output = createWriteStream(filePath, { flags: "wx", mode: 0o600 });
  const done = new Promise<void>((resolveDone, rejectDone) => {
    output.once("finish", resolveDone);
    output.once("error", rejectDone);
  });
  try {
    await consumeValue(reader, async (bytes) => {
      await writeToStream(output, bytes);
    });
    output.end();
    await done;
  } catch (error) {
    output.destroy();
    await fs.rm(filePath, { force: true }).catch(() => {});
    throw error;
  }
}

function messageData(message: LegacyStreamObject): LegacyStreamObject {
  const data = { ...message };
  delete data.chatId;
  return data;
}

function parseValidId(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0) return null;
  return value;
}

async function createMessagePackSource(
  filePath: string,
): Promise<AsyncIterable<Uint8Array>> {
  const handle = await fs.open(filePath, "r");
  const header = Buffer.alloc(COMPRESSED_HEADER.length);
  try {
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    if (bytesRead < header.length) {
      throw new LegacyBackupStreamingUnsupportedError(
        "Legacy backup database is too short",
      );
    }
  } finally {
    await handle.close();
  }

  if (
    header.equals(COMPRESSED_HEADER) ||
    header.equals(STREAM_COMPRESSED_HEADER)
  ) {
    return createReadStream(filePath, {
      start: COMPRESSED_HEADER.length,
      highWaterMark: 256 * 1024,
    }).pipe(createUnzip());
  }

  if (header.equals(RAW_HEADER)) {
    return createReadStream(filePath, {
      start: RAW_HEADER.length,
      highWaterMark: 256 * 1024,
    });
  }

  throw new LegacyBackupStreamingUnsupportedError(
    "Legacy backup database format requires the compatibility decoder",
  );
}

interface ParseContext {
  directory: string;
  tiers: RecordTierWriter;
  idFactory: () => string;
  onProgress?: StreamLegacyBackupOptions["onProgress"];
  characterCount: number;
  chatCount: number;
  messageCount: number;
}

interface MessagesRecordsOptions {
  temp: WriteStream;
  chatId: string;
  context: ParseContext;
  count: number;
}

async function parseMessageRecords(
  reader: AsyncByteReader,
  options: MessagesRecordsOptions,
): Promise<string[]> {
  const { temp, chatId, context, count } = options;
  const seen = new Set<string>();
  const ids: string[] = [];

  for (let position = 0; position < count; position++) {
    const message = await decodeValue(reader);
    const record = parseLegacyStreamRecord(message);
    if (!record) {
      throw new Error("Legacy chat message must be an object");
    }

    let id = parseValidId(record.chatId) ?? context.idFactory();
    while (seen.has(id)) id = context.idFactory();
    seen.add(id);
    ids.push(id);

    const sqlRecord: LegacyBackupSqlRecord = {
      type: "message",
      chatId,
      id,
      position,
      ...(position > 0 ? { parentMessageId: ids[position - 1] } : {}),
      originBranchId: "root",
      data: messageData(record),
    };
    await writeToStream(
      temp,
      `${JSON.stringify(context.tiers.encode(sqlRecord))}\n`,
    );
    context.messageCount++;
    if (context.messageCount % 128 === 0) {
      context.onProgress?.({
        records: context.tiers.recordCount + context.messageCount,
        phase: "messages",
      });
    }
  }
  return ids;
}

async function writeMessageBranchRecords(
  tiers: RecordTierWriter,
  chatId: string,
  ids: string[],
): Promise<void> {
  await tiers.write("message", {
    type: "branch",
    chatId,
    data: {
      id: "root",
      chatId,
      reason: "root",
      createdAt: 0,
      ...(ids.length > 0 ? { headMessageId: ids[ids.length - 1] } : {}),
    },
  });
  await tiers.write("message", {
    type: "active-branch",
    chatId,
    branchId: "root",
  });
}

async function parseMessagesFile(
  filePath: string,
  chatId: string,
  context: ParseContext,
): Promise<void> {
  const reader = new AsyncByteReader(createReadStream(filePath));
  const count = await readContainerCount(reader, "array");
  const tempPath = join(
    context.directory,
    `legacy-chat-${context.chatCount}-messages.ndjson`,
  );
  const temp = createWriteStream(tempPath, { flags: "wx", mode: 0o600 });
  const tempDone = new Promise<void>((resolveDone, rejectDone) => {
    temp.once("finish", resolveDone);
    temp.once("error", rejectDone);
  });

  try {
    const ids = await parseMessageRecords(reader, {
      temp,
      chatId,
      context,
      count,
    });
    if (await reader.hasMore()) {
      throw new Error("Legacy message array contains trailing data");
    }

    temp.end();
    await tempDone;

    await writeMessageBranchRecords(context.tiers, chatId, ids);
    await context.tiers.appendRawMessageFile(tempPath);
    context.tiers.recordCount += count;
  } finally {
    if (!temp.destroyed) temp.destroy();
    await fs.rm(tempPath, { force: true }).catch(() => {});
  }
}

interface ChatFieldsResult {
  data: LegacyStreamObject;
  chatId: string | null;
  messagesPath: string | null;
}

function isSkippedChatField(key: string): boolean {
  return (
    key === "messagesLoaded" ||
    key === "messagesFullyLoaded" ||
    key === "detailsLoaded"
  );
}

async function readChatFields(
  reader: AsyncByteReader,
  context: ParseContext,
): Promise<ChatFieldsResult> {
  const fields = await readContainerCount(reader, "map");
  const data: LegacyStreamObject = {};
  let chatId: string | null = null;
  let messagesPath: string | null = null;

  for (let i = 0; i < fields; i++) {
    const key = await readString(reader);
    if (key === "message") {
      messagesPath = join(
        context.directory,
        `legacy-chat-${context.chatCount}-messages.msgpack`,
      );
      await copyValueToFile(reader, messagesPath);
      continue;
    }
    const value = await decodeValue(reader);
    if (key === "id") {
      const id = parseValidId(value);
      if (id !== null) chatId = id;
      continue;
    }
    if (isSkippedChatField(key)) continue;

    data[key] = value;
  }

  return { data, chatId, messagesPath };
}

async function writeInlineChatBranch(
  tiers: RecordTierWriter,
  chatId: string,
): Promise<void> {
  await tiers.write("message", {
    type: "branch",
    chatId,
    data: {
      id: "root",
      chatId,
      reason: "root",
      createdAt: 0,
    },
  });
  await tiers.write("message", {
    type: "active-branch",
    chatId,
    branchId: "root",
  });
}

async function parseChat(
  reader: AsyncByteReader,
  characterId: string,
  position: number,
  context: ParseContext,
): Promise<void> {
  const { data, chatId: parsedChatId, messagesPath } =
    await readChatFields(reader, context);
  const chatId = parsedChatId ?? context.idFactory();
  await context.tiers.write("chat", {
    type: "chat",
    characterId,
    position,
    id: chatId,
    data,
  });
  context.chatCount++;

  if (messagesPath) {
    try {
      await parseMessagesFile(messagesPath, chatId, context);
    } finally {
      await fs.rm(messagesPath, { force: true }).catch(() => {});
    }
  } else {
    await writeInlineChatBranch(context.tiers, chatId);
  }

  context.onProgress?.({
    records: context.tiers.recordCount,
    phase: "chats",
  });
}

async function parseChatsFile(
  filePath: string,
  characterId: string,
  context: ParseContext,
): Promise<void> {
  const reader = new AsyncByteReader(createReadStream(filePath));
  const count = await readContainerCount(reader, "array");
  for (let position = 0; position < count; position++) {
    await parseChat(reader, characterId, position, context);
  }

  if (await reader.hasMore()) {
    throw new Error("Legacy chat array contains trailing data");
  }
}

async function parseCharacter(
  reader: AsyncByteReader,
  position: number,
  context: ParseContext,
): Promise<void> {
  const fields = await readContainerCount(reader, "map");
  const data: LegacyStreamObject = {};
  let characterId: string | null = null;
  let chatsPath: string | null = null;
  const characterIndex = context.characterCount++;

  for (let i = 0; i < fields; i++) {
    const key = await readString(reader);
    if (key === "chats") {
      chatsPath = join(
        context.directory,
        `legacy-character-${characterIndex}-chats.msgpack`,
      );
      await copyValueToFile(reader, chatsPath);
      continue;
    }

    const value = await decodeValue(reader);
    if (key === "chaId") {
      const id = parseValidId(value);
      if (id !== null) characterId = id;
      continue;
    }
    if (key === "detailsLoaded") continue;
    data[key] = value;
  }

  characterId ??= context.idFactory();
  await context.tiers.write("character", {
    type: "character",
    position,
    id: characterId,
    data,
  });

  if (chatsPath) {
    try {
      await parseChatsFile(chatsPath, characterId, context);
    } finally {
      await fs.rm(chatsPath, { force: true }).catch(() => {});
    }
  }

  context.onProgress?.({
    records: context.tiers.recordCount,
    phase: "characters",
  });
}

async function parseCharacters(
  reader: AsyncByteReader,
  context: ParseContext,
): Promise<void> {
  const count = await readContainerCount(reader, "array");
  for (let position = 0; position < count; position++) {
    await parseCharacter(reader, position, context);
  }
}

async function parseModules(
  reader: AsyncByteReader,
  context: ParseContext,
): Promise<void> {
  const count = await readContainerCount(reader, "array");
  for (let position = 0; position < count; position++) {
    const data = await decodeValue(reader);
    const dataRecord = parseLegacyStreamRecord(data);
    const existingId = dataRecord ? parseValidId(dataRecord.id) : null;
    const id = existingId ?? context.idFactory();
    if (dataRecord) dataRecord.id = id;
    await context.tiers.write("root", {
      type: "module",
      position,
      id,
      data,
    });
  }
}

async function parsePluginStorage(
  reader: AsyncByteReader,
  context: ParseContext,
): Promise<void> {
  const count = await readContainerCount(reader, "map");
  for (let i = 0; i < count; i++) {
    const key = await readString(reader);
    const value = await decodeValue(reader);
    await context.tiers.write("root", {
      type: "plugin-storage",
      key,
      value,
    });
  }
}

function activePresetIndex(value: unknown, count: number): number {
  if (count <= 0) return -1;
  const numeric = Number(value) || 0;
  return Math.max(0, Math.min(numeric, count - 1));
}

interface RootParseState {
  presets: LegacyStreamValue[];
  botPresetsId: unknown;
  existingActivePresetId: unknown;
  moduleIntegration: unknown;
  portableBranchGraphsPresent: boolean;
}

const EXCLUDED_ROOT_SETTINGS = new Set([
  "characters",
  "modules",
  "botPresets",
  "botPresetsId",
  "pluginCustomStorage",
  "isSql",
]);

async function collectPresets(
  reader: AsyncByteReader,
  state: RootParseState,
): Promise<void> {
  const count = await readContainerCount(reader, "array");
  for (let position = 0; position < count; position++) {
    state.presets.push(await decodeValue(reader));
  }
}

async function parseRootSpecialField(
  reader: AsyncByteReader,
  context: ParseContext,
  state: RootParseState,
  key: string,
): Promise<boolean> {
  if (key === "characters") {
    await parseCharacters(reader, context);
    return true;
  }
  if (key === "modules") {
    await parseModules(reader, context);
    return true;
  }
  if (key === "pluginCustomStorage") {
    await parsePluginStorage(reader, context);
    return true;
  }
  if (key === "botPresets") {
    await collectPresets(reader, state);
    return true;
  }
  if (key === "botPresetsId") {
    state.botPresetsId = await decodeValue(reader);
    return true;
  }
  if (key === "activeBotPresetId") {
    state.existingActivePresetId = await decodeValue(reader);
    return true;
  }
  if (key === "haejeokBranchGraphs") {
    state.portableBranchGraphsPresent = true;
    await consumeValue(reader, async () => {});
    return true;
  }
  return false;
}

async function parseRootSettingField(
  reader: AsyncByteReader,
  context: ParseContext,
  state: RootParseState,
  key: string,
): Promise<void> {
  const value = await decodeValue(reader);
  if (key === "moduleIntergration") state.moduleIntegration = value;
  if (
    EXCLUDED_ROOT_SETTINGS.has(key) ||
    LEGACY_PERSONA_MIRROR_KEYS.has(key)
  ) {
    return;
  }

  await context.tiers.write("root", {
    type: "setting",
    key,
    value,
  });
}

function presetRecordData(
  original: LegacyStreamValue,
  moduleIntegration: unknown,
  isActive: boolean,
): LegacyStreamValue {
  if (isActive && typeof moduleIntegration === "string") {
    const record = parseLegacyStreamRecord(original);
    if (record) return { ...record, moduleIntergration: moduleIntegration };
  }
  return original;
}

async function writePresetTail(
  context: ParseContext,
  state: RootParseState,
): Promise<void> {
  if (state.presets.length === 0) {
    if (state.existingActivePresetId !== undefined) {
      await context.tiers.write("root", {
        type: "setting",
        key: "activeBotPresetId",
        value: state.existingActivePresetId,
      });
    }
    return;
  }

  const ids = state.presets.map(() => context.idFactory());
  const active = activePresetIndex(state.botPresetsId, state.presets.length);
  await context.tiers.write("root", {
    type: "setting",
    key: "activeBotPresetId",
    value: ids[active],
  });
  for (let position = 0; position < state.presets.length; position++) {
    await context.tiers.write("root", {
      type: "preset",
      position,
      id: ids[position],
      data: presetRecordData(
        state.presets[position],
        state.moduleIntegration,
        position === active,
      ),
    });
  }
}

async function parseLegacyRoot(
  reader: AsyncByteReader,
  context: ParseContext,
  sourceRevision: number,
): Promise<void> {
  const fields = await readContainerCount(reader, "map");
  const state: RootParseState = {
    presets: [],
    botPresetsId: 0,
    existingActivePresetId: undefined,
    moduleIntegration: undefined,
    portableBranchGraphsPresent: false,
  };

  await context.tiers.write("root", {
    type: "meta",
    formatVersion: 1,
    revision: sourceRevision,
  });

  for (let i = 0; i < fields; i++) {
    const key = await readString(reader);
    if (await parseRootSpecialField(reader, context, state, key)) continue;
    await parseRootSettingField(reader, context, state, key);
  }

  if (state.portableBranchGraphsPresent) {
    throw new LegacyBackupStreamingUnsupportedError(
      "Portable branch graphs require the compatibility decoder",
      "portable_branch_graphs_present",
    );
  }

  await writePresetTail(context, state);
}

function legacyDirectoryPrefix(filePath: string): string {
  return filePath.includes("/")
    ? filePath.slice(0, filePath.lastIndexOf("/") + 1)
    : "";
}

function createParseContext(
  directory: string,
  tiers: RecordTierWriter,
  options: StreamLegacyBackupOptions,
): ParseContext {
  return {
    directory,
    tiers,
    idFactory: options.idFactory,
    onProgress: options.onProgress,
    characterCount: 0,
    chatCount: 0,
    messageCount: 0,
  };
}

export async function streamLegacyBackupDatabaseToSqlNdjson(
  filePath: string,
  options: StreamLegacyBackupOptions,
): Promise<StreamLegacyBackupResult> {
  const sourceRevision = Math.max(
    0,
    Number.isSafeInteger(options.sourceRevision)
      ? Number(options.sourceRevision)
      : 0,
  );
  const directory = await fs.mkdtemp(
    join(legacyDirectoryPrefix(filePath), ".legacy-risu-stream-"),
  );
  const tiers = new RecordTierWriter(
    directory,
    options.outputPath,
    options.encodeRecord,
  );
  const context = createParseContext(directory, tiers, options);

  try {
    const source = await createMessagePackSource(filePath);
    const reader = new AsyncByteReader(source);
    options.onProgress?.({ records: 0, phase: "reading" });
    await parseLegacyRoot(reader, context, sourceRevision);
    if (await reader.hasMore()) {
      throw new Error(
        "Legacy backup database contains trailing MessagePack data",
      );
    }

    options.onProgress?.({
      records: tiers.recordCount,
      phase: "finalizing",
    });
    await tiers.closeAndMerge();
    await tiers.cleanup();
    return {
      sourceRevision,
      recordCount: tiers.recordCount,
      outputPath: options.outputPath,
    };
  } catch (error) {
    await tiers.cleanup().catch(() => {});
    await fs.rm(options.outputPath, { force: true }).catch(() => {});
    throw error;
  } finally {
    await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}