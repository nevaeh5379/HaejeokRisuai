import { gunzipSync } from "node:zlib";
import { z } from "zod";
import { upstreamSaveKvValueSchema } from "../../../../protocol/domain/primitives.ts";
import { RISU_SAVE_BLOCK_HEADER_BYTES } from "../../format/legacyHeaders.ts";
import {
  fieldValueSchema,
  plainObjectSchema,
  type FieldValue,
} from "../../format/plainObject.ts";

/** Block type tags used by the upstream RisuSave binary container format. */
const RISU_SAVE_BLOCK_TYPE = {
  SKIPPED: 0,
  ROOT: 1,
  CHARACTER_WITH_CHAT: 2,
  BOT_PRESETS: 4,
  MODULES: 5,
  REMOTE: 6,
  CHARACTER_WITHOUT_CHAT: 7,
  ROOT_COMPONENT: 8,
  PLUGINS: 9,
  LOADOUTS: 10,
  PLUGIN_CUSTOM_STORAGE: 11,
  KV: 12,
} as const;

const rootDirectorySchema = z.array(z.string());
const objectListSchema = z.array(plainObjectSchema);
const rootComponentBlockSchema = z.object({
  key: z.string(),
  data: fieldValueSchema.optional(),
});
const kvBlockValueSchema = upstreamSaveKvValueSchema;
type KvBlockValue = z.infer<typeof kvBlockValueSchema>;

type SimpleArrayField = "botPresets" | "modules" | "plugins" | "loadouts";

/** Concrete snapshot returned after decoding all blocks in a RisuSave container. */
export interface DecodedRisuSaveSnapshot {
  botPresets?: object[];
  modules?: object[];
  plugins?: object[];
  loadouts?: object[];
  pluginCustomStorage?: object;
  characters?: object[];
  upstreamSaveKV?: object;
}

export function isRisuSaveBlocks(data: Uint8Array): boolean {
  return RISU_SAVE_BLOCK_HEADER_BYTES.every(
    (value, index) => data[index] === value,
  );
}

/** One framed block read from the container stream. */
interface RisuBlock {
  type: number;
  name: string;
  bytes: Uint8Array;
  compressed: boolean;
}

interface RisuBlockRead {
  block: RisuBlock;
  offset: number;
}

function readBlock(
  data: Uint8Array,
  decoder: TextDecoder,
  offset: number,
): RisuBlockRead {
  if (offset + 3 > data.byteLength) {
    throw new Error("Truncated RisuSave block header");
  }
  let cursor = offset;
  const type = data[cursor++];
  const compressed = data[cursor++] === 1;
  const nameLength = data[cursor++];
  if (cursor + nameLength + 4 > data.byteLength) {
    throw new Error("Truncated RisuSave block name");
  }
  const name = decoder.decode(data.subarray(cursor, cursor + nameLength));
  cursor += nameLength;
  const length = new DataView(
    data.buffer,
    data.byteOffset + cursor,
    4,
  ).getUint32(0, true);
  cursor += 4;
  if (length > data.byteLength - cursor) {
    throw new Error("Truncated RisuSave block payload");
  }
  const bytes = data.subarray(cursor, cursor + length);
  return {
    block: { type, name, bytes, compressed },
    offset: cursor + length,
  };
}

function decompressBlock(
  block: RisuBlock,
  maxOutputBytes: number | undefined,
  decodedBytes: number,
): Uint8Array {
  if (!block.compressed) return block.bytes;
  return gunzipSync(
    block.bytes,
    maxOutputBytes === undefined
      ? undefined
      : { maxOutputLength: Math.max(1, maxOutputBytes - decodedBytes) },
  );
}

interface DecodedRisuDatabaseState {
  rootEntries: Map<string, FieldValue>;
  simpleFields: Pick<
    DecodedRisuSaveSnapshot,
    SimpleArrayField | "pluginCustomStorage"
  >;
  characters: object[];
  kvEntries: Map<string, KvBlockValue>;
}

