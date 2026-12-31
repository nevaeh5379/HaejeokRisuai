import type { botPreset } from "@risuai/protocol/domain/database.ts";
import { writeLegacyPresetFields } from "../presets/legacyPresetCompatibility";
import { Packr, Unpackr, decode } from "msgpackr/index-no-eval";
import * as fflate from "fflate";
import { z } from "zod";
import { presetTemplate } from "../presets/presetDefaults";
import {
  LEGACY_COMPRESSED_DATABASE_HEADER_BYTES,
  LEGACY_RAW_DATABASE_HEADER_BYTES,
  LEGACY_STREAM_COMPRESSED_DATABASE_HEADER_BYTES,
  RISU_SAVE_BLOCK_HEADER_BYTES,
} from "@risuai/backup-core/format/legacyHeaders";

import localforage from "localforage";
import { forageStorage } from "../../core/globalApi.svelte";
import { isTauri } from "src/ts/core/platform";
import { BaseDirectory, exists, readFile } from "@tauri-apps/plugin-fs";
import { legacyDatabaseSchema } from "../database/legacyDatabaseSchema";
import {
  legacyCharacterSchema,
  legacyGroupChatSchema,
} from "../database/legacyEntitySchemas";

const packr = new Packr({
  useRecords: false,
});

const unpackr = new Unpackr({
  int64AsType: "number",
  useRecords: false,
});

const magicHeader = new Uint8Array(LEGACY_RAW_DATABASE_HEADER_BYTES);
const magicCompressedHeader = new Uint8Array(
  LEGACY_COMPRESSED_DATABASE_HEADER_BYTES,
);
const magicStreamCompressedHeader = new Uint8Array(
  LEGACY_STREAM_COMPRESSED_DATABASE_HEADER_BYTES,
);
const magicRisuSaveHeader = new Uint8Array(RISU_SAVE_BLOCK_HEADER_BYTES);

enum RisuSaveType {
  CONFIG = 0,
  ROOT = 1,
  CHARACTER_WITH_CHAT = 2,
  CHAT = 3,
  BOTPRESET = 4,
  MODULES = 5,
  REMOTE = 6,
  CHARACTER_WITHOUT_CHAT = 7,
  ROOT_COMPONENT = 8,
  PLUGINS = 9,
  LOADOUTS = 10,
  PLUGIN_STORAGE = 11,
  KV = 12,
}

const risuSaveTypeSchema = z.enum(RisuSaveType);
const directoryEntrySchema = z.strictObject({
  type: risuSaveTypeSchema,
  data: z.string(),
});
const directorySchema = z.array(z.string());
const remoteBlockSchema = z.strictObject({
  name: z.string(),
  type: risuSaveTypeSchema,
});
const upstreamSaveKvValueSchema = z.union([
  z.string(),
  z.record(z.string(), z.string()),
]);
const upstreamSaveKvSchema = z.record(z.string(), upstreamSaveKvValueSchema);
type UpstreamSaveKvValue = z.infer<typeof upstreamSaveKvValueSchema>;

const characterBlockSchema = z.union([
  legacyCharacterSchema,
  legacyGroupChatSchema,
]);

/**
 * Unwraps top-level ZodDefault/ZodPrefault wrappers so partial blocks omit defaults.
 * 부분 블록에서 기본값이 채워지지 않도록 최상위 ZodDefault/ZodPrefault 래퍼를 벗김.
 */
function stripTopLevelDefault(schema: z.ZodType): z.ZodType {
  if (schema instanceof z.ZodDefault || schema instanceof z.ZodPrefault) {
    return stripTopLevelDefault(schema.unwrap());
  }
  return schema;
}

type RootComponentVariant = z.ZodObject<{
  key: z.ZodLiteral<string>;
  data: z.ZodType;
}>;

let cachedRootBlockSchema: ReturnType<typeof buildRootBlockSchema> | undefined;
let cachedRootComponentSchema: ReturnType<typeof buildRootComponentSchema> | undefined;

/**
 * Builds the root block schema from legacy database fields without applying defaults.
 * 기본값을 적용하지 않는 레거시 데이터베이스 필드 기반 루트 블록 스키마를 생성함.
 */
