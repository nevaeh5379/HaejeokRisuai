import { z } from "zod";
import { createHash } from "node:crypto";
import { NO_AUTHOR_NOTE } from "../../../../shared/protocol/src/authorNotes.ts";
import {
  streamLocalBackupArchive,
  type LocalBackupArchiveExportAdapter,
  type LocalBackupArchiveStreamOptions,
} from "../../../../shared/backup/src/node/export/archive.ts";
import { LOCAL_BACKUP_EXPORT_DEFAULT_PAGE_SIZE } from "../../../../shared/backup/src/node/export/service.ts";
import {
  PortableDatabaseExportWriter,
  writeBackupContainerEntry,
  type PortableDatabaseStreamManifest,
} from "../../../../shared/backup/src/node/export/stream.ts";
import {
  encodeLegacyBackupDatabase as encodeLocalBackupDatabase,
  encodeLegacyCompatibleBackupDatabase,
} from "../../../../shared/backup/src/node/legacy/format.ts";
import type { LocalBackupExportJobStore } from "../../../../shared/backup/src/node/export/jobStore.ts";
import { createLocalBackupExportMetadata } from "../../../../shared/backup/src/export/plan.ts";
import {
  attachPortableDatabaseBranchGraphs,
  loadPortableBranchGraphForExport,
  type PortableBranchGraph,
} from "../../../../shared/backup/src/format/portableBranches.ts";
import { INLAY_BACKUP_PREFIX } from "../../../../shared/backup/src/container/entryPolicy.ts";
import type { LocalBackupMode, LocalBackupProgress } from "../../../../shared/backup/src/protocol/api.ts";
import type { LegacyBackupSqlRecord } from "../../../../shared/backup/src/format/legacyRecords.ts";
import type {
  SqlChatBranchSummary,
  SqlChatBranchGraphData,
  SqlChatBranchGraphPage,
} from "../../../../shared/storage/src/sqlStorage.ts";
import type { PresetFields } from "../../../../shared/protocol/domain/preset.ts";
import { PRESET_SETTING_KEYS } from "../../../../shared/protocol/domain/presetSchema.ts";
import {
  CHARACTER_KEYS,
  type CharacterFields,
} from "../../../../shared/protocol/domain/character.ts";
import type { ChatFields } from "../../../../shared/protocol/domain/chat.ts";
import type {
  Message,
  RisuModule,
} from "../../../../shared/protocol/domain/database.ts";
import type { AssetStorage } from "../serverTypes.ts";
import type { StorageRuntime } from "../storage/storageRuntime.ts";
import type { AssetStorageManager } from "../storage/assetStorage.ts";
import { keyToHex } from "../storage/assetStorage.ts";
import type { AssetCatalogService } from "../storage/assetCatalogService.ts";
import { iterateServerBackupPlugins } from "../sync/portableServerPluginExport.ts";
import { Packet } from "../http/packet.ts";
import { streamResponse, type ByteSink } from "../http/streamResponse.ts";

/** Preset field key schema. 프리셋 필드 키 스키마. */
const presetFieldKeySchema = z.enum(PRESET_SETTING_KEYS);

const ALL_PRESET_KEYS: readonly ["name", "image", ...(keyof PresetFields)[]] = [
  "name",
  "image",
  ...z.array(presetFieldKeySchema).parse(PRESET_SETTING_KEYS),
] as const;

/** Value held by a portable preset document field. 포터블 프리셋 문서 필드의 값 타입. */
type PresetDocumentValue = PresetFields[keyof PresetFields] | null | undefined;

/** Preset read back as its portable document. 포터블 문서 형태의 프리셋. */
type PortablePresetDocument = Record<string, PresetDocumentValue>;

const CHARACTER_KEYS_TUPLE: [
  keyof CharacterFields,
  ...(keyof CharacterFields)[],
] = [CHARACTER_KEYS[0], ...CHARACTER_KEYS.slice(1)];

const ALL_CHAT_KEYS = Object.freeze([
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
] as const);
const ALL_CHAT_KEYS_TUPLE: [keyof ChatFields, ...(keyof ChatFields)[]] = [
  ...ALL_CHAT_KEYS,
];

