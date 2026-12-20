import { createHash } from "node:crypto";
import * as fsSync from "node:fs";
import * as path from "node:path";
import { NO_AUTHOR_NOTE } from "../../../../shared/protocol/src/authorNotes.ts";
import { RESTORE_APPLY_BATCH_RECORDS } from "../../../../drivers/common/restoreRecords.ts";
import {
  LocalBackupDatabaseStreamError,
  LocalBackupDatabaseStreamStore,
} from "../../../../shared/backup/src/node/databaseStreamStore.ts";
import {
  LocalBackupExportJobError,
  LocalBackupExportJobStore,
} from "../../../../shared/backup/src/node/exportJobStore.ts";
import { streamLocalBackupArchive } from "../../../../shared/backup/src/node/exportArchive.ts";
import {
  LOCAL_BACKUP_EXPORT_DEFAULT_PAGE_SIZE,
  LocalBackupExportService,
} from "../../../../shared/backup/src/node/exportService.ts";
import {
  PortableDatabaseExportWriter,
  writeBackupContainerEntry,
} from "../../../../shared/backup/src/node/exportStream.ts";
import {
  LocalBackupImportJobError,
  LocalBackupImportJobStore,
} from "../../../../shared/backup/src/node/importJobStore.ts";
import {
  BackupImportStagingError,
  BackupImportStagingStore,
} from "../../../../shared/backup/src/node/importStagingStore.ts";
import {
  BackupImportUploadError,
  BackupImportUploadStore,
} from "../../../../shared/backup/src/node/importUploadStore.ts";
import { LocalBackupImportService } from "../../../../shared/backup/src/node/importService.ts";
import { BackupImportPlanError } from "../../../../shared/backup/src/node/importPlan.ts";
import {
  encodeLegacyBackupDatabase as encodeLocalBackupDatabase,
  encodeLegacyCompatibleBackupDatabase,
} from "../../../../shared/backup/src/node/legacyFormat.ts";
import {
  decodeStorageSyncValue,
  encodeStorageSyncValue,
} from "../../../../shared/protocol/storageSyncValueCodec.ts";
import { createLocalBackupExportMetadata } from "../../../../shared/backup/src/exportPlan.ts";
import {
  attachPortableDatabaseBranchGraphs,
  loadPortableBranchGraphForExport,
} from "../../../../shared/backup/src/portableBranches.ts";
import { INLAY_BACKUP_PREFIX } from "../../../../shared/backup/src/entryPolicy.ts";
import type { LocalBackupImportJobProgress } from "../../../../shared/backup/src/api.ts";
import type {
  RestoreRecord,
  SqlChatBranchSummary,
} from "../../../../shared/storage/src/sqlStorage.ts";
import type { PresetFields } from "../../../../shared/protocol/domain/preset.ts";
import type { JsonObject } from "../../../../shared/protocol/json.ts";
import { PRESET_SETTING_KEYS } from "../../../../shared/protocol/domain/presetSchema.ts";
import {
  CHARACTER_KEYS,
  type CharacterFields,
} from "../../../../shared/protocol/domain/character.ts";
import type { ChatFields } from "../../../../shared/protocol/domain/chat.ts";
import type { RisuModule } from "../../../../shared/protocol/domain/database.ts";
import type {
  AssetStorage,
  LegacyObject,
  ServerError,
  SqlValidationState,
} from "../serverTypes.ts";
import type { StorageRuntime } from "../storage/storageRuntime.ts";
import type { AssetStorageManager } from "../storage/assetStorage.ts";
import { keyToHex } from "../storage/assetStorage.ts";
import type { AssetCatalogService } from "../storage/assetCatalogService.ts";
import type { StorageSyncFinalizeGate } from "../sync/storageSyncFinalize.ts";
import { StorageSyncFinalizeError } from "../sync/storageSyncFinalize.ts";
import { StoragePayloadError } from "../storage/storageDriver.ts";
import {
  readStorageSyncSqlRecords,
  validateStorageSyncSqlRecord,
} from "../sync/storageSyncSqlRecords.ts";
import {
  createAssetCatalogBatch,
  readAssetCatalogBatchSize,
} from "../storage/assetCatalogBatch.ts";
import { openDirectRestoreAsset } from "../storage/localBackupAssetRestore.ts";
import { iterateServerBackupPlugins } from "../sync/portableServerPluginExport.ts";
import { Packet } from "../http/packet.ts";
import { toServerError } from "../http/serverError.ts";
import { streamResponse, type ByteSink } from "../http/streamResponse.ts";
import type { RealtimeEventHub } from "../http/realtimeEvents.ts";

const ALL_PRESET_KEYS: readonly ["name", "image", ...(keyof PresetFields)[]] = [
  "name",
  "image",
  ...PRESET_SETTING_KEYS,
] as const;