function buildRootBlockSchema() {
  const shapeEntries: Array<readonly [string, z.ZodType]> = [
    ["__directory", directorySchema.optional()],
    ["upstreamSaveKV", upstreamSaveKvSchema.optional()],
  ];
  for (const [key, field] of Object.entries(legacyDatabaseSchema.shape)) {
    shapeEntries.push([key, stripTopLevelDefault(field).optional()]);
  }
  return z.object(Object.fromEntries(shapeEntries));
}

function getRootBlockSchema() {
  cachedRootBlockSchema ??= buildRootBlockSchema();
  return cachedRootBlockSchema;
}

/**
 * Builds a discriminated union schema for RisuSave ROOT_COMPONENT blocks.
 * RisuSave ROOT_COMPONENT 블록용 판별 유니온 스키마를 생성함.
 */
function buildRootComponentSchema() {
  const variants: RootComponentVariant[] = [
    z.object({
      key: z.literal("upstreamSaveKV"),
      data: upstreamSaveKvSchema,
    }),
  ];
  for (const [key, field] of Object.entries(legacyDatabaseSchema.shape)) {
    variants.push(
      z.object({
        key: z.literal(key),
        data: stripTopLevelDefault(field),
      }),
    );
  }
  const [firstVariant, ...restVariants] = variants;
  return z.discriminatedUnion("key", [firstVariant, ...restVariants]);
}

function getRootComponentSchema() {
  cachedRootComponentSchema ??= buildRootComponentSchema();
  return cachedRootComponentSchema;
}

export type DirectoryEntry = z.infer<typeof directoryEntrySchema>;
export type RemoteBlockRef = z.infer<typeof remoteBlockSchema>;

/**
 * Builds a buffer with a fixed magic header prepended.
 * 고정 매직 헤더를 앞에 붙인 버퍼를 만듦.
 */
function prependHeader(payload: Uint8Array, header: Uint8Array): Uint8Array {
  const result = new Uint8Array(payload.length + header.length);
  result.set(header, 0);
  result.set(payload, header.length);
  return result;
}

/**
 * Asynchronously compresses bytes with fflate.
 * fflate로 바이트를 비동기 압축함.
 */
function compressAsync(payload: Uint8Array): Promise<Uint8Array> {
  return new Promise<Uint8Array>((resolve, reject) => {
    fflate.compress(payload, (err, res) => {
      if (err) reject(err);
      else resolve(res);
    });
  });
}

interface GzipDecompressionStream {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<BufferSource>;
}

/**
 * Creates a gzip decompression stream, falling back to the ponyfill when native support is absent.
 * 네이티브 지원이 없을 때 ponyfill로 대체해 gzip 압축 해제 스트림을 생성함.
 */
async function createGzipDecompressionStream(): Promise<GzipDecompressionStream> {
  if (typeof DecompressionStream !== "undefined") {
    return new DecompressionStream("gzip");
  }
  const { makeDecompressionStream } =
    await import("compression-streams-polyfill/ponyfill");
  const PolyfillDecompressionStream = makeDecompressionStream(TransformStream);
  return new PolyfillDecompressionStream("gzip");
}

export function encodeRisuSaveLegacy(
  data: object,
  compression: "noCompression" | "compression" = "noCompression",
): Uint8Array {
  const encoded: Uint8Array = packr.encode(writeLegacyPresetFields(data));
  if (compression === "compression") {
    return prependHeader(fflate.compressSync(encoded), magicCompressedHeader);
  }
  return prependHeader(encoded, magicHeader);
}

export async function encodeRisuSaveLegacyAsync(
  data: object,
  compression: "noCompression" | "compression" = "noCompression",
): Promise<Uint8Array> {
  const encoded: Uint8Array = packr.encode(writeLegacyPresetFields(data));
  if (compression === "compression") {
    const compressed = await compressAsync(encoded);
    return prependHeader(compressed, magicCompressedHeader);
  }
  return prependHeader(encoded, magicHeader);
}

export type toSaveType = {
  character: string[];
  chat: [string, string][];
  botPreset: boolean;
  modules: boolean;
  loadouts: boolean;
  plugins: boolean;
  pluginCustomStorage: boolean;
};

interface SaveBlock {
  name: string;
  type: number;
  compression: boolean;
  content: string | Uint8Array;
  load?: () => Promise<{
    type: number;
    content: string | Uint8Array;
  } | null>;
}

interface BlockReadResult {
  block: SaveBlock;
  offset: number;
}

type CharacterBlockType =
  | RisuSaveType.CHARACTER_WITH_CHAT
  | RisuSaveType.CHARACTER_WITHOUT_CHAT;

