import {
  writeFile,
  BaseDirectory,
  readFile,
  mkdir,
  remove,
  readDir,
} from "@tauri-apps/plugin-fs";
import { forageStorage } from "../../core/globalApi.svelte";
import { isTauri } from "src/ts/core/platform";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage, hasSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import {
  CHARACTER_KEYS,
  type CharacterFields,
} from "@risuai/protocol/domain/character.ts";
import {
  GROUP_CHAT_KEYS,
  type GroupChatFields,
} from "@risuai/protocol/domain/groupChat.ts";
import type { ChatFields, ChatUpdate } from "@risuai/protocol/domain/chat.ts";
import type { Message } from "@risuai/protocol/domain/database.ts";
import { commitChatMessages } from "../../storage/sql/messagePersistence";
import { NodeStorage } from "../../storage/files/nodeStorage";
import {
  compress as fflateCompress,
  decompress as fflateDecompress,
} from "fflate";
import { alertClear, alertConfirm, alertWait } from "../../gui/alert";
import { SvelteSet } from "svelte/reactivity";
import * as m from "src/paraglide/messages";
import type { Database } from "@risuai/protocol/domain/legacy/database.ts";
import {
  coldStorageBackupDataSchema,
  coldStorageChatRecordSchema,
  coldStorageMessageListSchema,
  type ColdStorageBackupData,
} from "./coldStorageSchemas";
import {
  coldStorageHeader,
  getColdStorageAffectedCharacters,
  getColdStorageBackupName,
  listColdDataKeysFromDb,
  type ColdStorageDatabaseReference,
} from "./coldstorageData";

export {
  coldStorageHeader,
  getColdStorageBackupKey,
  getColdStorageBackupName,
  isColdStorageBackupData,
  replaceColdStoragePayloadResources,
  listColdDataKeysFromDb,
} from "./coldstorageData";

const SHARED_TEXT_ENCODER = new TextEncoder();
const SHARED_TEXT_DECODER = new TextDecoder();
const CHAT_READ_KEYS: [keyof ChatFields, ...(keyof ChatFields)[]] = [
  "id",
  "characterId",
  "position",
  "lastDate",
  "activeBranchId",
  "note",
  "globalAuthorNoteId",
  "name",
  "localLore",
  "sdData",
  "supaMemoryData",
  "hypaV2Data",
  "lastMemory",
  "suggestMessages",
  "isStreaming",
  "activeStreamingDisplayOptimizationMode",
  "scriptstate",
  "modules",
  "bindedPersona",
  "fmIndex",
  "hypaV3Data",
  "folderId",
  "bookmarks",
  "useLocallySetGlobalVariables",
  "GLGlobalVariables",
  "onboardingDone",
  "btwSessions",
  "activeBtwSessionId",
];
const CHARACTER_READ_KEYS: [keyof CharacterFields, ...(keyof CharacterFields)[]] =
  [CHARACTER_KEYS[0], ...CHARACTER_KEYS.slice(1)];
const GROUP_READ_KEYS: [keyof GroupChatFields, ...(keyof GroupChatFields)[]] =
  [GROUP_CHAT_KEYS[0], ...GROUP_CHAT_KEYS.slice(1)];

function getActiveNodeStorage(): NodeStorage | null {
  const storage = forageStorage.realStorage;
  return storage instanceof NodeStorage ? storage : null;
}

async function decompress(data: Uint8Array) {
  return new Promise<Uint8Array>((resolve, reject) => {
    fflateDecompress(data, (err, decompressed) => {
      if (err) return reject(err);

      resolve(decompressed);
    });
  });
}

async function decodeColdStorageValue(data: Uint8Array): Promise<unknown> {
  const text = SHARED_TEXT_DECODER.decode(await decompress(data));
  return JSON.parse(text);
}

async function readNodeColdStorageItem(
  nodeStorage: NodeStorage,
  key: string,
): Promise<unknown | null> {
  if (nodeStorage.sql.isEnabled()) {
    return await nodeStorage.sql.coldStorage.get(key);
  }

  const f = await nodeStorage.getItem("coldstorage/" + key);
  if (!f) return null;

  return await decodeColdStorageValue(new Uint8Array(f));
}

async function readTauriColdStorageItem(key: string): Promise<unknown | null> {
  const f = await readFile("./coldstorage/" + key + ".json", {
    baseDir: BaseDirectory.AppData,
  });
  return await decodeColdStorageValue(new Uint8Array(f));
}

