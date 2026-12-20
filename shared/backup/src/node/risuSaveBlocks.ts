import { gunzipSync } from "node:zlib";
import { RISU_SAVE_BLOCK_HEADER_BYTES } from "../legacyHeaders.ts";
import { parseJsonShape } from "../jsonShape.ts";
import type { JsonObject, JsonValue } from "../../../protocol/json.ts";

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

function parseBlockPayload(parsed: unknown): JsonValue {
  const value = parseJsonShape(parsed);
  if (value === null && parsed !== null) {
    throw new Error("RisuSave block payload is not valid JSON");
  }
  return value;
}

function applyRootBlock(
  database: JsonObject,
  value: JsonValue,
  directory: Set<string>,
): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  if (Object.hasOwn(value, "__directory")) {
    const directoryValue = value.__directory;
    if (!Array.isArray(directoryValue)) {
      throw new Error("Invalid RisuSave block directory");
    }
    for (const entry of directoryValue) {
      if (typeof entry !== "string") {
        throw new Error("Invalid RisuSave block directory");
      }
      directory.add(entry);
    }
  }
  const root = { ...value };
  delete root.__directory;
  Object.assign(database, root);
}

function appendCharacterBlock(database: JsonObject, value: JsonValue): void {
  const characters = database.characters;
  const characterList = Array.isArray(characters) ? characters : [];
  characterList.push(value);
  database.characters = characterList;
}

function applyPluginStorageBlock(
  database: JsonObject,
  value: JsonValue,
): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const key = value.key;
  if (typeof key !== "string") return;
  Object.defineProperty(database, key, {
    value: value.data,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function applyKvBlock(
  database: JsonObject,
  name: string,
  value: JsonValue,
): void {
  if (!name.startsWith("kv:")) return;
  const key = name.slice(3);
  const spaces = database.upstreamSaveKV;
  if (spaces && typeof spaces === "object" && !Array.isArray(spaces)) {
    spaces[key] = value;
    return;
  }
  const created: JsonObject = {};
  Reflect.setPrototypeOf(created, null);
  created[key] = value;
  database.upstreamSaveKV = created;
}

const SIMPLE_DATABASE_FIELDS = new Map<number, string>([
  [4, "botPresets"],
  [5, "modules"],
  [9, "plugins"],
  [10, "loadouts"],
  [11, "pluginCustomStorage"],
]);

function assignSimpleDatabaseField(
  database: JsonObject,
  type: number,
  value: JsonValue,
): void {
  const field = SIMPLE_DATABASE_FIELDS.get(type);
  if (field === undefined) {
    throw new Error(`Unsupported RisuSave block type: ${type}`);
  }
  database[field] = value;
}

function applyBlock(
  database: JsonObject,
  directory: Set<string>,
  block: RisuBlock,
  value: JsonValue,
): void {
  const { type } = block;
  if (type === 1) {
    applyRootBlock(database, value, directory);
    return;
  }
  if (type === 2 || type === 7) {
    appendCharacterBlock(database, value);
    return;
  }
  if (type === 8) {
    applyPluginStorageBlock(database, value);
    return;
  }
  if (type === 12) {
    applyKvBlock(database, block.name, value);
    return;
  }
  if (type === 6) {
    throw new Error(
      "RisuSave contains remote blocks; export a local backup from the original device",
    );
  }
  assignSimpleDatabaseField(database, type, value);
}

interface BlockReadResult {
  block: RisuBlock;
  skipped: boolean;
  value: JsonValue;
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
  if (read.block.type === 0) {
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
    value: parseBlockPayload(parsed),
    offset: read.offset,
    decodedBytes: nextDecodedBytes,
  };
}

/** Self-contained upstream backups; remote references require their original device. */
export function decodeRisuSaveBlocks(
  data: Uint8Array,
  maxOutputBytes?: number,
): JsonObject {
  const database: JsonObject = {};
  Reflect.setPrototypeOf(database, null);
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
    applyBlock(database, directory, read.block, read.value);
    loadedBlocks.add(read.block.name);
  }
  for (const name of directory) {
    if (!loadedBlocks.has(name)) {
      throw new Error(
        `RisuSave is missing directory block "${name}"; export a local backup from the original device`,
      );
    }
  }

  return database;
}