/** Settings excluded from the portable setting dump. 포터블 설정 덤프에서 제외되는 설정. */
const EXCLUDED_SETTINGS = new Set([
  "characters",
  "modules",
  "botPresets",
  "botPresetsId",
  "pluginCustomStorage",
]);

/** Preset row read back as its portable document. 포터블 문서 형태로 읽은 프리셋 행. */
interface PortablePresetRow {
  id: string;
  position: number;
  /** Unset fields are omitted; the writer serializes this document as-is. 미설정 필드는 생략되며 기록기는 문서를 그대로 직렬화한다. */
  preset: PortablePresetDocument;
}

/** Module row read back as its legacy document. 레거시 문서 형태로 읽은 모듈 행. */
interface PortableModuleRow {
  id: string;
  position: number;
  data: RisuModule;
}

/** Progress update reported while streaming the portable database. 포터블 데이터베이스 스트리밍 진행률 갱신. */
type LocalBackupProgressUpdate = {
  stage: LocalBackupProgress["stage"];
  current?: number;
  total?: number;
};

/** Progress reporter callback. 진행률 보고 콜백. */
type LocalBackupProgressReporter = (
  progress: LocalBackupProgressUpdate,
) => void;

/** Archive entry writer callback. 아카이브 항목 기록 콜백. */
type PortableWriteEntry = (
  name: string,
  source: Uint8Array | AsyncIterable<Uint8Array>,
  size: number,
) => Promise<void>;

/** Shared emit context for the portable database stream. 포터블 데이터베이스 스트림의 공유 방출 컨텍스트. */
interface PortableEmitContext {
  storageRuntime: StorageRuntime;
  writer: PortableExportWriter;
  pageSize: number;
}

/** Portable writer used by emit helpers. 방출 헬퍼가 사용하는 포터블 기록기. */
type PortableExportWriter = PortableDatabaseExportWriter;

/** Options accepted by the portable database stream. 포터블 데이터베이스 스트림 옵션. */
interface PortableStreamOptions extends LocalBackupArchiveStreamOptions {
  onRecord?: (record: LegacyBackupSqlRecord) => void;
  onProgress?: LocalBackupProgressReporter;
}

/** Dependencies for the export streaming pipeline. 내보내기 스트리밍 파이프라인 의존성. */
export interface LocalBackupExportStreamDependencies {
  storageRuntime: StorageRuntime;
  assetStorageManager: AssetStorageManager;
  assetCatalog: AssetCatalogService;
  exportJobs: LocalBackupExportJobStore;
}

/** Returns the asset storage from the manager. 관리자에서 자산 저장소를 반환한다. */
function assetManagerStorage(manager: {
  getStorage(): AssetStorage;
}): AssetStorage {
  return manager.getStorage();
}

/** Reads every chat row for one character. 캐릭터의 모든 채팅 행을 읽는다. */
async function readAllChatRows(
  storageRuntime: StorageRuntime,
  characterId: string,
) {
  const count = await storageRuntime.getStorage().chat.count(characterId);
  if (count === 0) return [];
  return await storageRuntime.getStorage().chat.list(characterId, {
    offset: 0,
    limit: count,
  });
}

/** Reads every plugin custom storage key. 모든 플러그인 커스텀 저장소 키를 읽는다. */
async function readAllPluginCustomStorageKeys(
  storageRuntime: StorageRuntime,
): Promise<string[]> {
  const total = await storageRuntime.getStorage().pluginCustomStorage.count();
  const keys: string[] = [];
  const pageSize = 500;
  for (let offset = 0; offset < total; offset += pageSize) {
    keys.push(
      ...(await storageRuntime.getStorage().pluginCustomStorage.keys({
        offset,
        limit: pageSize,
      })),
    );
  }
  return keys;
}

/** Encodes a logical asset name to its hex storage key. 논리 자산 이름을 16진수 저장소 키로 인코딩한다. */
function hexAssetKey(key: string): string {
  return String(keyToHex(key));
}

