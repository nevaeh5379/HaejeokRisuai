import {
  BaseDirectory,
  readFile,
  writeFile,
  mkdir,
} from "@tauri-apps/plugin-fs";
import {
  compress as fflateCompress,
  decompress as fflateDecompress,
} from "fflate";
import { isTauri } from "src/ts/core/platform";
import type { ChatUpdate } from "@risuai/protocol/domain/chat.ts";
import type { Message } from "@risuai/protocol/domain/database.ts";
import { forageStorage } from "../../core/globalApi.svelte";
import { NodeStorage } from "../../storage/files/nodeStorage";
import { safeStructuredClone } from "../../util/polyfill";
import {
  coldStorageCharacterPayloadSchema,
  coldStorageCharacterResourceSchema,
  coldStorageChatRecordSchema,
  coldStorageMessageListSchema,
} from "../coldstorage/coldStorageSchemas";

const SHARED_TEXT_ENCODER = new TextEncoder();
const SHARED_TEXT_DECODER = new TextDecoder();

type ColdStorageCharacterResource = ReturnType<
  typeof coldStorageCharacterResourceSchema.parse
>;

/**
 * Replaces a string asset reference using the supplied lookup table.
 * 주어진 조회 테이블을 사용해 문자열 에셋 참조를 치환함.
 */
function replaceData(
  data: string,
  replacer: { [key: string]: string },
): string;
function replaceData(
  data: string | undefined,
  replacer: { [key: string]: string },
): string | undefined;
function replaceData(
  data: string | undefined,
  replacer: { [key: string]: string },
) {
  if (!data) return data;
  return replacer[data] ?? data;
}

/**
 * Rewrites character image, emotion, and asset references in place.
 * 캐릭터 이미지·감정·에셋 참조를 제자리에서 치환함.
 */
function replaceCharacterResources(
  cha: ColdStorageCharacterResource,
  replacer: { [key: string]: string },
): void {
  cha.image = replaceData(cha.image, replacer);
  if (cha.emotionImages) {
    for (let i = 0; i < cha.emotionImages.length; i++) {
      cha.emotionImages[i][1] = replaceData(cha.emotionImages[i][1], replacer);
    }
  }
  if (cha.type !== "group" && cha.additionalAssets) {
    for (let i = 0; i < cha.additionalAssets.length; i++) {
      cha.additionalAssets[i][1] = replaceData(
        cha.additionalAssets[i][1],
        replacer,
      );
    }
  }
}

/**
 * Replaces resource references inside a raw cold-storage character payload.
 * 원시 콜드 스토리지 캐릭터 페이로드 내부의 리소스 참조를 치환함.
 *
 * @param data - Raw cold-storage payload. 원시 콜드 스토리지 페이로드.
 * @param replacer - Old-to-new resource key mapping. 이전-새 리소스 키 매핑.
 * @returns Cloned payload with rewritten references, or the original value when unrecognized. 치환된 복제 페이로드 또는 인식되지 않은 원본 값.
 */
export function replaceColdStoragePayloadResources(
  data: unknown,
  replacer: { [key: string]: string },
): unknown {
  const parsed = coldStorageCharacterPayloadSchema.safeParse(data);
  if (!parsed.success) return data;

  const cloned = safeStructuredClone(parsed.data);
  replaceCharacterResources(cloned.character, replacer);
  return cloned;
}

/**
 * Restores messages and optional chat metadata from a raw cold-storage value.
 * 원시 콜드 스토리지 값에서 메시지와 선택적 채팅 메타데이터를 복원함.
 *
 * @param coldData - Raw cold-storage payload. 원시 콜드 스토리지 페이로드.
 * @returns Restored messages and chat patch, or `null` when invalid. 복원된 메시지와 채팅 패치, 유효하지 않으면 `null`.
 */
