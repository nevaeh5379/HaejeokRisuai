import { Sha256 } from "@aws-crypto/sha256-js";
import { hashAuthorNote } from "@risuai/protocol/src/authorNotes.ts";
import { z } from "zod";
import { encodeStorageSyncValue } from "@risuai/protocol/storageSyncValueCodec.ts";
import type { LegacyBackupSqlRecord } from "@risuai/backup-core/format/legacyRecords";
import type {
  ISqlStorage,
  SqlChatBranchGraphLink,
  SqlStorageSyncSummary,
} from "@risuai/storage-core/sqlStorage";
import { sqlMessageData } from "../sql/sqlCommit";
import { CHARACTER_KEYS } from "@risuai/protocol/domain/character.ts";
import type {
  CharacterFields,
} from "@risuai/protocol/domain/character.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import { PRESET_SETTING_KEYS } from "@risuai/protocol/domain/presetSchema.ts";

const CHARACTER_READ_KEYS: [
  keyof CharacterFields,
  ...(keyof CharacterFields)[],
] = ["chaId", ...CHARACTER_KEYS.filter((key) => key !== "chaId")];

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

const ALL_PRESET_READ_KEYS: [keyof PresetFields, ...(keyof PresetFields)[]] = [
  "id",
  "position",
  "name",
  "image",
  ...PRESET_SETTING_KEYS,
];

export const STORAGE_SYNC_SQL_FORMAT_VERSION = 1 as const;
export const STORAGE_SYNC_SOURCE_PAGE_SIZE = 256;
export const STORAGE_SYNC_SOURCE_CHUNK_SIZE = 4 * 1024 * 1024;
const SETTING_BATCH_SIZE = 32;

export interface StorageSyncSqlSourcePlan {
  formatVersion: typeof STORAGE_SYNC_SQL_FORMAT_VERSION;
  size: number;
  recordCount: number;
  sha256: string;
  sourceRevision: number;
  requiresPluginRecords: boolean;
}
export type StorageSyncSqlRecord =
  LegacyBackupSqlRecord | { type: "cold-storage"; key: string; value: unknown };
export class StorageSyncSourceRevisionChangedError extends Error {
  constructor(
    readonly expectedRevision: number,
    readonly currentRevision: number,
  ) {
    super(
      `Storage sync source changed from revision ${expectedRevision} to ${currentRevision}. Refresh the preview and retry.`,
    );
    this.name = "StorageSyncSourceRevisionChangedError";
  }
}

function assertCachedRevision(storage: ISqlStorage, expectedRevision: number) {
  const current = storage.getRevision();
  if (current !== expectedRevision) {
    throw new StorageSyncSourceRevisionChangedError(expectedRevision, current);
  }
}

async function assertAuthoritativeRevision(
  storage: ISqlStorage,
  expectedRevision: number,
): Promise<SqlStorageSyncSummary> {
  const summary = await storage.getStorageSyncSummary();
  const current = summary?.revision ?? storage.getRevision();
  if (!summary || current !== expectedRevision) {
    throw new StorageSyncSourceRevisionChangedError(expectedRevision, current);
  }

  return summary;
}
const settingKeysCapableSchema = z.object({
  keys: z.function(),
});

const settingGetManyCapableSchema = z.object({
  getMany: z.function(),
});

const branchGraphPageCapableSchema = z.object({
  graphPage: z.function(),
});

async function* iterateSettings(
  storage: ISqlStorage,
  expectedRevision: number,
): AsyncGenerator<StorageSyncSqlRecord> {
  if (!settingKeysCapableSchema.safeParse(storage.setting).success) {
    throw new Error(
      "This SQL backend cannot enumerate persisted setting keys.",
    );
  }

  const keys = [...new Set(await storage.setting.keys())].sort((a, b) =>
    a.localeCompare(b),
  );
  const hasGetMany = settingGetManyCapableSchema.safeParse(
    storage.setting,
  ).success;
  for (let offset = 0; offset < keys.length; offset += SETTING_BATCH_SIZE) {
    assertCachedRevision(storage, expectedRevision);
    const batch = keys.slice(offset, offset + SETTING_BATCH_SIZE);
    if (hasGetMany) {
      const values = await storage.setting.getMany(batch);
      for (const key of batch) {
        yield { type: "setting", key, value: values[key] };
      }

      continue;
    }
    for (const key of batch) {
      yield { type: "setting", key, value: await storage.setting.get(key) };
    }
  }
}