/** Opens a server-backup storage entry. 서버 백업 저장소 항목을 연다. */
async function openServerBackupStorageEntry(
  storage: AssetStorage,
  key: string,
) {
  const opened =
    typeof storage.openReadStream === "function"
      ? await storage.openReadStream(hexAssetKey(key))
      : await storage.read(hexAssetKey(key));
  return {
    exists: Boolean(opened.exists),
    source: opened.stream ?? opened.buffer ?? null,
    size: Number(opened.contentLength ?? opened.buffer?.length),
  };
}

/** Lists server-backup asset keys. 서버 백업 자산 키 목록을 반환한다. */
async function listServerBackupAssetKeys(
  storage: AssetStorage,
  assetCatalog: AssetCatalogService,
) {
  const resolved =
    storage.type === "s3"
      ? await assetCatalog.resolveKeys(storage, "assets/")
      : { keys: await storage.list("assets/") };
  return resolved.keys;
}

/** Enumerates cold storage keys for the portable backup. 포터블 백업용 콜드 스토리지 키를 열거한다. */
async function listServerBackupColdStorageKeys(
  storageRuntime: StorageRuntime,
): Promise<string[]> {
  const total = await storageRuntime.getStorage().coldStorage.count();
  const keys: string[] = [];
  const pageSize = 500;
  for (let offset = 0; offset < total; offset += pageSize) {
    keys.push(
      ...(await storageRuntime
        .getStorage()
        .coldStorage.keys({ offset, limit: pageSize })),
    );
  }
  return keys;
}

/** Loads cold storage items for the compatible backup. 호환 백업용 콜드 스토리지 항목을 불러온다. */
async function loadServerBackupColdStorageItems(storageRuntime: StorageRuntime) {
  const items = [];
  for (const key of await listServerBackupColdStorageKeys(storageRuntime)) {
    const loaded = await storageRuntime.getStorage().coldStorage.get(key);
    if (loaded === null || loaded === undefined) continue;
    items.push({ key, value: loaded });
  }
  return items;
}

/** Asserts the database revision did not change during backup. 백업 중 데이터베이스 리비전 변경 여부를 확인한다. */
async function assertServerBackupRevision(
  storageRuntime: StorageRuntime,
  expectedRevision: number,
) {
  const completedState = await storageRuntime.getStorage().getState();
  if (Number(completedState.revision) !== Number(expectedRevision)) {
    throw new Error(
      `Database changed during backup (revision ${expectedRevision} -> ${completedState.revision}); please retry`,
    );
  }
}

/** Loads a portable database snapshot with full branch graphs. 전체 분기 그래프를 포함한 포터블 데이터베이스 스냅샷을 불러온다. */
/**
 * Converts a domain message into a portable legacy message carrying `chatId`.
 * 도메인 메시지를 `chatId`를 가진 포터블 레거시 메시지로 변환한다.
 */
function toPortableBranchMessage(
  message: Message,
): Omit<Message, "id"> & { chatId: string } {
  const { id, ...rest } = message;
  return { ...rest, chatId: id };
}

/**
 * Converts a SQL branch graph into the portable legacy branch graph shape.
 * SQL 분기 그래프를 포터블 레거시 분기 그래프 형식으로 변환한다.
 */
function toPortableBranchGraph(
  graph: SqlChatBranchGraphData,
): PortableBranchGraph {
  return {
    ...graph,
    messages: graph.messages.map((message) => toPortableBranchMessage(message)),
  };
}

async function buildPortableServerDatabase(
  storageRuntime: StorageRuntime,
) {
  if (!storageRuntime.getStorage().isEnabled()) {
    throw new Error("SQL storage is not configured");
  }
  const loaded = await storageRuntime.getStorage().exportSnapshot();
  if (!loaded?.database) throw new Error("Database is not initialized");
  return await attachPortableDatabaseBranchGraphs(
    loaded.database,
    async (chatId: string) => {
      const graph = toPortableBranchGraph(
        await storageRuntime.getStorage().branch.graph(chatId),
      );
      if (graph.branches.length <= 1) return graph;
      return loadPortableBranchGraphForExport(
        chatId,
        () => Promise.resolve(graph),
        async (id: string, branchId: string) => {
          const messages = await storageRuntime
            .getStorage()
            .branch.messages(id, branchId, { mode: "full" });
          return messages.map((message) => toPortableBranchMessage(message));
        },
      );
    },
  );
}