export function restoreColdData(
  coldData: unknown,
): { messages: Message[]; chatPatch: ChatUpdate } | null {
  const messagesParsed = coldStorageMessageListSchema.safeParse(coldData);
  if (messagesParsed.success) {
    return {
      messages: messagesParsed.data,
      chatPatch: { lastDate: Date.now() },
    };
  }

  const recordParsed = coldStorageChatRecordSchema.safeParse(coldData);
  if (!recordParsed.success) return null;
  const record = recordParsed.data;
  const chatPatch: ChatUpdate = { lastDate: Date.now() };
  if (record.hypaV2Data) chatPatch.hypaV2Data = record.hypaV2Data;
  if (record.hypaV3Data) chatPatch.hypaV3Data = record.hypaV3Data;
  if (record.scriptstate) chatPatch.scriptstate = record.scriptstate;
  if (record.localLore) chatPatch.localLore = record.localLore;
  return { messages: record.message, chatPatch };
}

/**
 * Returns the active `NodeStorage` backend when available.
 * 사용 가능한 경우 활성 `NodeStorage` 백엔드를 반환함.
 */
function getActiveNodeStorage(): NodeStorage | null {
  const storage = forageStorage.realStorage;
  return storage instanceof NodeStorage ? storage : null;
}

/**
 * Decompresses raw cold-storage bytes using fflate.
 * fflate를 사용해 원시 콜드 스토리지 바이트를 압축 해제함.
 */
async function decompress(data: Uint8Array): Promise<Uint8Array> {
  return new Promise<Uint8Array>((resolve, reject) => {
    fflateDecompress(data, (err, decompressed) => {
      if (err) return reject(err);
      resolve(decompressed);
    });
  });
}

/**
 * Decodes and JSON-parses compressed cold-storage bytes.
 * 압축된 콜드 스토리지 바이트를 디코딩하고 JSON으로 파싱함.
 */
async function decodeColdStorageValue(data: Uint8Array): Promise<unknown> {
  const text = SHARED_TEXT_DECODER.decode(await decompress(data));
  return JSON.parse(text);
}

/**
 * Reads a cold-storage item from the Node storage backend (SQL or file).
 * Node 저장소 백엔드(SQL 또는 파일)에서 콜드 스토리지 항목을 읽음.
 */
async function readNodeColdStorageItem(
  nodeStorage: NodeStorage,
  key: string,
): Promise<unknown> {
  if (nodeStorage.sql.isEnabled()) {
    const raw = await nodeStorage.sql.coldStorage.get(key);
    if (raw === null) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }

  const f = await nodeStorage.getItem("coldstorage/" + key);
  if (!f) return null;
  return await decodeColdStorageValue(new Uint8Array(f));
}

/**
 * Reads a cold-storage item from Tauri AppData storage.
 * Tauri AppData 저장소에서 콜드 스토리지 항목을 읽음.
 */
async function readTauriColdStorageItem(key: string): Promise<unknown> {
  const f = await readFile("./coldstorage/" + key + ".json", {
    baseDir: BaseDirectory.AppData,
  });
  return await decodeColdStorageValue(new Uint8Array(f));
}

/**
 * Reads a cold-storage item from browser OPFS storage.
 * 브라우저 OPFS 저장소에서 콜드 스토리지 항목을 읽음.
 */
async function readOpfsColdStorageItem(key: string): Promise<unknown> {
  const opfs = await navigator.storage.getDirectory();
  const file = await opfs.getFileHandle("coldstorage_" + key + ".json");
  const d = await file.getFile();
  const buf = await d.arrayBuffer();
  return await decodeColdStorageValue(new Uint8Array(buf));
}

/**
 * Reads an opaque cold-storage item across Node, Tauri, or OPFS backends.
 * Node, Tauri, 또는 OPFS 백엔드에서 불투명한 콜드 스토리지 항목을 읽음.
 *
 * @param key - Cold-storage item key. 콜드 스토리지 항목 키.
 * @returns Decoded cold-storage value, or `null` when unavailable. 디코딩된 콜드 스토리지 값 또는 사용할 수 없으면 `null`.
 */
export async function getColdStorageItem(key: string): Promise<unknown> {
  const nodeStorage = getActiveNodeStorage();
  if (nodeStorage) {
    try {
      return await readNodeColdStorageItem(nodeStorage, key);
    } catch {
      return null;
    }
  }

  if (isTauri) {
    try {
      return await readTauriColdStorageItem(key);
    } catch {
      return null;
    }
  }

  try {
    return await readOpfsColdStorageItem(key);
  } catch {
    return null;
  }
}