interface DecodedEntry {
  readonly key: string;
  readonly value: unknown;
}

interface DecodedCharacterBlock {
  readonly type: CharacterBlockType;
  readonly name: string;
  readonly data: object;
}

interface DecodedKvEntry {
  readonly key: string;
  readonly value: UpstreamSaveKvValue;
}

interface DecodeState {
  blocks: Array<SaveBlock | undefined>;
  entries: Map<string, DecodedEntry>;
  characters: DecodedCharacterBlock[];
  kvEntries: Map<string, DecodedKvEntry>;
  loadedBlocks: Set<string>;
}

const SIMPLE_BLOCK_FIELDS = new Map<RisuSaveType, string>([
  [RisuSaveType.BOTPRESET, "botPresets"],
  [RisuSaveType.MODULES, "modules"],
  [RisuSaveType.PLUGINS, "plugins"],
  [RisuSaveType.LOADOUTS, "loadouts"],
  [RisuSaveType.PLUGIN_STORAGE, "pluginCustomStorage"],
]);

const risuSaveCacheForage = localforage.createInstance({
  name: "risuSaveCache",
});

/**
 * Reads one framed RisuSave block at the given byte offset.
 * 지정한 바이트 오프셋에서 프레임으로 감싼 RisuSave 블록 하나를 읽음.
 */
function readSaveBlock(
  data: Uint8Array,
  start: number,
): BlockReadResult | null {
  let offset = start;
  if (offset + 3 > data.length) return null;
  const type = data[offset];
  const compression = data[offset + 1] === 1;
  offset += 2;
  const nameLength = data[offset];
  offset += 1;
  if (offset + nameLength + 4 > data.length) return null;
  const name = new TextDecoder().decode(
    data.subarray(offset, offset + nameLength),
  );
  offset += nameLength;
  const length = new DataView(
    data.buffer,
    data.byteOffset + offset,
    4,
  ).getUint32(0, true);
  offset += 4;
  if (length > data.length - offset) return null;
  const content = data.subarray(offset, offset + length);
  offset += length;
  return {
    block: { name, type, compression, content },
    offset,
  };
}

/**
 * Scans all local blocks from a RisuSave byte stream.
 * RisuSave 바이트 스트림에서 모든 로컬 블록을 스캔함.
 */
function scanSaveBlocks(data: Uint8Array): SaveBlock[] {
  const blocks: SaveBlock[] = [];
  let offset = magicRisuSaveHeader.length;
  while (offset < data.length) {
    const read = readSaveBlock(data, offset);
    if (!read) break;
    blocks.push(read.block);
    offset = read.offset;
  }
  return blocks;
}

/**
 * Decodes block content into text, optionally decompressing gzip bytes.
 * 블록 내용을 텍스트로 디코딩하며 필요하면 gzip 바이트를 압축 해제함.
 */
async function decodeBlockContent(
  block: SaveBlock,
  loadedBlocks: Set<string>,
): Promise<string | null> {
  if (typeof block.content === "string") return block.content;
  if (!block.compression) return new TextDecoder().decode(block.content);

  const cs = await createGzipDecompressionStream();
  const writer = cs.writable.getWriter();
  const text = new Response(cs.readable).text();
  try {
    await Promise.all([
      writer.write(new Uint8Array(block.content)).then(() => writer.close()),
      text,
    ]);
  } catch {
    // Directory entries can recover corrupt compressed local blocks.
    loadedBlocks.delete(block.name);
    return null;
  }
  return await text;
}

/**
 * Creates a deferred block that loads a directory entry from localForage.
 * localForage에서 디렉터리 항목을 불러오는 지연 블록을 만듦.
 */
function createDirectoryBlock(state: DecodeState, dirKey: string): SaveBlock {
  return {
    name: dirKey,
    type: RisuSaveType.CONFIG,
    compression: false,
    content: "",
    load: async () => {
      if (state.loadedBlocks.has(dirKey)) return null;
      const parsed = directoryEntrySchema.safeParse(
        await risuSaveCacheForage.getItem(`risuSaveBlock_${dirKey}`),
      );
      if (!parsed.success) return null;
      state.loadedBlocks.add(dirKey);
      return { type: parsed.data.type, content: parsed.data.data };
    },
  };
}