/** Reads every preset in positional order. 모든 프리셋을 위치 순서대로 읽는다. */
async function readAllPresetRows(
  storageRuntime: StorageRuntime,
): Promise<PortablePresetRow[]> {
  const count = await storageRuntime.getStorage().preset.count();
  if (count === 0) return [];

  const list = await storageRuntime
    .getStorage()
    .preset.list({ offset: 0, limit: count }, "name", "image");
  const rows: PortablePresetRow[] = [];
  for (const row of list) {
    const fields = await storageRuntime
      .getStorage()
      .preset.read(row.id, ...ALL_PRESET_KEYS);
    const document: PortablePresetDocument = {};
    for (const [key, value] of Object.entries(fields)) {
      if (key === "id" || key === "position" || value === null) continue;
      document[key] = value;
    }
    rows.push({ id: row.id, position: row.position, preset: document });
  }
  return rows;
}

/** Reads every module in positional order. 모든 모듈을 위치 순서대로 읽는다. */
async function readAllModuleRows(
  storageRuntime: StorageRuntime,
): Promise<PortableModuleRow[]> {
  const count = await storageRuntime.getStorage().module.count();
  if (count === 0) return [];

  const list = await storageRuntime
    .getStorage()
    .module.list({ offset: 0, limit: count });
  const rows: PortableModuleRow[] = [];
  for (const row of list) {
    rows.push({
      id: row.id,
      position: row.position,
      data: await storageRuntime.getStorage().module.read(row.id),
    });
  }
  return rows;
}

/** Emits the setting dump and author-note settings. 설정 덤프와 작성자 노트 설정을 방출한다. */
async function emitSettings(ctx: PortableEmitContext) {
  const storageRuntime = ctx.storageRuntime;
  const keys = await storageRuntime.getStorage().setting.keys();
  const settingKeys = keys.filter(
    (key: string, keyIndex: number, source: string[]) =>
      !EXCLUDED_SETTINGS.has(key) && source.indexOf(key) === keyIndex,
  );
  for (const key of settingKeys) {
    const value = await storageRuntime.getStorage().setting.get(key);
    if (value === undefined) {
      throw new Error(`Backup could not load setting ${key}`);
    }
    await ctx.writer.emit({ type: "setting", key, value });
  }
  const allowScriptWrite = await storageRuntime
    .getStorage()
    .authorNote.scriptWrite.get();
  await ctx.writer.emit({ type: "author-note-settings", allowScriptWrite });
}

/** Emits author notes. 작성자 노트를 방출한다. */
async function emitAuthorNotes(ctx: PortableEmitContext) {
  const storageRuntime = ctx.storageRuntime;
  const pageSize = ctx.pageSize;
  for (let noteOffset = 0; ; noteOffset += pageSize) {
    const noteSummaries = await storageRuntime
      .getStorage()
      .authorNote.list({ offset: noteOffset, limit: pageSize });
    if (noteSummaries.length === 0) break;
    for (const summary of noteSummaries) {
      if (summary.id === NO_AUTHOR_NOTE) continue;
      const note = await storageRuntime
        .getStorage()
        .authorNote.read(summary.id);
      const contentHash = createHash("sha256")
        .update(note.content, "utf8")
        .digest("hex");
      await ctx.writer.emit({
        type: "author-note",
        data: {
          id: note.id,
          name: note.name,
          content: note.content,
          contentHash,
          updatedAt: note.updatedAt,
        },
      });
    }
    if (noteSummaries.length < pageSize) break;
  }
}

/** Emits module and preset rows. 모듈 및 프리셋 행을 방출한다. */
async function emitModulesAndPresets(ctx: PortableEmitContext) {
  const storageRuntime = ctx.storageRuntime;
  for (const [position, module] of (await readAllModuleRows(storageRuntime))
    .entries()) {
    await ctx.writer.emit({
      type: "module",
      position,
      id: module.id,
      data: module.data,
    });
  }
  for (const [position, preset] of (await readAllPresetRows(storageRuntime))
    .entries()) {
    await ctx.writer.emit({
      type: "preset",
      position,
      id: preset.id,
      data: preset.preset,
    });
  }
}