/**
 * Applies a decoded RisuSave root block, validating its optional directory list.
 * 디코딩된 RisuSave 루트 블록을 적용하고 선택적 디렉터리 목록을 검증한다.
 */
function applyRootBlock(
  state: DecodedRisuDatabaseState,
  jsonText: string,
  directory: Set<string>,
): void {
  const parsed = plainObjectSchema.safeParse(JSON.parse(jsonText));
  if (!parsed.success) return;
  for (const [key, rawValue] of Object.entries(parsed.data)) {
    if (key === "__directory") {
      const parsedDirectory = rootDirectorySchema.safeParse(rawValue);
      if (!parsedDirectory.success) {
        throw new Error("Invalid RisuSave block directory");
      }
      for (const entry of parsedDirectory.data) {
        directory.add(entry);
      }
      continue;
    }
    const parsedValue = fieldValueSchema.safeParse(rawValue);
    if (parsedValue.success) {
      state.rootEntries.set(key, parsedValue.data);
    }
  }
}

/**
 * Appends a decoded character block while preserving unmodeled legacy fields.
 * 모델링되지 않은 레거시 필드를 보존한 채 디코딩된 캐릭터 블록을 추가한다.
 */
function appendCharacterBlock(
  state: DecodedRisuDatabaseState,
  jsonText: string,
): void {
  const parsed = plainObjectSchema.safeParse(JSON.parse(jsonText));
  if (!parsed.success) return;
  state.characters.push(parsed.data);
}

/**
 * Applies a decoded root-component block validated by {@link rootComponentBlockSchema}.
 * {@link rootComponentBlockSchema}로 검증된 루트 컴포넌트 블록을 적용한다.
 */
function applyRootComponentBlock(
  state: DecodedRisuDatabaseState,
  jsonText: string,
): void {
  const parsed = rootComponentBlockSchema.safeParse(JSON.parse(jsonText));
  if (!parsed.success || parsed.data.data === undefined) return;
  state.rootEntries.set(parsed.data.key, parsed.data.data);
}

function applyKvBlock(
  state: DecodedRisuDatabaseState,
  name: string,
  jsonText: string,
): void {
  if (!name.startsWith("kv:")) return;
  const parsed = kvBlockValueSchema.safeParse(JSON.parse(jsonText));
  if (!parsed.success) {
    throw new Error(`Invalid RisuSave KV block value for "${name}"`);
  }
  state.kvEntries.set(name.slice(3), parsed.data);
}

const SIMPLE_ARRAY_FIELDS = new Map<number, SimpleArrayField>([
  [RISU_SAVE_BLOCK_TYPE.BOT_PRESETS, "botPresets"],
  [RISU_SAVE_BLOCK_TYPE.MODULES, "modules"],
  [RISU_SAVE_BLOCK_TYPE.PLUGINS, "plugins"],
  [RISU_SAVE_BLOCK_TYPE.LOADOUTS, "loadouts"],
]);

function assignSimpleDatabaseField(
  state: DecodedRisuDatabaseState,
  type: number,
  jsonText: string,
): void {
  if (type === RISU_SAVE_BLOCK_TYPE.PLUGIN_CUSTOM_STORAGE) {
    const parsed = plainObjectSchema.safeParse(JSON.parse(jsonText));
    if (parsed.success) state.simpleFields.pluginCustomStorage = parsed.data;
    return;
  }
  const field = SIMPLE_ARRAY_FIELDS.get(type);
  if (field === undefined) {
    throw new Error(`Unsupported RisuSave block type: ${type}`);
  }
  const parsed = objectListSchema.safeParse(JSON.parse(jsonText));
  if (parsed.success) state.simpleFields[field] = parsed.data;
}