/**
 * Loads remote block bytes from Tauri storage or localForage.
 * Tauri 저장소 또는 localForage에서 원격 블록 바이트를 불러옴.
 */
async function loadRemoteBlockData(
  fileName: string,
): Promise<Uint8Array | null> {
  if (isTauri) {
    try {
      if (await exists(fileName, { baseDir: BaseDirectory.AppData })) {
        return await readFile(fileName, { baseDir: BaseDirectory.AppData });
      }
    } catch (error) {
      console.error(`Error reading remote file ${fileName} in Tauri:`, error);
    }
    return null;
  }
  const stored: unknown = await forageStorage.getItem(fileName);
  return stored instanceof Uint8Array ? stored : null;
}

/**
 * Creates a deferred block for a validated remote RisuSave reference.
 * 검증된 원격 RisuSave 참조를 위한 지연 블록을 만듦.
 */
function createRemoteBlock(remote: RemoteBlockRef): SaveBlock {
  const { name, type } = remote;
  const fileName = `remotes/${name}.local.bin`;
  return {
    name,
    type,
    compression: false,
    content: "",
    load: async () => {
      const remoteData = await loadRemoteBlockData(fileName);
      if (!remoteData) {
        console.warn(`Remote file ${fileName} not found.`);
        return null;
      }
      return { type, content: remoteData };
    },
  };
}

const UNSAFE_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isSafeObjectKey(key: string): boolean {
  return !UNSAFE_OBJECT_KEYS.has(key);
}

/**
 * Materializes decoded entries into a plain object while omitting prototype-polluting keys.
 * 프로토타입 오염 위험 키를 제외하고 디코딩된 항목을 일반 객체로 변환함.
 */
function buildSafeEntriesObject(entries: Map<string, DecodedEntry>): object {
  const pairs: Array<readonly [string, DecodedEntry["value"]]> = [];
  for (const entry of entries.values()) {
    if (isSafeObjectKey(entry.key)) {
      pairs.push([entry.key, entry.value]);
    }
  }
  return Object.fromEntries(pairs);
}

/**
 * Appends deferred directory blocks parsed from a `__directory` root entry.
 * `__directory` 루트 항목에서 파싱한 지연 디렉터리 블록을 추가함.
 */
function appendDirectoryBlocks(state: DecodeState, rootValue: unknown): void {
  const parsedDir = directorySchema.safeParse(rootValue);
  if (!parsedDir.success) {
    throw new TypeError("Invalid RisuSave directory");
  }
  for (const dirKey of parsedDir.data) {
    state.blocks.push(createDirectoryBlock(state, dirKey));
  }
}

/**
 * Applies a decoded root block, including deferred directory entries.
 * 지연 디렉터리 항목을 포함해 디코딩된 루트 블록을 적용함.
 */
function applyRootBlock(state: DecodeState, jsonText: string): void {
  const parsed = getRootBlockSchema().safeParse(JSON.parse(jsonText));
  if (!parsed.success) {
    throw new TypeError("RisuSave block must be an object", {
      cause: parsed.error,
    });
  }
  for (const [rootKey, rootValue] of Object.entries(parsed.data)) {
    if (rootValue === undefined) continue;
    if (!state.entries.get(rootKey)?.value && !rootKey.startsWith("__")) {
      state.entries.set(rootKey, { key: rootKey, value: rootValue });
    }
    if (rootKey === "__directory") appendDirectoryBlocks(state, rootValue);
  }
}

/**
 * Applies a decoded root-component block to the decoded entry map.
 * 디코딩된 루트 컴포넌트 블록을 디코딩 항목 맵에 적용함.
 */
function applyRootComponentBlock(state: DecodeState, jsonText: string): void {
  const component = getRootComponentSchema().parse(JSON.parse(jsonText));
  if (component.key === "characters") {
    state.characters.length = 0;
  } else if (component.key === "upstreamSaveKV") {
    state.kvEntries.clear();
  }
  state.entries.set(component.key, {
    key: component.key,
    value: component.data,
  });
}

/**
 * Dispatches one decoded block directly by its RisuSave block type.
 * RisuSave 블록 유형에 따라 디코딩된 블록 하나를 직접 분배함.
 */