async function* iteratePluginStorage(
  storage: ISqlStorage,
): AsyncGenerator<StorageSyncSqlRecord> {
  const count = await storage.pluginCustomStorage.count();
  const rawKeys =
    count > 0
      ? await storage.pluginCustomStorage.keys({ offset: 0, limit: count })
      : [];
  const keys = [...new Set(rawKeys)].sort((a, b) => a.localeCompare(b));
  for (const key of keys) {
    yield {
      type: "plugin-storage",
      key,
      value: await storage.pluginCustomStorage.get(key),
    };
  }
}

async function* iteratePlugins(
  storage: ISqlStorage,
  expectedRevision: number,
): AsyncGenerator<StorageSyncSqlRecord> {
  const plugins = await storage.plugin.loadAll();
  for (const { id, position, ...data } of plugins) {
    assertCachedRevision(storage, expectedRevision);
    const script = await storage.plugin.script.load(id);
    if (!script) {
      throw new Error(`Plugin script disappeared during backup: ${id}`);
    }
    yield { type: "plugin", id, position, data, script: script.script };
  }
}
async function* iterateModules(
  storage: ISqlStorage,
): AsyncGenerator<StorageSyncSqlRecord> {
  const count = await storage.module.count();
  const summaries =
    count > 0 ? await storage.module.list({ offset: 0, limit: count }) : [];
  for (let position = 0; position < summaries.length; position++) {
    const summary = summaries[position];
    if (!summary.id) {
      throw new Error("Storage sync encountered a module without an id.");
    }
    const moduleData = await storage.module.read(summary.id);
    yield { type: "module", position, id: summary.id, data: moduleData };
  }
}

async function* iteratePresets(
  storage: ISqlStorage,
): AsyncGenerator<StorageSyncSqlRecord> {
  const count = await storage.preset.count();
  const summaries =
    count > 0
      ? [...(await storage.preset.list({ offset: 0, limit: count }))].sort(
          (left, right) =>
            left.position - right.position || left.id.localeCompare(right.id),
        )
      : [];
  for (const summary of summaries) {
    const preset = await storage.preset.read(
      summary.id,
      ...ALL_PRESET_READ_KEYS,
    );
    const data = { ...preset };
    Reflect.deleteProperty(data, "id");
    yield { type: "preset", position: summary.position, id: summary.id, data };
  }
}

async function* iterateColdStorage(
  storage: ISqlStorage,
): AsyncGenerator<StorageSyncSqlRecord> {
  const count = await storage.coldStorage.count();
  const items =
    count > 0
      ? await storage.coldStorage.keys({ offset: 0, limit: count })
      : [];
  const keys = [...new Set(items)].sort();
  for (const key of keys) {
    yield {
      type: "cold-storage",
      key,
      value: await storage.coldStorage.get(key),
    };
  }
}
function requireBranchPageLoader(storage: ISqlStorage) {
  if (!branchGraphPageCapableSchema.safeParse(storage.branch).success) {
    throw new Error(
      "This SQL backend cannot page branch graph messages. Upgrade the storage implementation before syncing.",
    );
  }

  return storage.branch.graphPage.bind(storage.branch);
}

function linkByMessageId(links: SqlChatBranchGraphLink[]) {
  return new Map(links.map((link) => [link.messageId, link]));
}

function* yieldBranchMetadata(
  page: Awaited<ReturnType<ISqlStorage["branch"]["graphPage"]>>,
  chatId: string,
): Generator<StorageSyncSqlRecord> {
  for (const branch of page.branches) {
    yield { type: "branch", chatId, data: branch };
  }
  if (page.activeBranchId) {
    yield { type: "active-branch", chatId, branchId: page.activeBranchId };
  }
}

function validateBranchPage(
  page: Awaited<ReturnType<ISqlStorage["branch"]["graphPage"]>>,
  offset: number,
  pageSize: number,
  chatId: string,
): void {
  if (
    page.offset !== offset ||
    page.messages.length > pageSize ||
    page.total < offset
  ) {
    throw new Error(`Storage sync branch page is invalid for chat ${chatId}.`);
  }
}