/** Any value a portable preset document field can hold. 포터블 프리셋 문서 필드가 가질 수 있는 모든 값입니다. */
type PresetDocumentValue = PresetFields[keyof PresetFields] | null | undefined;

/** One preset read back as its portable document: field values keyed by name. 프리셋 문서를 이름 키 값 형태로 담은 타입입니다. */
type PortablePresetDocument = Record<string, PresetDocumentValue>;
const CHARACTER_KEYS_TUPLE: [
  keyof CharacterFields,
  ...(keyof CharacterFields)[],
] = CHARACTER_KEYS as [keyof CharacterFields, ...(keyof CharacterFields)[]];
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

/** Error response produced by a failed local-backup operation. 실패한 로컬 백업 작업이 만든 에러 응답입니다. */
export interface LocalBackupErrorMapping {
  status: number;
  body: JsonObject;
}

/** Facade used by local-backup route modules. 로컬 백업 라우트 모듈이 사용하는 파사드입니다. */
export interface LocalBackupService {
  hasActiveImports(): boolean;
  createImportJob(): LegacyObject;
  importProgress(jobId: string): LegacyObject;
  importWait(jobId: string): Promise<LegacyObject>;
  authorizeDirectUpload(jobId: string, uploadToken: string): boolean;
  importStream(
    jobId: string,
    chunks: AsyncIterable<Uint8Array>,
    options: { totalBytes: number; sourceClientId?: string },
  ): Promise<LegacyObject>;
  appendUploadChunk(
    jobId: string,
    offset: number,
    chunks: AsyncIterable<Uint8Array>,
    totalBytes: number,
  ): Promise<LegacyObject>;
  finalizeUpload(
    jobId: string,
    options: { sourceClientId?: string },
  ): Promise<LegacyObject>;
  cancelImportJob(jobId: string): Promise<void>;
  createExportJob(query: {
    mode?: string;
    pageSize?: string;
    fragmentRecords?: string;
  }): LegacyObject;
  exportProgress(jobId: string): LegacyObject;
  exportWaitAndRemove(jobId: string): Promise<LegacyObject>;
  createExportResponse(jobId: string): Response;
  createDbStreamSession(): Promise<LegacyObject>;
  appendDbStreamRecords(
    sessionId: string,
    body: unknown,
  ): Promise<LegacyObject>;
  finalizeDbStreamSession(
    sessionId: string,
    manifest: unknown,
    sourceClientId: unknown,
  ): Promise<LegacyObject>;
  cleanupDbStreamSession(sessionId: string): Promise<void>;
  mapError(error: unknown): LocalBackupErrorMapping | null;
}

/** Dependencies needed by the local backup service. 로컬 백업 서비스에 필요한 의존성입니다. */
export interface LocalBackupServiceDependencies {
  savePath: string;
  storageRuntime: StorageRuntime;
  assetStorageManager: AssetStorageManager;
  assetCatalog: AssetCatalogService;
  finalizeGate: StorageSyncFinalizeGate;
  realtime: RealtimeEventHub;
}

/**
 * Creates the local backup import/export service.
 * 로컬 백업 가져오기/내보내기 서비스를 만듭니다.
 *
 * @param deps - Storage, catalog, and realtime dependencies.
 *   저장소·카탈로그·실시간 의존성입니다.
 * @returns Local backup facade. 로컬 백업 파사드입니다.
 */