/** Emits plugin records and plugin custom storage. 플러그인 레코드와 커스텀 저장소를 방출한다. */
async function emitPluginData(ctx: PortableEmitContext) {
  const storageRuntime = ctx.storageRuntime;
  for await (const plugin of iterateServerBackupPlugins(
    storageRuntime.getStorage().plugin,
  )) {
    await ctx.writer.emit(plugin);
  }
  for (const key of await readAllPluginCustomStorageKeys(storageRuntime)) {
    const value = await storageRuntime
      .getStorage()
      .pluginCustomStorage.get(key);
    if (value === undefined) {
      throw new Error(`Backup could not load plugin storage ${key}`);
    }
    await ctx.writer.emit({ type: "plugin-storage", key, value });
  }
}

/** Branch page state collected for a chat. 채팅에서 수집한 분기 페이지 상태. */
interface BranchPageState {
  branches: SqlChatBranchSummary[];
  activeBranchId: string | undefined;
}

/** Strips identity fields from a branch message payload. 분기 메시지 페이로드에서 식별자 필드를 제거한다. */
function branchMessageData(message: object): unknown {
  const entries = Object.entries(message).filter(
    ([key]) => key !== "id" && key !== "chatId",
  );
  return Object.fromEntries(entries);
}

/** Emits messages for a branch page. 분기 페이지의 메시지를 방출한다. */
async function emitPageMessages(
  ctx: PortableEmitContext,
  chatId: string,
  page: SqlChatBranchGraphPage,
) {
  const links = new Map(page.links.map((link) => [link.messageId, link]));
  for (const message of page.messages) {
    const messageId = message.id;
    const link = messageId ? links.get(messageId) : null;
    if (!messageId || !link || !Number.isSafeInteger(link.position)) {
      throw new Error(
        `Backup branch metadata is incomplete for chat ${chatId}`,
      );
    }
    await ctx.writer.emit({
      type: "message",
      chatId,
      id: messageId,
      position: Number(link.position),
      parentMessageId: link.parentMessageId,
      originBranchId: link.originBranchId,
      data: branchMessageData(message),
    });
  }
}

/** Pages through a chat branch graph and emits messages. 채팅 분기 그래프를 페이지 단위로 순회하며 메시지를 방출한다. */
async function collectBranchPages(
  ctx: PortableEmitContext,
  chatId: string,
): Promise<BranchPageState> {
  const storageRuntime = ctx.storageRuntime;
  let offset = 0;
  let state: BranchPageState = {
    branches: [],
    activeBranchId: undefined,
  };
  let firstPage = true;
  let page = await storageRuntime
    .getStorage()
    .branch.graphPage(chatId, offset, ctx.pageSize);
  do {
    if (firstPage) {
      state = { branches: page.branches, activeBranchId: page.activeBranchId };
      firstPage = false;
    }
    await emitPageMessages(ctx, chatId, page);
    if (page.hasMore) {
      const nextOffset = page.offset + page.messages.length;
      if (nextOffset <= offset) {
        throw new Error(`Branch backup paging stalled for chat ${chatId}`);
      }
      offset = nextOffset;
      page = await storageRuntime
        .getStorage()
        .branch.graphPage(chatId, offset, ctx.pageSize);
    }
  } while (page.hasMore);
  return state;
}

/** Emits branches and active branch for a chat. 채팅의 분기와 활성 분기를 방출한다. */
async function emitChatBranches(ctx: PortableEmitContext, chatId: string) {
  const state = await collectBranchPages(ctx, chatId);
  for (const branch of state.branches) {
    await ctx.writer.emit({ type: "branch", chatId, data: branch });
  }
  if (state.activeBranchId) {
    await ctx.writer.emit({
      type: "active-branch",
      chatId,
      branchId: state.activeBranchId,
    });
  }
}