function* yieldPageMessages(
  page: Awaited<ReturnType<ISqlStorage["branch"]["graphPage"]>>,
  chatId: string,
): Generator<StorageSyncSqlRecord> {
  const links = linkByMessageId(page.links);
  for (const message of page.messages) {
    const id = message.chatId;
    if (!id) {
      throw new Error(
        `Storage sync encountered a message without an id in chat ${chatId}.`,
      );
    }
    const link = links.get(id);
    if (!link) {
      throw new Error(`Storage sync branch link is missing for message ${id}.`);
    }
    if (!Number.isSafeInteger(link.position) || Number(link.position) < 0) {
      throw new Error(
        "The storage backend does not expose branch message positions required for lossless sync. Upgrade it before syncing.",
      );
    }

    yield {
      type: "message",
      chatId,
      id,
      position: Number(link.position),
      parentMessageId: link.parentMessageId,
      originBranchId: link.originBranchId,
      data: sqlMessageData(message),
    };
  }
}

function assertBranchPageAdvanced(
  nextOffset: number,
  offset: number,
  total: number,
  chatId: string,
): void {
  if (nextOffset <= offset || nextOffset >= total) {
    throw new Error(
      `Storage sync branch paging did not advance for chat ${chatId}.`,
    );
  }
}

async function* iterateChatGraph(
  storage: ISqlStorage,
  chatId: string,
  expectedRevision: number,
  pageSize: number,
): AsyncGenerator<StorageSyncSqlRecord> {
  const loadPage = requireBranchPageLoader(storage);
  let offset = 0;
  let emittedMetadata = false;
  for (;;) {
    assertCachedRevision(storage, expectedRevision);
    const page = await loadPage(chatId, offset, pageSize);
    if (!emittedMetadata) {
      yield* yieldBranchMetadata(page, chatId);
      emittedMetadata = true;
    }
    validateBranchPage(page, offset, pageSize, chatId);
    yield* yieldPageMessages(page, chatId);
    const nextOffset = page.offset + page.messages.length;
    if (!page.hasMore) break;
    assertBranchPageAdvanced(nextOffset, offset, page.total, chatId);
    offset = nextOffset;
  }
}

async function listAllCharacters(
  storage: ISqlStorage,
  expectedRevision: number,
  pageSize: number,
): Promise<Array<{ chaId: string }>> {
  const characters: Array<{ chaId: string }> = [];
  let charOffset = 0;
  for (;;) {
    assertCachedRevision(storage, expectedRevision);
    const page = await storage.character.list({
      offset: charOffset,
      limit: pageSize,
    });
    characters.push(...page);
    if (page.length < pageSize) return characters;
    charOffset += page.length;
  }
}

async function* iterateCharacterChats(
  storage: ISqlStorage,
  characterId: string,
  expectedRevision: number,
  pageSize: number,
): AsyncGenerator<StorageSyncSqlRecord> {
  const chatCount = await storage.chat.count(characterId);
  const chats =
    chatCount > 0
      ? await storage.chat.list(characterId, {
          offset: 0,
          limit: chatCount,
        })
      : [];
  for (let chatPosition = 0; chatPosition < chats.length; chatPosition++) {
    assertCachedRevision(storage, expectedRevision);
    const chatId = chats[chatPosition].id;
    if (!chatId) {
      throw new Error(
        `Storage sync encountered a chat without an id for character ${characterId}.`,
      );
    }
    const chatFields = await storage.chat.read(chatId, ...CHAT_READ_KEYS);
    const chatData = { ...chatFields };
    Reflect.deleteProperty(chatData, "id");
    yield {
      type: "chat",
      characterId,
      position: chatPosition,
      id: chatId,
      data: chatData,
    };
    yield* iterateChatGraph(storage, chatId, expectedRevision, pageSize);
  }
}

async function* iterateEntities(
  storage: ISqlStorage,
  expectedRevision: number,
  pageSize: number,
): AsyncGenerator<StorageSyncSqlRecord> {
  const characters = await listAllCharacters(
    storage,
    expectedRevision,
    pageSize,
  );
  for (let position = 0; position < characters.length; position++) {
    assertCachedRevision(storage, expectedRevision);
    const id = characters[position].chaId;
    if (!id) {
      throw new Error("Storage sync encountered a character without an id.");
    }
    const fields = await storage.character.read(id, ...CHARACTER_READ_KEYS);
    const characterData = { ...fields };
    Reflect.deleteProperty(characterData, "chaId");
    yield {
      type: "character",
      position,
      id,
      data: characterData,
    };

    yield* iterateCharacterChats(storage, id, expectedRevision, pageSize);
  }
}

