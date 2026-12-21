import { writeLegacyPresetFields } from "../presets/legacyPresetCompatibility";
import { Packr, Unpackr, decode } from "msgpackr/index-no-eval";
import * as fflate from "fflate";
import { z } from "zod";
import { presetTemplate } from "../presets/presetDefaults";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";
import {
  LEGACY_COMPRESSED_DATABASE_HEADER_BYTES,
  LEGACY_RAW_DATABASE_HEADER_BYTES,
  LEGACY_STREAM_COMPRESSED_DATABASE_HEADER_BYTES,
  RISU_SAVE_BLOCK_HEADER_BYTES,
} from "@risuai/backup-core/legacyHeaders";

import localforage from "localforage";
import { forageStorage } from "../../core/globalApi.svelte";
import { isTauri } from "src/ts/core/platform";
import { BaseDirectory, exists, readFile } from "@tauri-apps/plugin-fs";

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

/**
 * Root-level JSON value already produced by `JSON.parse`. Nested containers
 * stay opaque so large backup payloads are never recursively walked or cloned.
 * 이미 `JSON.parse`로 생성된 루트 수준 JSON 값입니다. 중첩 컨테이너는
 * 불투명하게 유지하여 대형 백업 페이로드를 재귀적으로 순회하거나 복제하지
 * 않습니다.
 */
export type DecodedRisuSaveValue = null | boolean | number | string | object;

/**
 * Decoded RisuSave root object whose nested values remain opaque.
 * 중첩 값이 불투명하게 유지되는 디코딩된 RisuSave 루트 객체입니다.
 */
export type DecodedRisuSaveDatabase = {
  [key: string]: DecodedRisuSaveValue | undefined;
};

/**
 * Narrows a runtime value to a root JSON value without walking containers.
 * 컨테이너를 순회하지 않고 런타임 값을 루트 JSON 값으로 좁힙니다.
 */
function toDecodedRisuSaveValue(value: unknown): DecodedRisuSaveValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return value;
  }
  if (typeof value === "object") return value;
  throw new TypeError("RisuSave block must contain JSON data");
}

function createDecodedDatabase(): DecodedRisuSaveDatabase {
  const database: DecodedRisuSaveDatabase = {};
  Reflect.setPrototypeOf(database, null);
  return database;
}

const directorySchema = z.array(z.string());
const remoteBlockSchema = z.looseObject({
  name: z.string(),
  type: z.number(),
});
const rootComponentSchema = z.looseObject({
  key: z.string(),
  data: z.unknown(),
});

/**
 * Builds a buffer with a fixed magic header prepended.
 * 고정 매직 헤더를 앞에 붙인 버퍼를 만듭니다.
 */
function prependHeader(payload: Uint8Array, header: Uint8Array): Uint8Array {
  const result = new Uint8Array(payload.length + header.length);
  result.set(header, 0);
  result.set(payload, header.length);
  return result;
}

/**
 * Asynchronously compresses bytes with fflate.
 * fflate로 바이트를 비동기 압축합니다.
 */
function compressAsync(payload: Uint8Array): Promise<Uint8Array> {
  return new Promise<Uint8Array>((resolve, reject) => {
    fflate.compress(payload, (err, res) => {
      if (err) reject(err);
      else resolve(res);
    });
  });
}

async function checkCompressionStreams() {
  if (typeof CompressionStream === "undefined") {
    const { makeCompressionStream } =
      await import("compression-streams-polyfill/ponyfill");
    //@ts-expect-error polyfill CompressionStream type is incompatible with globalThis.CompressionStream
    globalThis.CompressionStream = makeCompressionStream(TransformStream);
  }
  if (typeof DecompressionStream === "undefined") {
    const { makeDecompressionStream } =
      await import("compression-streams-polyfill/ponyfill");
    //@ts-expect-error polyfill DecompressionStream type is incompatible with globalThis.DecompressionStream
    globalThis.DecompressionStream = makeDecompressionStream(TransformStream);
  }
}

export function encodeRisuSaveLegacy(
  data: unknown,
  compression: "noCompression" | "compression" = "noCompression",
): Uint8Array {
  const encoded: Uint8Array = packr.encode(writeLegacyPresetFields(data));
  if (compression === "compression") {
    return prependHeader(fflate.compressSync(encoded), magicCompressedHeader);
  }
  return prependHeader(encoded, magicHeader);
}