function applyBlockContent(
  state: DecodeState,
  block: SaveBlock,
  jsonText: string,
): void {
  const knownType = risuSaveTypeSchema.safeParse(block.type);
  if (!knownType.success) {
    console.warn(
      `Not Implemented RisuSaveType: ${block.type} for ${block.name}`,
    );
    return;
  }
  const simpleField = SIMPLE_BLOCK_FIELDS.get(knownType.data);
  if (simpleField !== undefined) {
    state.entries.set(simpleField, {
      key: simpleField,
      value: JSON.parse(jsonText),
    });
    return;
  }
  dispatchSpecialBlock(state, knownType.data, block.name, jsonText);
}

/**
 * Routes non-simple RisuSave block variants to their specialized handlers.
 * 단순 필드가 아닌 RisuSave 블록 변형을 전용 처리기로 분배함.
 */
function dispatchSpecialBlock(
  state: DecodeState,
  type: RisuSaveType,
  name: string,
  jsonText: string,
): void {
  switch (type) {
    case RisuSaveType.CONFIG:
      return;
    case RisuSaveType.ROOT:
      applyRootBlock(state, jsonText);
      return;
    case RisuSaveType.CHARACTER_WITH_CHAT:
    case RisuSaveType.CHARACTER_WITHOUT_CHAT:
      state.characters.push({
        type,
        name,
        data: characterBlockSchema.parse(JSON.parse(jsonText)),
      });
      return;
    case RisuSaveType.KV:
      if (name.startsWith("kv:")) {
        const key = name.slice(3);
        const value = upstreamSaveKvValueSchema.parse(JSON.parse(jsonText));
        state.kvEntries.set(key, { key, value });
      }
      return;
    case RisuSaveType.REMOTE:
      state.blocks.push(
        createRemoteBlock(remoteBlockSchema.parse(JSON.parse(jsonText))),
      );
      return;
    case RisuSaveType.ROOT_COMPONENT:
      applyRootComponentBlock(state, jsonText);
      return;
    default:
      console.warn(`Not Implemented RisuSaveType: ${type} for ${name}`);
      return;
  }
}

/**
 * Merges accumulated character blocks into the decoded entries map.
 * 누적된 캐릭터 블록을 디코딩 항목 맵에 병합함.
 */
function mergeCharacterBlocks(state: DecodeState): void {
  if (state.characters.length === 0) return;
  const existing = state.entries.get("characters")?.value;
  const appended = state.characters.map((entry) => entry.data);
  if (existing === undefined || existing === null) {
    state.entries.set("characters", { key: "characters", value: appended });
    return;
  }
  if (!Array.isArray(existing)) {
    throw new TypeError("RisuSave characters field is not a list");
  }
  state.entries.set("characters", {
    key: "characters",
    value: existing.concat(appended),
  });
}

/**
 * Merges accumulated KV entries into `upstreamSaveKV`.
 * 누적된 KV 항목을 `upstreamSaveKV`에 병합함.
 */
function mergeKvBlocks(state: DecodeState): void {
  if (state.kvEntries.size === 0) return;
  const merged = new Map<string, UpstreamSaveKvValue>();
  const existingKv = state.entries.get("upstreamSaveKV")?.value;
  if (existingKv !== undefined && existingKv !== null) {
    const parsedKv = upstreamSaveKvSchema.parse(existingKv);
    for (const [key, value] of Object.entries(parsedKv)) {
      if (isSafeObjectKey(key)) merged.set(key, value);
    }
  }
  for (const [key, entry] of state.kvEntries) {
    if (isSafeObjectKey(key)) merged.set(key, entry.value);
  }
  state.entries.set("upstreamSaveKV", {
    key: "upstreamSaveKV",
    value: Object.fromEntries(merged),
  });
}

/**
 * Restores the default preset template when decoded presets are missing or empty.
 * 디코딩된 프리셋이 없거나 비어 있을 때 기본 프리셋 템플릿을 복원함.
 */
function ensureDefaultPreset(state: DecodeState): void {
  const presets = state.entries.get("botPresets")?.value;
  if (Array.isArray(presets) && presets.length > 0) return;
  const defaultPresets: botPreset[] = [presetTemplate];
  state.entries.set("botPresets", { key: "botPresets", value: defaultPresets });
  state.entries.set("botPresetsId", { key: "botPresetsId", value: 0 });
}

/**
 * Merges accumulated character and KV blocks and restores the default preset fallback.
 * 누적된 캐릭터·KV 블록을 병합하고 기본 프리셋 대체 값을 복원함.
 */