export async function* iterateStorageSyncSqlRecords(
  storage: ISqlStorage,
  options: { expectedRevision: number; pageSize?: number },
): AsyncGenerator<StorageSyncSqlRecord> {
  const pageSize = Math.max(
    1,
    Math.min(
      500,
      Math.floor(options.pageSize ?? STORAGE_SYNC_SOURCE_PAGE_SIZE),
    ),
  );
  await assertAuthoritativeRevision(storage, options.expectedRevision);
  yield {
    type: "meta",
    formatVersion: STORAGE_SYNC_SQL_FORMAT_VERSION,
    revision: options.expectedRevision,
  };
  yield* iterateSettings(storage, options.expectedRevision);
  const noteCount = await storage.authorNote.count();
  const notes =
    noteCount > 0
      ? await storage.authorNote.list({ offset: 0, limit: noteCount })
      : [];
  for (const note of notes) {
    assertCachedRevision(storage, options.expectedRevision);
    const data = await storage.authorNote.read(note.id);
    yield {
      type: "author-note",
      data: { ...data, contentHash: await hashAuthorNote(data.content) },
    };
  }
  yield {
    type: "author-note-settings",
    allowScriptWrite: await storage.authorNote.scriptWrite.get(),
  };
  assertCachedRevision(storage, options.expectedRevision);
  yield* iteratePluginStorage(storage);
  assertCachedRevision(storage, options.expectedRevision);
  yield* iteratePlugins(storage, options.expectedRevision);
  assertCachedRevision(storage, options.expectedRevision);
  yield* iterateModules(storage);
  assertCachedRevision(storage, options.expectedRevision);
  yield* iteratePresets(storage);
  assertCachedRevision(storage, options.expectedRevision);
  yield* iterateColdStorage(storage);
  assertCachedRevision(storage, options.expectedRevision);
  yield* iterateEntities(storage, options.expectedRevision, pageSize);
  await assertAuthoritativeRevision(storage, options.expectedRevision);
}

const textEncoder = new TextEncoder();

export function encodeStorageSyncSqlRecord(
  record: StorageSyncSqlRecord,
): Uint8Array {
  const encoded = encodeStorageSyncValue(record);
  return textEncoder.encode(`${JSON.stringify(encoded)}\n`);
}

function bytesToHex(bytes: Uint8Array): string {
  let result = "";
  for (const byte of bytes) result += byte.toString(16).padStart(2, "0");
  return result;
}

export async function measureStorageSyncSqlSource(
  storage: ISqlStorage,
  options: { expectedRevision: number; pageSize?: number },
): Promise<StorageSyncSqlSourcePlan> {
  const hash = new Sha256();
  let size = 0;
  let recordCount = 0;
  let requiresPluginRecords = false;
  for await (const record of iterateStorageSyncSqlRecords(storage, options)) {
    if (record.type === "plugin") requiresPluginRecords = true;
    const bytes = encodeStorageSyncSqlRecord(record);
    hash.update(bytes);
    size += bytes.byteLength;
    recordCount++;
  }
  return {
    formatVersion: STORAGE_SYNC_SQL_FORMAT_VERSION,
    size,
    recordCount,
    sha256: bytesToHex(await hash.digest()),
    sourceRevision: options.expectedRevision,
    requiresPluginRecords,
  };
}

export async function* iterateStorageSyncSqlChunks(
  storage: ISqlStorage,
  options: {
    expectedRevision: number;
    pageSize?: number;
    chunkSize?: number;
  },
): AsyncGenerator<Uint8Array> {
  const chunkSize = Math.max(
    1,
    Math.min(
      STORAGE_SYNC_SOURCE_CHUNK_SIZE,
      Math.floor(options.chunkSize ?? STORAGE_SYNC_SOURCE_CHUNK_SIZE),
    ),
  );
  let chunk = new Uint8Array(chunkSize);
  let used = 0;
  for await (const record of iterateStorageSyncSqlRecords(storage, options)) {
    const bytes = encodeStorageSyncSqlRecord(record);
    let offset = 0;
    while (offset < bytes.byteLength) {
      const length = Math.min(chunkSize - used, bytes.byteLength - offset);
      chunk.set(bytes.subarray(offset, offset + length), used);
      used += length;
      offset += length;
      if (used === chunkSize) {
        yield chunk;
        chunk = new Uint8Array(chunkSize);
        used = 0;
      }
    }
  }
  if (used > 0) yield chunk.slice(0, used);
}