/** Emits a chat with its messages and branches. 메시지와 분기를 포함한 채팅을 방출한다. */
async function emitChat(
  ctx: PortableEmitContext,
  characterId: string,
  summary: { id: string },
  position: number,
) {
  const storageRuntime = ctx.storageRuntime;
  const chat = await storageRuntime
    .getStorage()
    .chat.read(summary.id, ...ALL_CHAT_KEYS_TUPLE);
  await ctx.writer.emit({
    type: "chat",
    characterId,
    position,
    id: summary.id,
    data: chat,
  });
  await emitChatBranches(ctx, summary.id);
}

/** Emits a character with its chats. 채팅을 포함한 캐릭터를 방출한다. */
async function emitCharacter(
  ctx: PortableEmitContext,
  shell: { chaId: string },
  position: number,
) {
  const storageRuntime = ctx.storageRuntime;
  const character = await storageRuntime
    .getStorage()
    .character.read(shell.chaId, ...CHARACTER_KEYS_TUPLE);
  await ctx.writer.emit({
    type: "character",
    position,
    id: shell.chaId,
    data: character,
  });
  const chatSummaries = await readAllChatRows(storageRuntime, shell.chaId);
  for (const [chatPosition, summary] of chatSummaries.entries()) {
    await emitChat(ctx, shell.chaId, summary, chatPosition);
  }
}

/** Streams the portable server database through the archive writer. 아카이브 기록기를 통해 포터블 서버 데이터베이스를 스트리밍한다. */
async function streamPortableServerDatabase(
  storageRuntime: StorageRuntime,
  writeEntry: PortableWriteEntry,
  options: PortableStreamOptions = {},
): Promise<PortableDatabaseStreamManifest> {
  if (!storageRuntime.getStorage().isEnabled()) {
    throw new Error("SQL storage is not configured");
  }
  const initialState = await storageRuntime.getStorage().getState();
  if (!initialState.initialized) {
    throw new Error("Database is not initialized");
  }
  const characterCount = await storageRuntime.getStorage().character.count();
  const characterShells =
    characterCount > 0
      ? await storageRuntime.getStorage().character.list({
          offset: 0,
          limit: characterCount,
        })
      : [];
  const summary = await storageRuntime.getStorage().getStorageSyncSummary();
  const expectedRecords = Math.max(0, Number(summary?.records.total) || 0);
  const pageSize = options.pageSize ?? LOCAL_BACKUP_EXPORT_DEFAULT_PAGE_SIZE;
  const writer = new PortableDatabaseExportWriter({
    revision: Number(initialState.revision),
    expectedRecords,
    fragmentRecords: options.fragmentRecords,
    encodeDatabase: encodeLocalBackupDatabase,
    writeEntry,
    onRecord: options.onRecord,
    onProgress(current: number, total: number) {
      options.onProgress?.({ stage: "database", current, total });
    },
  });
  const ctx: PortableEmitContext = { storageRuntime, writer, pageSize };
  await writer.emit({
    type: "meta",
    formatVersion: 1,
    revision: Number(initialState.revision),
  });
  await emitSettings(ctx);
  await emitAuthorNotes(ctx);
  await emitModulesAndPresets(ctx);
  await emitPluginData(ctx);
  for (const [characterPosition, shell] of characterShells.entries()) {
    await emitCharacter(ctx, shell, characterPosition);
  }
  const manifest = await writer.finalize();
  await assertServerBackupRevision(storageRuntime, initialState.revision);
  return manifest;
}

/** Builds the archive entry writer for a byte sink. 바이트 싱크용 아카이브 항목 기록기를 생성한다. */
function createArchiveWriteEntry(sink: ByteSink): PortableWriteEntry {
  return async (
    name: string,
    source: Uint8Array | AsyncIterable<Uint8Array>,
    size: number,
  ) =>
    await writeBackupContainerEntry(
      async (chunk: Uint8Array) => await Packet.write(sink, Buffer.from(chunk)),
      name,
      source,
      size,
    );
}

