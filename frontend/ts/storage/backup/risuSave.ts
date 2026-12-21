import { writeLegacyPresetFields } from "../presets/legacyPresetCompatibility";
import { Packr, Unpackr, decode } from "msgpackr/index-no-eval";
import * as fflate from "fflate";
import { z } from "zod";
import { presetTemplate } from "../presets/presetDefaults";
import type { Database } from "@risuai/protocol/domain/legacy/database.ts";
import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";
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
 * Returns whether a runtime value is a non-null, non-array object.
 * 런타임 값이 null이 아니고 배열이 아닌 객체인지 반환합니다.
 */
function isRecordObject(value: unknown): boolean {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Returns whether every item in an iterable is JSON-shaped.
 * 반복 가능한 항목 모두가 JSON 형태인지 반환합니다.
 */
function jsonItemsAreValid(items: Iterable<unknown>): boolean {
  for (const item of items) {
    if (!isJsonValue(item)) return false;
  }
  return true;
}

/**
 * Returns whether a runtime value is JSON-shaped.
 * 런타임 값이 JSON 형태인지 반환합니다.
 */
function isJsonValue(value: unknown): boolean {
  if (value === null) return true;
  if (typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) {
    const items: Iterable<unknown> = value;
    return jsonItemsAreValid(items);
  }
  if (typeof value === "object") {
    const items: Iterable<unknown> = Object.values(value);
    return jsonItemsAreValid(items);
  }
  return false;
}

const jsonValueSchema = z.custom<JsonValue>(isJsonValue);
const databaseSchema = z.custom<Database>(isRecordObject);
type LegacyBotPreset = Database["botPresets"][number];
const legacyBotPresetSchema = z.custom<LegacyBotPreset>(isRecordObject);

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
  database: JsonObject;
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
      writer.write(block.content).then(() => writer.close()),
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
 * Parses one JSON block payload and validates its JSON shape.
 * JSON 블록 페이로드 하나를 파싱하고 JSON 형태인지 검증합니다.
 */
function parseBlockJson(content: string): JsonValue {
  const parsed: unknown = JSON.parse(content);
  return jsonValueSchema.parse(parsed);
}

/**
 * Narrows a JSON value to a plain JSON object.
 * JSON 값을 일반 JSON 객체로 좁힙니다.
 */
function asJsonObjectValue(value: JsonValue | undefined): JsonObject | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value;
}

/**
 * Narrows a JSON value to a plain JSON object or throws.
 * JSON 값을 일반 JSON 객체로 좁히거나 예외를 던집니다.
 */
function requireJsonObject(value: JsonValue): JsonObject {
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
function createRemoteBlock(parsed: JsonValue): SaveBlock {
  const info = requireJsonObject(parsed);
  const name = info.name;
  const type = info.type;
  if (typeof name !== "string" || typeof type !== "number") {
    throw new TypeError("Invalid RisuSave remote block");
  }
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
function appendDirectoryBlocks(state: DecodeState, value: JsonValue): void {
  if (!Array.isArray(value)) {
    throw new TypeError("Invalid RisuSave directory");
  }
  for (const dirKey of value) {
    if (typeof dirKey !== "string") {
      throw new TypeError("Invalid RisuSave directory entry");
    }
    state.blocks.push(createDirectoryBlock(state, dirKey));
  }
}

/**
 * Applies a decoded root block, including deferred directory entries.
 * 지연 디렉터리 항목을 포함해 디코딩된 루트 블록을 적용합니다.
 */
function applyRootBlock(state: DecodeState, rootData: JsonObject): void {
  for (const rootKey of Object.keys(rootData)) {
    const rootValue = rootData[rootKey];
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
function appendCharacterBlock(state: DecodeState, parsed: JsonValue): void {
  const existing: unknown = state.database.characters;
  if (existing === null || existing === undefined) {
    state.database.characters = [parsed];
    return;
  }
  const characters = state.database.characters;
  if (!Array.isArray(characters)) {
    throw new TypeError("RisuSave characters field is not a list");
  }
  characters.push(parsed);
}

/**
 * Applies a decoded key-value block under the upstream save KV object.
 * 디코딩된 키-값 블록을 업스트림 저장 KV 객체 아래에 적용합니다.
 */
function applyKvBlock(state: DecodeState, name: string, parsed: JsonValue): void {
  if (!name.startsWith("kv:")) return;
  let spaces = asJsonObjectValue(state.database.upstreamSaveKV);
  if (!spaces) {
    spaces = {};
    Reflect.setPrototypeOf(spaces, null);
  }
  spaces[name.slice(3)] = parsed;
  state.database.upstreamSaveKV = spaces;
}

/**
 * Applies a decoded root-component block to the database.
 * 디코딩된 루트 컴포넌트 블록을 데이터베이스에 적용합니다.
 */
function applyRootComponentBlock(state: DecodeState, parsed: JsonValue): void {
  const component = requireJsonObject(parsed);
  const key = component.key;
  if (typeof key !== "string") {
    throw new TypeError("Invalid RisuSave root component");
  }
  state.database[key] = component.data;
}

/**
 * Dispatches one decoded block to the matching database mutation.
 * 디코딩된 블록 하나를 해당 데이터베이스 변경 작업으로 분배합니다.
 */
function applyDecodedBlock(
  state: DecodeState,
  block: SaveBlock,
  parsed: JsonValue,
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
function finalizeDecodedDatabase(database: JsonObject): Database {
  const db = databaseSchema.parse(database);
  if (!Array.isArray(db.botPresets) || db.botPresets.length === 0) {
    db.botPresets = [legacyBotPresetSchema.parse(presetTemplate)];
    db.botPresetsId = 0;
  }
  return db;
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

  async decode(data: Uint8Array): Promise<Database> {
    const blocks = scanSaveBlocks(data);
    const state: DecodeState = {
      blocks,
      database: {},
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
        writer.write(payload).then(() => writer.close()),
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