/**
 * JSON-serializes and compresses a cold-storage value.
 * 콜드 스토리지 값을 JSON으로 직렬화하고 압축함.
 */
async function compressColdStorageValue(
  value: unknown,
): Promise<Uint8Array | null> {
  try {
    const json = JSON.stringify(value);
    return await new Promise<Uint8Array>((resolve, reject) => {
      fflateCompress(SHARED_TEXT_ENCODER.encode(json), (err, result) => {
        if (err) return reject(err);
        resolve(result);
      });
    });
  } catch (error) {
    console.error("Cold storage compression failed:", error);
    return null;
  }
}

/**
 * Persists a cold-storage value into SQL storage.
 * 콜드 스토리지 값을 SQL 저장소에 저장함.
 */
async function writeSqlColdStorageItem(
  nodeStorage: NodeStorage,
  key: string,
  value: unknown,
): Promise<boolean> {
  try {
    const serialized =
      typeof value === "string" ? value : JSON.stringify(value);
    await nodeStorage.sql.coldStorage.set(key, serialized);
    return true;
  } catch (error) {
    console.error("Cold storage PostgreSQL write failed:", error);
    return false;
  }
}

/**
 * Persists compressed cold-storage bytes to the Node file backend.
 * 압축된 콜드 스토리지 바이트를 Node 파일 백엔드에 저장함.
 */
async function writeNodeColdStorageItem(
  nodeStorage: NodeStorage,
  key: string,
  compressed: Uint8Array,
): Promise<boolean> {
  try {
    await nodeStorage.setItem("coldstorage/" + key, compressed);
    return true;
  } catch (error) {
    console.error("Cold storage node write failed:", error);
    return false;
  }
}

/**
 * Persists compressed cold-storage bytes to Tauri AppData storage.
 * 압축된 콜드 스토리지 바이트를 Tauri AppData 저장소에 저장함.
 */
async function writeTauriColdStorageItem(
  key: string,
  compressed: Uint8Array,
): Promise<boolean> {
  try {
    await mkdir("./coldstorage", {
      recursive: true,
      baseDir: BaseDirectory.AppData,
    });
    await writeFile("./coldstorage/" + key + ".json", compressed, {
      baseDir: BaseDirectory.AppData,
    });
    return true;
  } catch (error) {
    console.error("Cold storage Tauri write failed:", error);
    return false;
  }
}

/**
 * Persists compressed cold-storage bytes to browser OPFS storage.
 * 압축된 콜드 스토리지 바이트를 브라우저 OPFS 저장소에 저장함.
 */
async function writeOpfsColdStorageItem(
  key: string,
  compressed: Uint8Array,
): Promise<boolean> {
  try {
    const opfs = await navigator.storage.getDirectory();
    const file = await opfs.getFileHandle("coldstorage_" + key + ".json", {
      create: true,
    });
    const writable = await file.createWritable();
    await writable.write(new Uint8Array(compressed));
    await writable.close();
    return true;
  } catch (error) {
    console.error("Cold storage OPFS write failed:", error);
    return false;
  }
}

/**
 * Persists an opaque cold-storage value across Node, Tauri, or OPFS backends.
 * Node, Tauri, 또는 OPFS 백엔드에 불투명한 콜드 스토리지 값을 저장함.
 *
 * @param key - Cold-storage item key. 콜드 스토리지 항목 키.
 * @param value - Value to persist. 저장할 값.
 * @returns `true` when written successfully. 저장 성공 시 `true`.
 */
export async function setColdStorageItem(
  key: string,
  value: unknown,
): Promise<boolean> {
  console.log("setting cold storage item", key);

  const nodeStorage = getActiveNodeStorage();
  if (nodeStorage?.sql.isEnabled()) {
    return await writeSqlColdStorageItem(nodeStorage, key, value);
  }

  const compressed = await compressColdStorageValue(value);
  if (!compressed) return false;

  if (nodeStorage) {
    return await writeNodeColdStorageItem(nodeStorage, key, compressed);
  }
  if (isTauri) return await writeTauriColdStorageItem(key, compressed);
  return await writeOpfsColdStorageItem(key, compressed);
}
