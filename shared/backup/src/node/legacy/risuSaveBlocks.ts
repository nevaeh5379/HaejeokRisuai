import { gunzipSync } from "node:zlib";
import { z } from "zod";
import { RISU_SAVE_BLOCK_HEADER_BYTES } from "../../format/legacyHeaders.ts";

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

const rootComponentBlockSchema = z.strictObject({
  key: z.string(),
  data: z.unknown().optional(),
});

type SimpleDatabaseField =
  | "botPresets"
  | "modules"
  | "plugins"
  | "loadouts"
  | "pluginCustomStorage";

/** Concrete snapshot returned after decoding all blocks in a RisuSave container. */
export interface DecodedRisuSaveSnapshot {
  botPresets?: unknown;
  modules?: unknown;
  plugins?: unknown;
  loadouts?: unknown;
  pluginCustomStorage?: unknown;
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
  rootEntries: Array<[string, unknown]>;
  simpleFields: Pick<DecodedRisuSaveSnapshot, SimpleDatabaseField>;
  characters: object[];
  kvEntries: Array<[string, unknown]>;
}

/**
 * Applies a decoded RisuSave root block, validating its optional directory list.
 * 디코딩된 RisuSave 루트 블록을 적용하고 선택적 디렉터리 목록을 검증한다.
 */
function applyRootBlock(
  state: DecodedRisuDatabaseState,
  value: unknown,
  directory: Set<string>,
): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  for (const [key, entryValue] of Object.entries(value)) {
    if (key === "__directory") {
      const parsedDirectory = rootDirectorySchema.safeParse(entryValue);
      if (!parsedDirectory.success) {
        throw new Error("Invalid RisuSave block directory");
      }
      for (const entry of parsedDirectory.data) {
        directory.add(entry);
      }
      continue;
    }
    state.rootEntries.push([key, entryValue]);
  }
}

/**
 * Appends a decoded character block while preserving unmodeled legacy fields.
 * 모델링되지 않은 레거시 필드를 보존한 채 디코딩된 캐릭터 블록을 추가한다.
 */
function appendCharacterBlock(
  state: DecodedRisuDatabaseState,
  value: unknown,
): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  state.characters.push(value);
}

/**
 * Applies a decoded root-component block validated by {@link rootComponentBlockSchema}.
 * {@link rootComponentBlockSchema}로 검증된 루트 컴포넌트 블록을 적용한다.
 */
function applyRootComponentBlock(
  state: DecodedRisuDatabaseState,
  value: unknown,
): void {
  const parsed = rootComponentBlockSchema.safeParse(value);
  if (!parsed.success) return;
  state.rootEntries.push([parsed.data.key, parsed.data.data]);
}

function applyKvBlock(
  state: DecodedRisuDatabaseState,
  name: string,
  value: unknown,
): void {
  if (!name.startsWith("kv:")) return;
  state.kvEntries.push([name.slice(3), value]);
}

const SIMPLE_DATABASE_FIELDS = new Map<number, SimpleDatabaseField>([
  [RISU_SAVE_BLOCK_TYPE.BOT_PRESETS, "botPresets"],
  [RISU_SAVE_BLOCK_TYPE.MODULES, "modules"],
  [RISU_SAVE_BLOCK_TYPE.PLUGINS, "plugins"],
  [RISU_SAVE_BLOCK_TYPE.LOADOUTS, "loadouts"],
  [RISU_SAVE_BLOCK_TYPE.PLUGIN_CUSTOM_STORAGE, "pluginCustomStorage"],
]);

function assignSimpleDatabaseField(
  state: DecodedRisuDatabaseState,
  type: number,
  value: unknown,
): void {
  const field = SIMPLE_DATABASE_FIELDS.get(type);
  if (field === undefined) {
    throw new Error(`Unsupported RisuSave block type: ${type}`);
  }
  state.simpleFields[field] = value;
}

function applyBlock(
  state: DecodedRisuDatabaseState,
  directory: Set<string>,
  block: RisuBlock,
  value: unknown,
): void {
  const { type } = block;
  if (type === RISU_SAVE_BLOCK_TYPE.ROOT) {
    applyRootBlock(state, value, directory);
    return;
  }
  if (
    type === RISU_SAVE_BLOCK_TYPE.CHARACTER_WITH_CHAT ||
    type === RISU_SAVE_BLOCK_TYPE.CHARACTER_WITHOUT_CHAT
  ) {
    appendCharacterBlock(state, value);
    return;
  }
  if (type === RISU_SAVE_BLOCK_TYPE.ROOT_COMPONENT) {
    applyRootComponentBlock(state, value);
    return;
  }
  if (type === RISU_SAVE_BLOCK_TYPE.KV) {
    applyKvBlock(state, block.name, value);
    return;
  }
  if (type === RISU_SAVE_BLOCK_TYPE.REMOTE) {
    throw new Error(
      "RisuSave contains remote blocks; export a local backup from the original device",
    );
  }
  assignSimpleDatabaseField(state, type, value);
}

interface BlockReadResult {
  block: RisuBlock;
  skipped: boolean;
  value: unknown;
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

function readBlockValue(context: BlockReadContext): BlockReadResult {
  const { data, decoder, offset, maxOutputBytes, decodedBytes } = context;
  const read = readBlock(data, decoder, offset);
  if (read.block.type === RISU_SAVE_BLOCK_TYPE.SKIPPED) {
    return {
      block: read.block,
      skipped: true,
      value: null,
      offset: read.offset,
      decodedBytes,
    };
  }
  const bytes = decompressBlock(read.block, maxOutputBytes, decodedBytes);
  const nextDecodedBytes = decodedBytes + bytes.byteLength;
  if (maxOutputBytes !== undefined && nextDecodedBytes > maxOutputBytes) {
    throw new Error("RisuSave exceeds decoded size limit");
  }
  const parsed: unknown = JSON.parse(decoder.decode(bytes));
  return {
    block: read.block,
    skipped: false,
    value: parsed,
    offset: read.offset,
    decodedBytes: nextDecodedBytes,
  };
}

/**
 * Materializes a null-prototype snapshot combining root entries with typed block fields.
 * 루트 엔트리와 타입 지정 블록 필드를 합친 null 프로토타입 스냅샷을 생성한다.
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
  if (state.kvEntries.length > 0) {
    const kvObject: object = Object.fromEntries(state.kvEntries);
    Reflect.setPrototypeOf(kvObject, null);
    snapshot.upstreamSaveKV = kvObject;
  }
  Reflect.setPrototypeOf(snapshot, null);
  return snapshot;
}

/** Self-contained upstream backups; remote references require their original device. */
export function decodeRisuSaveBlocks(
  data: Uint8Array,
  maxOutputBytes?: number,
): DecodedRisuSaveSnapshot {
  const state: DecodedRisuDatabaseState = {
    rootEntries: [],
    simpleFields: {},
    characters: [],
    kvEntries: [],
  };
  const decoder = new TextDecoder();
  const directory = new Set<string>();
  const loadedBlocks = new Set<string>();
  let offset: number = RISU_SAVE_BLOCK_HEADER_BYTES.length;
  let decodedBytes = 0;
  while (offset < data.byteLength) {
    const read = readBlockValue({
      data,
      decoder,
      offset,
      maxOutputBytes,
      decodedBytes,
    });
    offset = read.offset;
    decodedBytes = read.decodedBytes;
    if (read.skipped) continue;
    applyBlock(state, directory, read.block, read.value);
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