async function readOpfsColdStorageItem(key: string): Promise<unknown | null> {
  const opfs = await navigator.storage.getDirectory();
  const file = await opfs.getFileHandle("coldstorage_" + key + ".json");
  const d = await file.getFile();
  const buf = await d.arrayBuffer();
  return await decodeColdStorageValue(new Uint8Array(buf));
}

export async function getColdStorageItem(
  key: string,
): Promise<unknown | null> {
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

async function writeSqlColdStorageItem(
  nodeStorage: NodeStorage,
  key: string,
  value: unknown,
): Promise<boolean> {
  try {
    await nodeStorage.sql.coldStorage.set(key, value);
    return true;
  } catch (error) {
    console.error("Cold storage PostgreSQL write failed:", error);
    return false;
  }
}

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

async function listNodeColdStorageKeys(
  nodeStorage: NodeStorage,
): Promise<string[]> {
  if (nodeStorage.sql.isEnabled()) {
    const coldStorage = nodeStorage.sql.coldStorage;
    const total = await coldStorage.count();
    const keys: string[] = [];
    const pageSize = 500;
    for (let offset = 0; offset < total; offset += pageSize) {
      keys.push(...(await coldStorage.keys({ offset, limit: pageSize })));
    }
    return keys;
  }

  const fullKeys = await nodeStorage.keys();
  return fullKeys
    .filter((k) => k.startsWith("coldstorage/"))
    .map((k) => k.replace("coldstorage/", ""));
}

async function listTauriColdStorageKeys(): Promise<string[]> {
  const entries = await readDir("./coldstorage", {
    baseDir: BaseDirectory.AppData,
  });
  return entries
    .filter((e) => e.name.endsWith(".json"))
    .map((e) => e.name.slice(0, -5));
}

async function listOpfsColdStorageKeys(): Promise<string[]> {
  const opfs = await navigator.storage.getDirectory();
  const entries = opfs.entries();
  const keys: string[] = [];
  for await (const [name] of entries) {
    if (name.startsWith("coldstorage_") && name.endsWith(".json")) {
      keys.push(name.slice(12, -5));
    }
  }
  return keys;
}

async function listColdStorageItemKeys(): Promise<string[]> {
  const nodeStorage = getActiveNodeStorage();
  if (nodeStorage) return await listNodeColdStorageKeys(nodeStorage);
  if (isTauri) return await listTauriColdStorageKeys();
  return await listOpfsColdStorageKeys();
}

export async function listColdStorageItems(): Promise<{ items: string[] }> {
  return {
    items: await listColdStorageItemKeys(),
  };
}

export async function cleanColdStorage() {
  const actualUsedKeys = await listColdDataKeys();
  const nodeStorage = getActiveNodeStorage();
  if (nodeStorage?.sql.isEnabled()) {
    const deleted = await nodeStorage.sql.coldStorage.prune(actualUsedKeys);
    console.log(
      "Cleaned PostgreSQL cold storage, retained keys:",
      actualUsedKeys,
      "deleted:",
      deleted,
    );
    alertClear();
    return;
  }
  const allKeys = (await listColdStorageItems()).items;
  const usedKeysSet = new SvelteSet(actualUsedKeys);
  const unusedKeys = allKeys.filter((k) => !usedKeysSet.has(k));
  console.log(
    "Cleaning cold storage, actual used keys:",
    actualUsedKeys,
    "all keys:",
    allKeys,
    "unused keys:",
    unusedKeys,
  );

  if (nodeStorage) await removeColdStorageItems(unusedKeys);
  else {
    for (let i = 0; i < unusedKeys.length; i++) {
      const key = unusedKeys[i];
      alertWait(
        `Removing unused cold storage item: ${key} (${i + 1} / ${unusedKeys.length})`,
      );
      await removeColdStorageItems([key]);
    }
  }

  alertClear();
}

async function removeNodeColdStorageItems(
  nodeStorage: NodeStorage,
  keys: string[],
): Promise<void> {
  try {
    if (nodeStorage.sql.isEnabled()) {
      await nodeStorage.sql.coldStorage.delete(keys);
      return;
    }
    const deleteKeys = keys.map((k) => "coldstorage/" + k);
    await nodeStorage.removeItem(deleteKeys);
  } catch (error) {
    console.error(error);
  }
}

async function removeTauriColdStorageItems(keys: string[]): Promise<void> {
  try {
    for (let i = 0; i < keys.length; i++) {
      await remove("./coldstorage/" + keys[i] + ".json", {
        baseDir: BaseDirectory.AppData,
      });
    }
  } catch (error) {
    console.error(error);
  }
}

async function removeOpfsColdStorageItems(keys: string[]): Promise<void> {
  try {
    const opfs = await navigator.storage.getDirectory();
    for (let i = 0; i < keys.length; i++) {
      await opfs.removeEntry("coldstorage_" + keys[i] + ".json");
    }
  } catch (error) {
    console.error(error);
  }
}

async function removeColdStorageItems(keys: string[]) {
  const nodeStorage = getActiveNodeStorage();
  if (nodeStorage) {
    await removeNodeColdStorageItems(nodeStorage, keys);
    return;
  }
  if (isTauri) {
    await removeTauriColdStorageItems(keys);
    return;
  }
  await removeOpfsColdStorageItems(keys);
}

export function listColdDataKeys(
  db?: Pick<Database, "characters">,
): Promise<string[]> {
  return Promise.resolve(listColdDataKeysFromDb(db ?? { characters: [] }));
}

export type ColdStorageBackupPayload = {
  key: string;
  backupName: string;
  value: ColdStorageBackupData;
  encoded: Uint8Array;
};

export async function collectColdStorageBackupPayloads(
  db?: Pick<Database, "characters">,
  onProgress?: (current: number, total: number, key?: string) => void,
): Promise<{
  payloads: ColdStorageBackupPayload[];
  missingKeys: string[];
  invalidKeys: string[];
}> {
  const coldKeys = await listColdDataKeys(db);
  const payloads: ColdStorageBackupPayload[] = [];
  const missingKeys: string[] = [];
  const invalidKeys: string[] = [];

  onProgress?.(0, coldKeys.length);
  for (let index = 0; index < coldKeys.length; index++) {
    const key = coldKeys[index];
    onProgress?.(index, coldKeys.length, key);
    try {
      const value = await getColdStorageItem(key);
      if (!value) {
        missingKeys.push(key);
        continue;
      }

      const parsed = coldStorageBackupDataSchema.safeParse(value);
      if (!parsed.success) {
        invalidKeys.push(key);
        continue;
      }

      payloads.push({
        key,
        backupName: getColdStorageBackupName(key),
        value: parsed.data,
        encoded: SHARED_TEXT_ENCODER.encode(JSON.stringify(parsed.data)),
      });
    } catch (error) {
      console.error(`Failed to read cold storage item ${key}:`, error);
      missingKeys.push(key);
    } finally {
      onProgress?.(index + 1, coldKeys.length, key);
    }
  }

  return { payloads, missingKeys, invalidKeys };
}

export async function confirmIncompleteColdStorageOperation(
  db: ColdStorageDatabaseReference,
  unavailableKeys: Iterable<string>,
  operation: "backup" | "restore",
): Promise<boolean> {
  const uniqueUnavailableKeys = Array.from(new SvelteSet(unavailableKeys));
  if (uniqueUnavailableKeys.length === 0) return true;

  const affected = getColdStorageAffectedCharacters(db, uniqueUnavailableKeys);
  const characterNames = affected.characterNames.join(", ");
  const message =
    operation === "backup"
      ? m.errors_coldStorageIncompleteBackupConfirm({
          characterNames:
            characterNames || m.errors_coldStorageUnknownCharacters(),
          unavailableCount: uniqueUnavailableKeys.length,
          unresolvedCount: affected.unresolvedKeys.length,
        })
      : m.errors_coldStorageIncompleteRestoreConfirm({
          characterNames:
            characterNames || m.errors_coldStorageUnknownCharacters(),
          unavailableCount: uniqueUnavailableKeys.length,
          unresolvedCount: affected.unresolvedKeys.length,
        });

  return await alertConfirm(message);
}

function restoreColdData(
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
 * Restores cold-storage-backed messages when the first message of a chat is
 * only a cold-storage pointer.
 *
 * @param messages - Resident message window of the target chat.
 * @returns The restored message list and any chat field patch to persist
 * (`null` patch when no restore was needed).
 */
export async function restoreColdStorageMessagesIfNeeded(
  messages: Message[],
): Promise<{
  messages: Message[];
  chatPatch: ChatUpdate | null;
}> {
  const first = messages.at(0);
  if (!first || !first.data.startsWith(coldStorageHeader)) {
    return { messages, chatPatch: null };
  }

  const coldDataKey = first.data.slice(coldStorageHeader.length);
  const coldData = await getColdStorageItem(coldDataKey);
  const restored = restoreColdData(coldData);
  if (restored) return restored;

  // Cold storage data is missing or corrupted.
  // Replace with an error message so the user knows what happened
  // instead of silently showing a broken pointer.
  console.error(`Cold storage data not found for key: ${coldDataKey}`);
  return {
    messages: [
      {
        time: Date.now(),
        data: `[Cold storage data could not be loaded. Key: ${coldDataKey}]`,
        role: "char",
      },
    ],
    chatPatch: { lastDate: Date.now() },
  };
}

function collectMessageIds(messages: Message[]): string[] {
  const messageIds: string[] = [];
  for (const message of messages) {
    if (message.chatId) messageIds.push(message.chatId);
  }
  return messageIds;
}

/**
 * Persists any cold-storage restoration needed for an already-loaded message
 * array without issuing an extra `sql.message.list` read.
 * 이미 불러온 메시지 배열에 대해 추가 `sql.message.list` 조회 없이 필요한
 * 콜드 스토리지 복원만 영속화함.
 *
 * @param chatId - Owning chat identifier. 소유 채팅 식별자.
 * @param messages - Loaded chat messages. 불러온 채팅 메시지 목록.
 * @param sql - SQL storage instance. SQL 저장소 인스턴스.
 * @returns Restored messages and whether cold storage was hydrated. 복원된 메시지 목록과 복원 여부.
 */
export async function restoreColdStorageForChat(
  chatId: string,
  messages: Message[],
  sql?: Awaited<ReturnType<typeof getSqlStorage>>,
): Promise<{ messages: Message[]; restored: boolean }> {
  const { messages: restoredMessages, chatPatch } =
    await restoreColdStorageMessagesIfNeeded(messages);
  if (!chatPatch && restoredMessages === messages) {
    return { messages, restored: false };
  }
  const storage = sql ?? (await getSqlStorage());
  if (chatPatch) {
    await storage.chat.update(chatId, chatPatch);
  }
  if (restoredMessages !== messages) {
    await commitChatMessages(
      chatId,
      restoredMessages,
      collectMessageIds(messages),
      true,
    );
  }
  return { messages: restoredMessages, restored: true };
}

/**
 * Ensures the active chat's resident message window is hydrated, restoring
 * cold-storage-backed chats when needed.
 * 활성 채팅의 상주 메시지 창이 로드되었는지 확인하고, 필요 시 콜드 스토리지
 * 기반 채팅을 복원함.
 *
 * @param options - `full` loads the complete message history (generation);
 * otherwise a bounded recent window is loaded. `full`이면 전체 메시지 이력을 불러옴.
 * @returns Hydrated messages and restore flag, or null when skipped or failed. 복원된 메시지와 복원 여부, 건너뛰거나 실패 시 null.
 */
export async function preLoadChat(
  options: { full?: boolean; generation?: boolean } = {},
): Promise<{ messages: Message[]; restored: boolean } | null> {
  const chatId = activeSelection.chatId;
  if (!chatId || !hasSqlStorage()) return null;

  try {
    const sql = await getSqlStorage();
    const messages = await sql.message.list(chatId, {
      mode: options.full ? "full" : "generation",
    });
    return await restoreColdStorageForChat(chatId, messages, sql);
  } catch (error) {
    console.error(`SQL loadChat failed for chat ${chatId}:`, error);
    return null;
  }
}

/**
 * Loads a non-active chat's fields and full message history straight from
 * {@link ISqlStorage}, restoring cold-storage-backed chats when needed.
 *
 * @param characterId - Owning character identifier.
 * @param chatId - Target chat identifier.
 * @returns The chat fields and messages, or `null` when the chat is missing.
 */
export async function loadChatDataForTarget(
  characterId: string,
  chatId: string,
): Promise<{
  characterFields: CharacterFields | GroupChatFields | null;
  chatFields: ChatFields | null;
  messages: Message[];
} | null> {
  if (!hasSqlStorage()) return null;
  const sql = await getSqlStorage();
  const [characterFields, chatFields, messages] = await Promise.all([
    sql.character
      .read(characterId, ...CHARACTER_READ_KEYS)
      .catch(() =>
        sql.group
          .read(characterId, ...GROUP_READ_KEYS)
          .catch(() => null),
      ),
    sql.chat.read(chatId, ...CHAT_READ_KEYS).catch(() => null),
    sql.message.list(chatId, { mode: "full" }).catch((): Message[] => []),
  ]);
  if (!chatFields) return null;

  const { messages: restoredMessages, chatPatch } =
    await restoreColdStorageMessagesIfNeeded(messages);
  if (chatPatch) {
    try {
      await sql.chat.update(chatId, chatPatch);
    } catch (error) {
      console.error(
        `Failed to persist cold storage restore for ${chatId}:`,
        error,
      );
    }
  }
  return {
    characterFields,
    chatFields,
    messages: restoredMessages,
  };
}
