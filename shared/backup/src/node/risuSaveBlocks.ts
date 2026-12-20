import { gunzipSync } from "node:zlib";
import { RISU_SAVE_BLOCK_HEADER_BYTES } from "../legacyHeaders.ts";
import type { JsonObject, JsonValue } from "../../../protocol/json.ts";

/** Deep JSON-shape guard for decoded block payloads. */
function isJsonValue(value: unknown): value is JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return true;
  }
  if (Array.isArray(value)) return value.every(isJsonValue);
  if (typeof value === "object") {
    return Object.values(value).every(isJsonValue);
  }
  return false;
}

export function isRisuSaveBlocks(data: Uint8Array): boolean {
  return RISU_SAVE_BLOCK_HEADER_BYTES.every(
    (value, index) => data[index] === value,
  );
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
  let offset = RISU_SAVE_BLOCK_HEADER_BYTES.length;
  let decodedBytes = 0;
  while (offset < data.byteLength) {
    if (offset + 3 > data.byteLength) {
      throw new Error("Truncated RisuSave block header");
    }
    const type = data[offset++];
    const compressed = data[offset++] === 1;
    const nameLength = data[offset++];
    if (offset + nameLength + 4 > data.byteLength) {
      throw new Error("Truncated RisuSave block name");
    }
    const name = decoder.decode(data.subarray(offset, offset + nameLength));
    offset += nameLength;
    const length = new DataView(
      data.buffer,
      data.byteOffset + offset,
      4,
    ).getUint32(0, true);
    offset += 4;
    if (length > data.byteLength - offset) {
      throw new Error("Truncated RisuSave block payload");
    }
    let bytes = data.subarray(offset, offset + length);
    offset += length;
    if (type === 0) continue;
    if (compressed) {
      bytes = gunzipSync(
        bytes,
        maxOutputBytes === undefined
          ? undefined
          : { maxOutputLength: Math.max(1, maxOutputBytes - decodedBytes) },
      );
    }
    decodedBytes += bytes.byteLength;
    if (maxOutputBytes !== undefined && decodedBytes > maxOutputBytes) {
      throw new Error("RisuSave exceeds decoded size limit");
    }
    const parsed: unknown = JSON.parse(decoder.decode(bytes));
    if (!isJsonValue(parsed)) {
      throw new Error("RisuSave block payload is not valid JSON");
    }
    const value = parsed;
    switch (type) {
      case 1: {
        if (value && typeof value === "object" && !Array.isArray(value)) {
          const { __directory: _directory, ...root } = value;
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
          Object.assign(database, root);
        }
        break;
      }
      case 2:
      case 7: {
        const characters = database.characters;
        const characterList = Array.isArray(characters) ? characters : [];
        characterList.push(value);
        database.characters = characterList;
        break;
      }
      case 4:
        database.botPresets = value;
        break;
      case 5:
        database.modules = value;
        break;
      case 8:
        if (value && typeof value === "object" && !Array.isArray(value)) {
          const key = value.key;
          if (typeof key === "string") {
            Object.defineProperty(database, key, {
              value: value.data,
              enumerable: true,
              writable: true,
              configurable: true,
            });
          }
        }
        break;
      case 9:
        database.plugins = value;
        break;
      case 10:
        database.loadouts = value;
        break;
      case 11:
        database.pluginCustomStorage = value;
        break;
      case 12:
        if (name.startsWith("kv:")) {
          const spaces = database.upstreamSaveKV;
          if (spaces && typeof spaces === "object" && !Array.isArray(spaces)) {
            spaces[name.slice(3)] = value;
          } else {
            const created: JsonObject = {};
            Reflect.setPrototypeOf(created, null);
            created[name.slice(3)] = value;
            database.upstreamSaveKV = created;
          }
        }
        break;
      case 6:
        throw new Error(
          "RisuSave contains remote blocks; export a local backup from the original device",
        );
      default:
        throw new Error(`Unsupported RisuSave block type: ${type}`);
    }
    loadedBlocks.add(name);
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