export async function encodeRisuSaveLegacyAsync(
  data: unknown,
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

interface DecodeState {
  blocks: Array<SaveBlock | undefined>;
  database: DecodedRisuSaveDatabase;
  loadedBlocks: Set<string>;
}

const risuSaveCacheForage = localforage.createInstance({
  name: "risuSaveCache",
});

const SIMPLE_BLOCK_FIELDS = new Map<number, string>([
  [RisuSaveType.BOTPRESET, "botPresets"],
  [RisuSaveType.MODULES, "modules"],
  [RisuSaveType.PLUGINS, "plugins"],
  [RisuSaveType.LOADOUTS, "loadouts"],
  [RisuSaveType.PLUGIN_STORAGE, "pluginCustomStorage"],
]);

/**
 * Reads one framed RisuSave block at the given byte offset.
 * 지정한 바이트 오프셋에서 프레임으로 감싼 RisuSave 블록 하나를 읽습니다.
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
 * RisuSave 바이트 스트림에서 모든 로컬 블록을 스캔합니다.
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
 * 블록 내용을 텍스트로 디코딩하며 필요하면 gzip 바이트를 압축 해제합니다.
 */
async function decodeBlockContent(
  block: SaveBlock,
  loadedBlocks: Set<string>,
): Promise<string | null> {
  if (typeof block.content === "string") return block.content;
  if (!block.compression) return new TextDecoder().decode(block.content);

  await checkCompressionStreams();
  const cs = new DecompressionStream("gzip");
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
 * Parses one JSON block payload without recursively re-validating the tree.
 * 트리를 재귀적으로 다시 검증하지 않고 JSON 블록 페이로드 하나를 파싱합니다.
 */
function parseBlockJson(content: string): DecodedRisuSaveValue {
  const parsed: unknown = JSON.parse(content);
  return toDecodedRisuSaveValue(parsed);
}

/**
 * Narrows a decoded value to a shallow plain object copy.
 * 디코딩된 값을 얕은 일반 객체 사본으로 좁힙니다.
 */
function asJsonObjectValue(
  value: DecodedRisuSaveValue | undefined,
): DecodedRisuSaveDatabase | null {
  if (
    value === undefined ||
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    return null;
  }
  const result = createDecodedDatabase();
  for (const key of Object.keys(value)) {
    result[key] = toDecodedRisuSaveValue(objectProperty(value, key));
  }
  return result;
}

/**
 * Narrows a decoded value to a plain object or throws.
 * 디코딩된 값을 일반 객체로 좁히거나 예외를 던집니다.
 */
function requireJsonObject(value: DecodedRisuSaveValue): DecodedRisuSaveDatabase {
  const result = asJsonObjectValue(value);
  if (!result) throw new TypeError("RisuSave block must be an object");
  return result;
}

/**
 * Parses a cached directory block entry from localForage.
 * localForage에서 캐시된 디렉터리 블록 항목을 파싱합니다.
 */
function parseDirectoryEntry(
  value: unknown,
): { type: number; data: string } | null {
  if (!value || typeof value !== "object") return null;
  const type = objectProperty(value, "type");
  const data = objectProperty(value, "data");
  if (typeof type !== "number" || typeof data !== "string") return null;
  return { type, data };
}

/**
 * Creates a deferred block that loads a directory entry from localForage.
 * localForage에서 디렉터리 항목을 불러오는 지연 블록을 만듭니다.
 */
function createDirectoryBlock(state: DecodeState, dirKey: string): SaveBlock {
  return {
    name: dirKey,
    type: RisuSaveType.CONFIG,
    compression: false,
    content: "",
    load: async () => {
      if (state.loadedBlocks.has(dirKey)) return null;
      const cached: unknown = await risuSaveCacheForage.getItem(
        `risuSaveBlock_${dirKey}`,
      );
      const entry = parseDirectoryEntry(cached);
      if (!entry) return null;
      state.loadedBlocks.add(dirKey);
      return { type: entry.type, content: entry.data };
    },
  };
}

/**
 * Loads remote block bytes from Tauri storage or localForage.
 * Tauri 저장소 또는 localForage에서 원격 블록 바이트를 불러옵니다.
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
 * Creates a deferred block for a remote RisuSave reference.
 * 원격 RisuSave 참조를 위한 지연 블록을 만듭니다.
 */
function createRemoteBlock(parsed: DecodedRisuSaveValue): SaveBlock {
  const info = remoteBlockSchema.safeParse(parsed);
  if (!info.success) {
    throw new TypeError("Invalid RisuSave remote block");
  }
  const { name, type } = info.data;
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

/**
 * Appends deferred directory blocks from a root directory value.
 * 루트 디렉터리 값에서 지연 디렉터리 블록을 추가합니다.
 */
function appendDirectoryBlocks(
  state: DecodeState,
  value: DecodedRisuSaveValue,
): void {
  const parsed = directorySchema.safeParse(value);
  if (!parsed.success) {
    throw new TypeError("Invalid RisuSave directory");
  }
  for (const dirKey of parsed.data) {
    state.blocks.push(createDirectoryBlock(state, dirKey));
  }
}

/**
 * Applies a decoded root block, including deferred directory entries.
 * 지연 디렉터리 항목을 포함해 디코딩된 루트 블록을 적용합니다.
 */
function applyRootBlock(
  state: DecodeState,
  rootData: DecodedRisuSaveDatabase,
): void {
  for (const rootKey of Object.keys(rootData)) {
    const rootValue = toDecodedRisuSaveValue(
      objectProperty(rootData, rootKey),
    );
    if (!state.database[rootKey] && !rootKey.startsWith("__")) {
      state.database[rootKey] = rootValue;
    }
    if (rootKey === "__directory") appendDirectoryBlocks(state, rootValue);
  }
}

/**
 * Appends a decoded character block to the database character list.
 * 디코딩된 캐릭터 블록을 데이터베이스 캐릭터 목록에 추가합니다.
 */
function appendCharacterBlock(
  state: DecodeState,
  parsed: DecodedRisuSaveValue,
): void {
  const existing = state.database.characters;
  if (existing === null || existing === undefined) {
    state.database.characters = [parsed];
    return;
  }
  if (!Array.isArray(existing)) {
    throw new TypeError("RisuSave characters field is not a list");
  }
  existing.push(parsed);
}

/**
 * Applies a decoded key-value block under the upstream save KV object.
 * 디코딩된 키-값 블록을 업스트림 저장 KV 객체 아래에 적용합니다.
 */
function applyKvBlock(
  state: DecodeState,
  name: string,
  parsed: DecodedRisuSaveValue,
): void {
  if (!name.startsWith("kv:")) return;
  let spaces = asJsonObjectValue(state.database.upstreamSaveKV);
  if (!spaces) {
    spaces = createDecodedDatabase();
  }
  spaces[name.slice(3)] = parsed;
  state.database.upstreamSaveKV = spaces;
}

/**
 * Applies a decoded root-component block to the database.
 * 디코딩된 루트 컴포넌트 블록을 데이터베이스에 적용합니다.
 */
function applyRootComponentBlock(
  state: DecodeState,
  parsed: DecodedRisuSaveValue,
): void {
  const component = rootComponentSchema.safeParse(parsed);
  if (!component.success) {
    throw new TypeError("Invalid RisuSave root component");
  }
  const value = component.data.data;
  state.database[component.data.key] =
    value === undefined ? undefined : toDecodedRisuSaveValue(value);
}

/**
 * Dispatches one decoded block to the matching database mutation.
 * 디코딩된 블록 하나를 해당 데이터베이스 변경 작업으로 분배합니다.
 */
function applyDecodedBlock(
  state: DecodeState,
  block: SaveBlock,
  parsed: DecodedRisuSaveValue,
): void {
  const type = block.type;
  if (type === RisuSaveType.ROOT) {
    applyRootBlock(state, requireJsonObject(parsed));
    return;
  }
  if (
    type === RisuSaveType.CHARACTER_WITH_CHAT ||
    type === RisuSaveType.CHARACTER_WITHOUT_CHAT
  ) {
    appendCharacterBlock(state, parsed);
    return;
  }
  const field = SIMPLE_BLOCK_FIELDS.get(type);
  if (field) {
    state.database[field] = parsed;
    return;
  }
  if (type === RisuSaveType.KV) {
    applyKvBlock(state, block.name, parsed);
    return;
  }
  if (type === RisuSaveType.REMOTE) {
    state.blocks.push(createRemoteBlock(parsed));
    return;
  }
  if (type === RisuSaveType.ROOT_COMPONENT) {
    applyRootComponentBlock(state, parsed);
    return;
  }
  if (type === RisuSaveType.CONFIG) return;
  console.warn(`Not Implemented RisuSaveType: ${type} for ${block.name}`);
}

/**
 * Finalizes the decoded database and restores the default preset fallback.
 * 디코딩된 데이터베이스를 마무리하고 기본 프리셋 대체 값을 복원합니다.
 */
function finalizeDecodedDatabase(
  database: DecodedRisuSaveDatabase,
): DecodedRisuSaveDatabase {
  const presets = database.botPresets;
  if (!Array.isArray(presets) || presets.length === 0) {
    database.botPresets = [presetTemplate];
    database.botPresetsId = 0;
  }
  return database;
}

export class RisuSaveDecoder {
  /**
   * Processes one block, loading and decoding its payload before dispatch.
   * 페이로드를 불러오고 디코딩한 뒤 블록 하나를 처리하고 분배합니다.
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
    const parsed = parseBlockJson(content);
    applyDecodedBlock(state, block, parsed);
  }

  async decode(data: Uint8Array): Promise<DecodedRisuSaveDatabase> {
    const blocks = scanSaveBlocks(data);
    const state: DecodeState = {
      blocks,
      database: createDecodedDatabase(),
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
    return finalizeDecodedDatabase(state.database);
  }
}

/**
 * Decodes data according to its RisuSave header format.
 * RisuSave 헤더 형식에 따라 데이터를 디코딩합니다.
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
      await checkCompressionStreams();
      const payload = data.subarray(magicStreamCompressedHeader.length);
      const cs = new DecompressionStream("gzip");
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