function finalizeDecodedDatabase(state: DecodeState): object {
  mergeCharacterBlocks(state);
  mergeKvBlocks(state);
  ensureDefaultPreset(state);
  return buildSafeEntriesObject(state.entries);
}

export class RisuSaveDecoder {
  /**
   * Processes one block, loading and decoding its payload before dispatch.
   * 페이로드를 불러오고 디코딩한 뒤 블록 하나를 처리하고 분배함.
   */
  private async processBlock(
    state: DecodeState,
    block: SaveBlock,
  ): Promise<void> {
    if (block.load) {
      const loaded = await block.load();
      block.load = undefined;
      if (!loaded) return;
      block.type = loaded.type;
      block.content = loaded.content;
    }
    const content = await decodeBlockContent(block, state.loadedBlocks);
    if (content === null) return;
    block.content = "";
    if (block.type === RisuSaveType.CONFIG) return;
    applyBlockContent(state, block, content);
  }

  /**
   * Decodes a framed RisuSave byte stream into a safe plain database payload.
   * 프레이밍된 RisuSave 바이트 스트림을 안전한 일반 객체 데이터베이스 페이로드로 디코딩함.
   */
  async decode(data: Uint8Array): Promise<object> {
    const blocks = scanSaveBlocks(data);
    const state: DecodeState = {
      blocks,
      entries: new Map(),
      characters: [],
      kvEntries: new Map(),
      loadedBlocks: new Set(blocks.map((block) => block.name)),
    };
    for (let index = 0; index < state.blocks.length; index++) {
      const block = state.blocks[index];
      if (!block) continue;
      try {
        await this.processBlock(state, block);
      } catch (error) {
        console.error(`Error processing block ${block.name}:`, error);
        if (block.type === RisuSaveType.ROOT) {
          throw new Error(
            "Failed to decode root block, cannot proceed with decoding RisuSave data",
            { cause: error },
          );
        }
      } finally {
        state.blocks[index] = undefined;
      }
    }
    state.blocks.length = 0;
    return finalizeDecodedDatabase(state);
  }
}

/**
 * Decodes data according to its RisuSave header format.
 * RisuSave 헤더 형식에 따라 데이터를 디코딩함.
 */
async function decodeByHeader(data: Uint8Array): Promise<unknown> {
  switch (checkHeader(data)) {
    case "compressed": {
      const payload = data.subarray(magicCompressedHeader.length);
      return decode(fflate.decompressSync(payload));
    }
    case "raw": {
      return unpackr.decode(data.subarray(magicHeader.length));
    }
    case "stream": {
      const payload = data.subarray(magicStreamCompressedHeader.length);
      const cs = await createGzipDecompressionStream();
      const writer = cs.writable.getWriter();
      const [buf] = await Promise.all([
        new Response(cs.readable).arrayBuffer(),
        writer.write(new Uint8Array(payload)).then(() => writer.close()),
      ]);
      return unpackr.decode(new Uint8Array(buf));
    }
    case "risusave": {
      const decoder = new RisuSaveDecoder();
      return await decoder.decode(data);
    }
  }
  return unpackr.decode(data);
}

export async function decodeRisuSave(data: Uint8Array): Promise<unknown> {
  try {
    return await decodeByHeader(data);
  } catch (error) {
    console.error("Error decoding RisuSave data:", error);
    try {
      console.log("risudecode");
      const risuSaveHeader = new Uint8Array(
        Buffer.from("\u0000\u0000RISU", "utf-8"),
      );
      return unpackr.decode(data.subarray(risuSaveHeader.length));
    } catch {
      const buf = fflate.decompressSync(data);
      try {
        return JSON.parse(new TextDecoder().decode(buf));
      } catch {
        return unpackr.decode(buf);
      }
    }
  }
}

function matchesPrefix(data: Uint8Array, prefix: Uint8Array): boolean {
  if (data.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (data[i] !== prefix[i]) return false;
  }

  return true;
}

type RisuSaveHeader = "raw" | "compressed" | "stream" | "risusave" | false;

function checkHeader(data: Uint8Array): RisuSaveHeader {
  if (matchesPrefix(data, magicHeader)) return "raw";
  if (matchesPrefix(data, magicCompressedHeader)) return "compressed";
  if (matchesPrefix(data, magicStreamCompressedHeader)) return "stream";
  if (matchesPrefix(data, magicRisuSaveHeader)) return "risusave";
  return false;
}