function applyBlock(
  state: DecodedRisuDatabaseState,
  directory: Set<string>,
  block: RisuBlock,
  jsonText: string,
): void {
  const { type } = block;
  if (type === RISU_SAVE_BLOCK_TYPE.ROOT) {
    applyRootBlock(state, jsonText, directory);
    return;
  }
  if (
    type === RISU_SAVE_BLOCK_TYPE.CHARACTER_WITH_CHAT ||
    type === RISU_SAVE_BLOCK_TYPE.CHARACTER_WITHOUT_CHAT
  ) {
    appendCharacterBlock(state, jsonText);
    return;
  }
  if (type === RISU_SAVE_BLOCK_TYPE.ROOT_COMPONENT) {
    applyRootComponentBlock(state, jsonText);
    return;
  }
  if (type === RISU_SAVE_BLOCK_TYPE.KV) {
    applyKvBlock(state, block.name, jsonText);
    return;
  }
  if (type === RISU_SAVE_BLOCK_TYPE.REMOTE) {
    throw new Error(
      "RisuSave contains remote blocks; export a local backup from the original device",
    );
  }
  assignSimpleDatabaseField(state, type, jsonText);
}

interface BlockReadResult {
  block: RisuBlock;
  skipped: boolean;
  jsonText: string;
  offset: number;
  decodedBytes: number;
}

interface BlockReadContext {
  data: Uint8Array;
  decoder: TextDecoder;
  offset: number;
  maxOutputBytes: number | undefined;
  decodedBytes: number;
}

function readBlockText(context: BlockReadContext): BlockReadResult {
  const { data, decoder, offset, maxOutputBytes, decodedBytes } = context;
  const read = readBlock(data, decoder, offset);
  if (read.block.type === RISU_SAVE_BLOCK_TYPE.SKIPPED) {
    return {
      block: read.block,
      skipped: true,
      jsonText: "",
      offset: read.offset,
      decodedBytes,
    };
  }
  const bytes = decompressBlock(read.block, maxOutputBytes, decodedBytes);
  const nextDecodedBytes = decodedBytes + bytes.byteLength;
  if (maxOutputBytes !== undefined && nextDecodedBytes > maxOutputBytes) {
    throw new Error("RisuSave exceeds decoded size limit");
  }
  return {
    block: read.block,
    skipped: false,
    jsonText: decoder.decode(bytes),
    offset: read.offset,
    decodedBytes: nextDecodedBytes,
  };
}

/**
 * Materializes a snapshot combining root entries with typed block fields.
 * 루트 엔트리와 타입 지정 블록 필드를 합친 스냅샷을 생성한다.
 */
function buildDecodedSnapshot(
  state: DecodedRisuDatabaseState,
): DecodedRisuSaveSnapshot {
  const snapshot: DecodedRisuSaveSnapshot = {
    ...Object.fromEntries(state.rootEntries),
    ...state.simpleFields,
  };
  if (state.characters.length > 0) {
    snapshot.characters = state.characters;
  }
  if (state.kvEntries.size > 0) {
    snapshot.upstreamSaveKV = Object.fromEntries(state.kvEntries);
  }
  return snapshot;
}

/** Self-contained upstream backups; remote references require their original device. */
export function decodeRisuSaveBlocks(
  data: Uint8Array,
  maxOutputBytes?: number,
): DecodedRisuSaveSnapshot {
  const state: DecodedRisuDatabaseState = {
    rootEntries: new Map<string, FieldValue>(),
    simpleFields: {},
    characters: [],
    kvEntries: new Map<string, KvBlockValue>(),
  };
  const decoder = new TextDecoder();
  const directory = new Set<string>();
  const loadedBlocks = new Set<string>();
  let offset: number = RISU_SAVE_BLOCK_HEADER_BYTES.length;
  let decodedBytes = 0;
  while (offset < data.byteLength) {
    const read = readBlockText({
      data,
      decoder,
      offset,
      maxOutputBytes,
      decodedBytes,
    });
    offset = read.offset;
    decodedBytes = read.decodedBytes;
    if (read.skipped) continue;
    applyBlock(state, directory, read.block, read.jsonText);
    loadedBlocks.add(read.block.name);
  }
  for (const name of directory) {
    if (!loadedBlocks.has(name)) {
      throw new Error(
        `RisuSave is missing directory block "${name}"; export a local backup from the original device`,
      );
    }
  }
  return buildDecodedSnapshot(state);
}