export function createLocalBackupService(
  deps: LocalBackupServiceDependencies,
): LocalBackupService {
  const { savePath, storageRuntime, assetStorageManager, assetCatalog } = deps;
  const databaseStreamStore = new LocalBackupDatabaseStreamStore(
    path.join(savePath, "__local_backup_database_stream"),
    {
      createValidationState: () => ({
        sourceRevision: null as number | null,
        entityPhase: false,
      }),
      cloneValidationState: (state: SqlValidationState) => ({ ...state }),
      decodeRecord: (value: unknown) =>
        decodeStorageSyncValue(
          value,
        ) as import("../sync/storageSyncSqlRecords.ts").StorageSyncSqlRecord,
      encodeRecord: encodeStorageSyncValue,
      validateRecord: validateStorageSyncSqlRecord,
      getSourceRevision: (state: SqlValidationState) => state.sourceRevision,
    },
  );
  const importJobs = new LocalBackupImportJobStore();
  const importStagingRoot = path.join(savePath, "__local_backup_import");
  fsSync.rmSync(importStagingRoot, { recursive: true, force: true });
  const importStaging = new BackupImportStagingStore(importStagingRoot);
  const importUploadRoot = path.join(savePath, "__local_backup_import_upload");
  fsSync.rmSync(importUploadRoot, { recursive: true, force: true });
  const importUploads = new BackupImportUploadStore(importUploadRoot);
  const exportJobs = new LocalBackupExportJobStore();
  const exportService = new LocalBackupExportService(exportJobs, {
    stream: async () => {
      throw new Error("Use createExportResponse for local backup downloads");
    },
  });

  // ── Portable export helpers ─────────────────────────────────────────────
  async function readAllChatRows(characterId: string) {
    const count = await storageRuntime.getStorage().chat.count(characterId);
    if (count === 0) return [];
    return await storageRuntime.getStorage().chat.list(characterId, {
      offset: 0,
      limit: count,
    });
  }

  /**
   * Reads every plugin custom storage key.
   * 모든 플러그인 커스텀 저장소 키를 읽습니다.
   *
   * @returns Keys ordered lexically. 사전순으로 정렬된 키입니다.
   */
  async function readAllPluginCustomStorageKeys(): Promise<string[]> {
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

  async function openServerBackupStorageEntry(
    storage: AssetStorage,
    key: string,
  ) {
    const opened =
      typeof storage.openReadStream === "function"
        ? await storage.openReadStream(keyToHex(key))
        : await storage.read(keyToHex(key));
    return {
      exists: Boolean(opened.exists),
      source: opened.stream ?? opened.buffer ?? null,
      size: Number(opened.contentLength ?? opened.buffer?.length),
    };
  }

  async function listServerBackupAssetKeys(storage: AssetStorage) {
    const resolved =
      storage.type === "s3"
        ? await assetCatalog.resolveKeys(storage, "assets/")
        : { keys: await storage.list("assets/") };
    return resolved.keys;
  }

  /**
   * Enumerates cold storage keys for the portable backup.
   *
   * Keys are read in pages because `coldStorage.keys()` is bounded by design.
   * 휴대용 백업을 위해 콜드 스토리지 키를 열거합니다. `coldStorage.keys()`는 설계상
   * 범위가 제한되어 있으므로 페이지 단위로 읽습니다.
   *
   * @returns Every stored archive key. 저장된 모든 아카이브 키입니다.
   */
  async function listServerBackupColdStorageKeys(): Promise<string[]> {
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

  async function loadServerBackupColdStorageItems() {
    const items = [];
    for (const key of await listServerBackupColdStorageKeys()) {
      const loaded = await storageRuntime.getStorage().coldStorage.get(key);
      if (loaded === null || loaded === undefined) continue;
      items.push({ key, value: loaded });
    }
    return items;
  }

  async function assertServerBackupRevision(expectedRevision: number) {
    const completedState = await storageRuntime.getStorage().getState();
    if (Number(completedState?.revision) !== Number(expectedRevision)) {
      throw new Error(
        `Database changed during backup (revision ${expectedRevision} -> ${completedState?.revision}); please retry`,
      );
    }
  }

  /**
   * Loads a portable database snapshot with full branch graphs.
   *
   * The snapshot is the legacy aggregate export, so presets and modules are read
   * through their domain loaders: the aggregate does not carry them.
   * 전체 분기 그래프를 포함한 포터블 데이터베이스 스냅샷을 읽습니다. 스냅샷은 레거시
   * 집계 내보내기이므로 프리셋과 모듈을 도메인 로더로 읽어 채웁니다. 집계 결과에는
   * 두 도메인이 들어 있지 않습니다.
   *
   * @returns The database with presets, modules, and branch graphs populated.
   *   프리셋·모듈·분기 그래프가 채워진 데이터베이스입니다.
   */
  async function buildPortableServerDatabase() {
    if (!storageRuntime.getStorage().isEnabled()) {
      throw new Error("SQL storage is not configured");
    }
    const loaded = await storageRuntime.getStorage().exportSnapshot();
    if (!loaded?.database) throw new Error("Database is not initialized");
    const database = await attachPortableDatabaseBranchGraphs(
      loaded.database,
      async (chatId: string) => {
        const graph = await storageRuntime.getStorage().branch.graph(chatId);
        if (graph.branches.length <= 1) return graph;
        return loadPortableBranchGraphForExport(
          chatId,
          async () => graph,
          (id: string, branchId: string) =>
            storageRuntime
              .getStorage()
              .branch.messages(id, branchId, { mode: "full" }),
        );
      },
    );
    return database;
  }

  /** One preset read back as its portable document. 포터블 문서 형태로 읽은 프리셋 하나입니다. */
  type PortablePresetRow = {
    id: string;
    position: number;
    /** Unset fields are omitted; the writer serializes this document as-is. 설정되지 않은 필드는 생략되며, 기록기는 이 문서를 그대로 직렬화합니다. */
    preset: PortablePresetDocument;
  };

  /** One module read back as its legacy document. 레거시 문서 형태로 읽은 모듈 하나입니다. */
  type PortableModuleRow = { id: string; position: number; data: RisuModule };

  /**
   * Reads every preset, in positional order.
   *
   * The list call only returns identity and ordering, so each preset is read once
   * afterwards; the documents are large and must not be loaded without need.
   * 모든 프리셋을 순서대로 읽습니다. 목록 호출은 식별자와 순서만 반환하므로 이후 각
   * 프리셋을 한 번씩 읽습니다. 문서가 크기 때문에 필요 없이 적재하지 않습니다.
   *
   * @returns Preset rows with their documents. 문서를 포함한 프리셋 행입니다.
   */
  async function readAllPresetRows(): Promise<PortablePresetRow[]> {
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
      // The portable format omits an unset prompt template instead of storing
      // null, so the nullable domain value is dropped here.
      // 포터블 형식은 설정되지 않은 프롬프트 템플릿을 null이 아니라 생략으로
      // 표현하므로, null인 도메인 값을 여기서 제거합니다.
      const document: PortablePresetDocument = {};
      for (const [key, value] of Object.entries(fields)) {
        if (key === "id" || key === "position" || value === null) continue;
        document[key] = value;
      }
      rows.push({ id: row.id, position: row.position, preset: document });
    }
    return rows;
  }

  /**
   * Reads every module, in positional order.
   *
   * @returns Module rows with their documents. 문서를 포함한 모듈 행입니다.
   */
  async function readAllModuleRows(): Promise<PortableModuleRow[]> {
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

  type LocalBackupProgressUpdate = {
    stage: import("../../../../shared/backup/src/api.ts").LocalBackupProgress["stage"];
    current?: number;
    total?: number;
  };
  type LocalBackupProgressReporter = (
    progress: LocalBackupProgressUpdate,
  ) => void;

  async function streamPortableServerDatabase(
    writeEntry: (
      name: string,
      source: Uint8Array | AsyncIterable<Uint8Array>,
      size: number,
    ) => Promise<void>,
    options: {
      onRecord?: (record?: any) => void;
      onProgress?: LocalBackupProgressReporter;
      pageSize?: number;
      fragmentRecords?: number;
    } = {},
  ) {
    if (!storageRuntime.getStorage().isEnabled()) {
      throw new Error("SQL storage is not configured");
    }
    const initialState = await storageRuntime.getStorage().getState();
    if (!initialState?.initialized) {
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
    const expectedRecords = Math.max(0, Number(summary?.records?.total) || 0);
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

    await writer.emit({
      type: "meta",
      formatVersion: 1,
      revision: Number(initialState.revision),
    });

    const excludedSettings = new Set([
      "characters",
      "modules",
      "botPresets",
      "botPresetsId",
      "pluginCustomStorage",
    ]);
    const settingKeys = (
      await storageRuntime.getStorage().setting.keys()
    ).filter(
      (key: string, keyIndex: number, source: string[]) =>
        !excludedSettings.has(key) && source.indexOf(key) === keyIndex,
    );
    for (const key of settingKeys) {
      const value = await storageRuntime.getStorage().setting.get(key);
      if (value === undefined) {
        throw new Error(`Backup could not load setting ${key}`);
      }
      await writer.emit({ type: "setting", key, value });
    }

    const allowScriptWrite = await storageRuntime
      .getStorage()
      .authorNote.scriptWrite.get();
    await writer.emit({
      type: "author-note-settings",
      allowScriptWrite,
    });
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
        await writer.emit({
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

    for (const [position, module] of (await readAllModuleRows()).entries()) {
      await writer.emit({
        type: "module",
        position,
        id: module.id,
        data: module.data,
      });
    }

    for (const [position, preset] of (await readAllPresetRows()).entries()) {
      await writer.emit({
        type: "preset",
        position,
        id: preset.id,
        data: preset.preset,
      });
    }

    for await (const plugin of iterateServerBackupPlugins(
      storageRuntime.getStorage().plugin,
    )) {
      await writer.emit(plugin);
    }

    for (const key of await readAllPluginCustomStorageKeys()) {
      const value = await storageRuntime
        .getStorage()
        .pluginCustomStorage.get(key);
      if (value === undefined) {
        throw new Error(`Backup could not load plugin storage ${key}`);
      }
      await writer.emit({ type: "plugin-storage", key, value });
    }

    for (const [characterPosition, shell] of characterShells.entries()) {
      const character = await storageRuntime
        .getStorage()
        .character.read(shell.chaId, ...CHARACTER_KEYS_TUPLE);
      const chatSummaries = await readAllChatRows(shell.chaId);
      await writer.emit({
        type: "character",
        position: characterPosition,
        id: shell.chaId,
        data: character,
      });

      for (const [chatPosition, summary] of chatSummaries.entries()) {
        const chat = await storageRuntime
          .getStorage()
          .chat.read(summary.id, ...ALL_CHAT_KEYS_TUPLE);
        await writer.emit({
          type: "chat",
          characterId: shell.chaId,
          position: chatPosition,
          id: summary.id,
          data: chat,
        });

        let offset = 0;
        let pendingBranches: SqlChatBranchSummary[] | null = null;
        let pendingActiveBranchId: string | undefined;
        while (true) {
          const page = await storageRuntime
            .getStorage()
            .branch.graphPage(summary.id, offset, pageSize);
          if (pendingBranches === null) {
            pendingBranches = page.branches;
            pendingActiveBranchId = page.activeBranchId;
          }
          const links = new Map(
            page.links.map((link) => [link.messageId, link]),
          );
          for (const message of page.messages) {
            const messageId = message?.chatId;
            const link = messageId ? links.get(messageId) : null;
            if (!messageId || !link || !Number.isSafeInteger(link.position)) {
              throw new Error(
                `Backup branch metadata is incomplete for chat ${summary.id}`,
              );
            }

            const { chatId: _messageId, ...data } = message;
            await writer.emit({
              type: "message",
              chatId: summary.id,
              id: messageId,
              position: Number(link.position),
              parentMessageId: link.parentMessageId,
              originBranchId: link.originBranchId,
              data,
            });
          }
          if (!page.hasMore) break;
          const nextOffset = page.offset + page.messages.length;
          if (nextOffset <= offset) {
            throw new Error(
              `Branch backup paging stalled for chat ${summary.id}`,
            );
          }
          offset = nextOffset;
        }

        if (pendingBranches) {
          for (const branch of pendingBranches) {
            await writer.emit({
              type: "branch",
              chatId: summary.id,
              data: branch,
            });
          }
          if (pendingActiveBranchId) {
            await writer.emit({
              type: "active-branch",
              chatId: summary.id,
              branchId: pendingActiveBranchId,
            });
          }
        }
      }
    }

    const manifest = await writer.finalize();
    await assertServerBackupRevision(initialState.revision);
    return manifest;
  }

  async function streamServerLocalBackup(
    sink: ByteSink,
    mode: import("../../../../shared/backup/src/api.ts").LocalBackupMode = "native",
    options = {},
    onProgress: LocalBackupProgressReporter = () => {},
  ): Promise<void> {
    const storage = assetStorageManager.getStorage();
    const writeEntry = async (
      name: string,
      source: Uint8Array | AsyncIterable<Uint8Array>,
      size: number,
    ) =>
      await writeBackupContainerEntry(
        async (chunk: Uint8Array) =>
          await Packet.write(sink, Buffer.from(chunk)),
        name,
        source,
        size,
      );

    await streamLocalBackupArchive({
      mode,
      streamOptions: options,
      onProgress,
      adapter: {
        onReady() {},
        writeEntry,
        async prepareCompatibleDatabase() {
          const database = await buildPortableServerDatabase();
          const loadedColdItems = await loadServerBackupColdStorageItems();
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
            async loadColdStorage(key: string) {
              return {
                exists: coldStorageValues.has(key),
                value: coldStorageValues.get(key),
              };
            },
          };
        },
        async streamNativeDatabase(
          streamOptions: Parameters<typeof streamPortableServerDatabase>[1],
        ) {
          return await streamPortableServerDatabase(writeEntry, streamOptions);
        },
        listColdStorageKeys: listServerBackupColdStorageKeys,
        async loadColdStorage(key: string) {
          const loaded = await storageRuntime.getStorage().coldStorage.get(key);
          return loaded === null || loaded === undefined
            ? { exists: false }
            : { exists: true, value: loaded };
        },
        assertDatabaseRevision: assertServerBackupRevision,
        async listAssetKeys() {
          return await listServerBackupAssetKeys(storage);
        },
        async listInlayKeys() {
          return await storage.list(INLAY_BACKUP_PREFIX);
        },
        async openStorageEntry(key: string) {
          return await openServerBackupStorageEntry(storage, key);
        },
        encodeDatabase: encodeLocalBackupDatabase,
      },
    });
  }

  /**
   * Begins one export job and streams its archive as a Web Response.
   * 하나의 내보내기 작업을 시작하고 그 아카이브를 Web Response로 스트리밍합니다.
   *
   * @param jobId - Export job identifier. 내보내기 작업 식별자입니다.
   * @returns Streaming archive response. 스트리밍 아카이브 응답입니다.
   */
  function createExportResponse(jobId: string): Response {
    const job = exportJobs.beginStreaming(jobId);
    const metadata = createLocalBackupExportMetadata(job.mode);
    return streamResponse(
      async (sink) => {
        try {
          await streamServerLocalBackup(
            sink,
            job.mode,
            job.streamOptions,
            (progress) => exportJobs.updateProgress(jobId, progress),
          );
          exportJobs.updateProgress(jobId, {
            stage: "finalizing",
            current: 1,
            total: 1,
          });
          exportJobs.settle(jobId, "complete");
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          try {
            exportJobs.settle(jobId, "error", message);
          } catch {}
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

  // ── Database stream import ─────────────────────────────────────────────
  function createLocalBackupSqlStaging(
    filePath: string,
    recordCount: number,
    sourceRevision: number,
  ) {
    return {
      validate: async (
        _syncSession: unknown,
        options: {
          onRecord?: (record: unknown, index: number) => Promise<void>;
        } = {},
      ) =>
        await readStorageSyncSqlRecords(filePath, {
          expectedRecordCount: recordCount,
          expectedSourceRevision: sourceRevision,
          onRecord: options.onRecord,
        }),
    };
  }

  /**
   * Narrows a streamed backup record to the restore contract.
   *
   * The stream parser yields self-describing records; only the shape is re-checked
   * here because the parser already validated each record.
   * 스트리밍 파서가 자기 서술적 레코드를 산출합니다. 파서가 이미 각 레코드를 검증했으므로
   * 여기서는 형태만 다시 확인합니다.
   *
   * @param value - Record from the stream parser. 스트림 파서가 만든 레코드입니다.
   * @returns Whether the value looks like a restore record. 복원 레코드 형태인지 여부입니다.
   */
  function isRestoreRecord(value: unknown): value is RestoreRecord {
    if (!value || typeof value !== "object" || Array.isArray(value))
      return false;
    return "type" in value && typeof value.type === "string";
  }

  /**
   * Applies a streamed local-backup database through the restore queue.
   *
   * The staged file is replayed into the queue and applied with the ordinary
   * restore path, so this route and the chunked import share one implementation.
   * 스트리밍된 로컬 백업 데이터베이스를 복원 큐로 적용합니다. 스테이징된 파일을 큐로
   * 재생한 뒤 일반 복원 경로로 적용하므로, 이 라우트와 청크 가져오기가 하나의 구현을
   * 공유합니다.
   *
   * @param prepared - Prepared stream from the database-stream store.
   *   데이터베이스 스트림 저장소가 준비한 스트림입니다.
   * @param gateKey - Finalize gate key for this session. 이 세션의 완료 게이트 키입니다.
   * @returns Result of the applied restore. 적용된 복원의 결과입니다.
   */
  async function finalizePreparedLocalBackupSql(
    prepared: {
      sourceRevision: number;
      recordCount: number;
      sqlStaging?: ReturnType<typeof createLocalBackupSqlStaging>;
      rollback?: () => Promise<void>;
    },
    gateKey: string,
  ) {
    const release = await deps.finalizeGate.acquire(gateKey);
    try {
      if (!prepared.sqlStaging) {
        throw new Error("Local backup database stream has no staged records");
      }

      await storageRuntime.getStorage().restore.abort();
      await storageRuntime.getStorage().restore.begin({
        sourceRevision: prepared.sourceRevision,
        recordCount: prepared.recordCount,
      });

      let batch: RestoreRecord[] = [];
      await prepared.sqlStaging.validate(
        {},
        {
          onRecord: async (record) => {
            if (!isRestoreRecord(record)) {
              throw new StoragePayloadError(
                "Local backup stream record has no restore type",
              );
            }
            batch.push(record);
            if (batch.length >= RESTORE_APPLY_BATCH_RECORDS) {
              await storageRuntime.getStorage().restore.append(batch);
              batch = [];
            }
          },
        },
      );
      if (batch.length > 0)
        await storageRuntime.getStorage().restore.append(batch);

      const result = await storageRuntime.getStorage().restore.apply();
      return { revision: result.revision, applied: result.applied };
    } catch (error) {
      await prepared.rollback?.().catch(() => {});
      throw error;
    } finally {
      release?.();
    }
  }

  async function finalizeLocalBackupDatabaseStreamSession(
    sessionId: string,
    manifest: unknown,
    sourceClientId: unknown,
  ) {
    const finalized = databaseStreamStore.getFinalizedResult(sessionId);
    if (finalized) return finalized;

    const preparedStream = databaseStreamStore.prepareFinalize(
      sessionId,
      manifest,
    );
    const prepared = {
      ...preparedStream,
      sqlStaging: createLocalBackupSqlStaging(
        preparedStream.filePath,
        preparedStream.recordCount,
        preparedStream.sourceRevision,
      ),
    };

    const result = await finalizePreparedLocalBackupSql(
      prepared,
      `local-backup:${sessionId}`,
    );
    const response = {
      status: "completed",
      revision: result.revision,
      sourceRevision: prepared.sourceRevision,
      recordCount: prepared.recordCount,
    };
    await databaseStreamStore.markFinalized(sessionId, response);
    return response;
  }

  /**
   * Maps a local-backup import failure to a route error response.
   * 로컬 백업 가져오기 실패를 라우트 에러 응답으로 매핑합니다.
   *
   * @param error - Caught failure. 잡힌 실패입니다.
   * @returns Status and body, or null when the error is unknown.
   *   상태와 본문, 알 수 없는 에러이면 null입니다.
   */
  function sendLocalBackupImportError(
    error: unknown,
  ): LocalBackupErrorMapping | null {
    const serverError = toServerError(error);
    if (error instanceof LocalBackupExportJobError) {
      return {
        status: error.code === "job_not_found" ? 404 : 409,
        body: { error: serverError.message, code: error.code },
      };
    }

    if (error instanceof LocalBackupImportJobError) {
      return {
        status: error.code === "job_not_found" ? 404 : 409,
        body: { error: serverError.message, code: error.code },
      };
    }
    if (error instanceof BackupImportUploadError) {
      const status =
        error.code === "upload_offset_mismatch" ||
        error.code === "upload_incomplete" ||
        error.code === "upload_finalized"
          ? 409
          : 400;
      return {
        status,
        body: {
          error: serverError.message,
          code: error.code,
          ...(error.expectedOffset !== undefined
            ? { expectedOffset: error.expectedOffset }
            : {}),
        },
      };
    }
    if (
      error instanceof BackupImportStagingError ||
      error instanceof BackupImportPlanError
    ) {
      return {
        status: 400,
        body: { error: serverError.message, code: error.code },
      };
    }
    return sendLocalBackupDatabaseStreamError(error);
  }

  /**
   * Maps a database-stream or finalize failure to a route error response.
   * 데이터베이스 스트림 또는 finalize 실패를 라우트 에러 응답으로 매핑합니다.
   *
   * @param error - Caught failure. 잡힌 실패입니다.
   * @returns Status and body, or null when the error is unknown.
   *   상태와 본문, 알 수 없는 에러이면 null입니다.
   */
  function sendLocalBackupDatabaseStreamError(
    error: unknown,
  ): LocalBackupErrorMapping | null {
    const serverError = toServerError(error);
    if (error instanceof LocalBackupDatabaseStreamError) {
      const status =
        error.code === "session_not_found" || error.code === "session_expired"
          ? 404
          : error.code === "write_in_progress" ||
              error.code === "fragment_order_mismatch" ||
              error.code === "session_finalized"
            ? 409
            : 400;
      return {
        status,
        body: { error: serverError.message, code: error.code },
      };
    }
    if (error instanceof StorageSyncFinalizeError) {
      const status =
        error.code === "finalize_in_progress"
          ? 423
          : error.code === "target_changed"
            ? 409
            : 400;
      return {
        status,
        body: { error: serverError.message, code: error.code },
      };
    }
    const currentRevision = Number(
      serverError.revision ?? serverError.currentRevision ?? Number.NaN,
    );
    if (Number.isSafeInteger(currentRevision) && currentRevision >= 0) {
      return {
        status: 409,
        body: {
          error:
            serverError.message ||
            "Database changed before backup restore finalize",
          code: "target_changed",
          currentRevision,
        },
      };
    }
    return null;
  }

  interface PendingLocalBackupProgress {
    state: LocalBackupImportJobProgress;
    timer: ReturnType<typeof setTimeout>;
  }
  const progressPending = new Map<string, PendingLocalBackupProgress>();
  const progressLastSentAt = new Map<string, number>();
  const progressIntervalMs = 250;

  /**
   * Broadcasts throttled local-backup import progress.
   * 스로틀링된 로컬 백업 가져오기 진행률을 전파합니다.
   *
   * @param jobId - Import job identifier. 가져오기 작업 식별자입니다.
   * @param state - Latest job progress. 최신 작업 진행률입니다.
   */
  function broadcastLocalBackupProgress(
    jobId: string,
    state: LocalBackupImportJobProgress,
  ): void {
    const send = (latest: LocalBackupImportJobProgress): void => {
      progressLastSentAt.set(jobId, Date.now());
      deps.realtime.broadcastTransient("local-backup-import-progress", {
        jobId,
        ...latest,
      });
    };
    const terminal = state.status === "complete" || state.status === "error";
    const existing = progressPending.get(jobId);
    if (terminal) {
      if (existing?.timer) clearTimeout(existing.timer);
      progressPending.delete(jobId);
      send(state);
      progressLastSentAt.delete(jobId);
      return;
    }
    const elapsed = Date.now() - (progressLastSentAt.get(jobId) ?? 0);
    if (elapsed >= progressIntervalMs && !existing) {
      send(state);
      return;
    }
    if (existing) {
      existing.state = state;
      return;
    }
    const timer = setTimeout(
      () => {
        const pending = progressPending.get(jobId);
        progressPending.delete(jobId);
        if (pending) send(pending.state);
      },
      Math.max(0, progressIntervalMs - elapsed),
    );
    const pending: PendingLocalBackupProgress = { state, timer };
    timer.unref?.();
    progressPending.set(jobId, pending);
  }

  const backupAssetCatalogBatchSize = readAssetCatalogBatchSize(
    process.env.HAEJEOK_BACKUP_ASSET_CATALOG_BATCH_SIZE,
  );
  const localBackupImportService = new LocalBackupImportService(
    importJobs,
    importStaging,
    {
      async beginRestore(_id: string) {
        const sqlStorage = storageRuntime.getStorage();
        await sqlStorage.restore.abort();
        await sqlStorage.restore.begin({
          sourceRevision: 0,
          recordCount: 0,
        });
        const catalog = createAssetCatalogBatch(
          backupAssetCatalogBatchSize,
          (entries) =>
            assetCatalog.upsertEntries(entries, { throwOnError: true }),
        );
        return {
          async stageDatabaseRecords(records: readonly RestoreRecord[]) {
            await sqlStorage.restore.append(records);
          },
          async stageColdStorage(key: string, value: string) {
            await sqlStorage.restore.append([
              { type: "cold-storage", key, value },
            ]);
          },
          async openAsset(key: string, size: number) {
            return await openDirectRestoreAsset(
              assetStorageManager.getStorage(),
              key,
              size,
              catalog.add,
            );
          },
          async complete(
            prepared: { sourceRevision: number; databaseRecordCount: number },
            _sourceClientId: unknown,
            onProgress: (progress: {
              phase: "applying" | "committing";
              current: number;
              total: number;
              detail?: string;
            }) => void,
          ) {
            await catalog.finish();
            const release = await deps.finalizeGate.acquire("local-backup");
            try {
              const result = await sqlStorage.restore.apply({
                onProgress: (progress) => {
                  onProgress({
                    phase: progress.phase,
                    current: progress.applied,
                    total: progress.total,
                    detail:
                      progress.phase === "committing"
                        ? "Committing restored database"
                        : "Applying restore records",
                  });
                },
              });
              return {
                revision: result.revision,
                recordCount: prepared.databaseRecordCount,
              };
            } finally {
              release?.();
            }
          },
          async abort() {
            try {
              await catalog.finish();
            } finally {
              await sqlStorage.restore.abort();
            }
          },
        };
      },
    },
    importUploads,
    { onProgress: broadcastLocalBackupProgress },
  );

  return {
    hasActiveImports: () => localBackupImportService.hasActiveImports(),
    createImportJob: () => localBackupImportService.createJob(),
    importProgress: (jobId) => localBackupImportService.progress(jobId),
    importWait: (jobId) => localBackupImportService.wait(jobId),
    authorizeDirectUpload: (jobId, token) =>
      localBackupImportService.authorizeDirectUpload(jobId, token),
    importStream: (jobId, chunks, options) =>
      localBackupImportService.importStream(jobId, chunks, options),
    appendUploadChunk: (jobId, offset, chunks, totalBytes) =>
      localBackupImportService.appendUploadChunk(
        jobId,
        offset,
        chunks,
        totalBytes,
      ),
    finalizeUpload: (jobId, options) =>
      localBackupImportService.finalizeUpload(jobId, options),
    cancelImportJob: (jobId) => localBackupImportService.cancel(jobId),
    createExportJob: (query) => exportService.createJob(query),
    exportProgress: (jobId) => exportService.progress(jobId),
    exportWaitAndRemove: (jobId) => exportService.waitAndRemove(jobId),
    createExportResponse,
    createDbStreamSession: async () => databaseStreamStore.create(),
    appendDbStreamRecords: (sessionId, body) =>
      databaseStreamStore.appendRecords(
        sessionId,
        body as {
          fragmentIndex?: unknown;
          records?: unknown;
          fragmentComplete?: unknown;
        },
      ),
    finalizeDbStreamSession: finalizeLocalBackupDatabaseStreamSession,
    cleanupDbStreamSession: (sessionId) =>
      databaseStreamStore.cleanup(sessionId),
    mapError: (error) => sendLocalBackupImportError(error),
  };
}