/** Builds the compatible-database part of the export adapter. 내보내기 어댑터의 호환 데이터베이스 부분을 생성한다. */
async function prepareCompatibleDatabase(
  storageRuntime: StorageRuntime,
) {
  const database = await buildPortableServerDatabase(storageRuntime);
  const loadedColdItems = await loadServerBackupColdStorageItems(
    storageRuntime,
  );
  const coldStorageValues = new Map(
    loadedColdItems.map((item) => [item.key, item.value]),
  );
  const databaseData = await encodeLegacyCompatibleBackupDatabase(
    database,
    coldStorageValues,
  );
  return {
    source: databaseData,
    size: databaseData.length,
    coldStorageKeys: loadedColdItems.map((item) => item.key),
    loadColdStorage(key: string) {
      return Promise.resolve({
        exists: coldStorageValues.has(key),
        value: coldStorageValues.get(key),
      });
    },
  };
}

/** Builds the archive export adapter. 아카이브 내보내기 어댑터를 생성한다. */
function createExportAdapter(
  deps: LocalBackupExportStreamDependencies,
  storage: AssetStorage,
  writeEntry: PortableWriteEntry,
): LocalBackupArchiveExportAdapter {
  return {
    onReady() {
      /* the archive stream starts on first write */
    },
    writeEntry,
    async prepareCompatibleDatabase() {
      return await prepareCompatibleDatabase(deps.storageRuntime);
    },
    async streamNativeDatabase(streamOptions) {
      return await streamPortableServerDatabase(
        deps.storageRuntime,
        writeEntry,
        streamOptions,
      );
    },
    listColdStorageKeys: () =>
      listServerBackupColdStorageKeys(deps.storageRuntime),
    async loadColdStorage(key: string) {
      const loaded = await deps.storageRuntime.getStorage().coldStorage.get(key);
      return loaded === null || loaded === undefined
        ? { exists: false }
        : { exists: true, value: loaded };
    },
    assertDatabaseRevision: (revision: number) =>
      assertServerBackupRevision(deps.storageRuntime, revision),
    async listAssetKeys() {
      return await listServerBackupAssetKeys(storage, deps.assetCatalog);
    },
    async listInlayKeys() {
      return await storage.list(INLAY_BACKUP_PREFIX);
    },
    async openStorageEntry(key: string) {
      return await openServerBackupStorageEntry(storage, key);
    },
    encodeDatabase: encodeLocalBackupDatabase,
  };
}

/** Stream input for a local-backup archive. 로컬 백업 아카이브 스트림 입력. */
interface ServerBackupStreamInput {
  mode?: LocalBackupMode;
  options?: LocalBackupArchiveStreamOptions;
  onProgress?: LocalBackupProgressReporter;
}

/** Streams a local-backup archive to the byte sink. 로컬 백업 아카이브를 바이트 싱크로 스트리밍한다. */
async function streamServerLocalBackup(
  deps: LocalBackupExportStreamDependencies,
  sink: ByteSink,
  input: ServerBackupStreamInput = {},
): Promise<void> {
  const storage = assetManagerStorage(deps.assetStorageManager);
  await streamLocalBackupArchive({
    mode: input.mode ?? "native",
    streamOptions: input.options ?? {},
    onProgress: input.onProgress ?? (() => {}),
    adapter: createExportAdapter(
      deps,
      storage,
      createArchiveWriteEntry(sink),
    ),
  });
}

/** Begins an export job and streams its archive as a Web Response. 내보내기 작업을 시작하고 아카이브를 Web Response로 스트리밍한다. */
function createExportResponse(
  deps: LocalBackupExportStreamDependencies,
  jobId: string,
): Response {
  const job = deps.exportJobs.beginStreaming(jobId);
  const metadata = createLocalBackupExportMetadata(job.mode);
  return streamResponse(
    async (sink) => {
      try {
        await streamServerLocalBackup(deps, sink, {
          mode: job.mode,
          options: job.streamOptions,
          onProgress: (progress) =>
            deps.exportJobs.updateProgress(jobId, progress),
        });
        deps.exportJobs.updateProgress(jobId, {
          stage: "finalizing",
          current: 1,
          total: 1,
        });
        deps.exportJobs.settle(jobId, "complete");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        try {
          deps.exportJobs.settle(jobId, "error", message);
        } catch {
          /* the job already failed */
        }
        throw error;
      }
    },
    {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="${metadata.filename}"`,
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no",
      },
    },
  );
}

export { createExportResponse };
export type { LocalBackupProgressReporter };