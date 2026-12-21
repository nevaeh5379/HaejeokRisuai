import * as fsSync from "node:fs";
import * as path from "node:path";
import { Writable } from "node:stream";
import { RESTORE_APPLY_BATCH_RECORDS } from "../../../../drivers/common/restoreRecords.ts";
import {
  LocalBackupDatabaseStreamStore,
} from "../../../../shared/backup/src/node/databaseStreamStore.ts";
import { LocalBackupExportJobStore } from "../../../../shared/backup/src/node/exportJobStore.ts";
import { LocalBackupExportService } from "../../../../shared/backup/src/node/exportService.ts";
import {
  LocalBackupImportJobStore,
} from "../../../../shared/backup/src/node/importJobStore.ts";
import {
  BackupImportStagingStore,
} from "../../../../shared/backup/src/node/importStagingStore.ts";
import {
  BackupImportUploadStore,
} from "../../../../shared/backup/src/node/importUploadStore.ts";
import { LocalBackupImportService } from "../../../../shared/backup/src/node/importService.ts";
import {
  decodeStorageSyncValue,
  encodeStorageSyncValue,
} from "../../../../shared/protocol/storageSyncValueCodec.ts";
import { z } from "zod";
import type {
  LocalBackupDatabaseStreamSession,
  LocalBackupExportJobCompletion,
  LocalBackupExportJobCreated,
  LocalBackupExportJobProgress,
  LocalBackupImportJobCompletion,
  LocalBackupImportJobCreated,
  LocalBackupImportJobProgress,
  LocalBackupImportUploadState,
} from "../../../../shared/backup/src/api.ts";
import type { RestoreRecord } from "../../../../shared/storage/src/sqlStorage.ts";
import { objectProperty } from "../../../../shared/protocol/objectProperty.ts";
import { parseJsonValue } from "../../../../shared/protocol/jsonValue.ts";
import type {
  ServerSqlStorage,
  SqlValidationState,
} from "../serverTypes.ts";
import type { StorageRuntime } from "../storage/storageRuntime.ts";
import type { AssetStorageManager } from "../storage/assetStorage.ts";
import type { AssetCatalogService } from "../storage/assetCatalogService.ts";
import type { StorageSyncFinalizeGate } from "../sync/storageSyncFinalize.ts";
import { StoragePayloadError } from "../storage/storageDriver.ts";
import {
  readStorageSyncSqlRecords,
  validateStorageSyncSqlRecord,
  type StorageSyncSqlRecord,
} from "../sync/storageSyncSqlRecords.ts";
import {
  createAssetCatalogBatch,
  readAssetCatalogBatchSize,
} from "../storage/assetCatalogBatch.ts";
import { openDirectRestoreAsset } from "../storage/localBackupAssetRestore.ts";
import type { RealtimeEventHub } from "../http/realtimeEvents.ts";
import type { LocalBackupErrorMapping } from "./localBackupErrorMapping.ts";
import { mapLocalBackupImportError } from "./localBackupErrorMapping.ts";
import {
  createExportResponse,
  type LocalBackupExportStreamDependencies,
} from "./localBackupExportStream.ts";
import { parseRestoreRecord } from "./localBackupRestoreRecords.ts";

export type { LocalBackupErrorMapping } from "./localBackupErrorMapping.ts";

/** Result returned when finalizing a local-backup database stream session. 로컬 백업 데이터베이스 스트림 세션 완료 결과. */
export interface LocalBackupDbStreamFinalizeResponse {
  status: "completed";
  revision: number;
  sourceRevision: number;
  recordCount: number;
}

const dbStreamFinalizeResponseSchema = z.object({
  status: z.literal("completed"),
  revision: z.number(),
  sourceRevision: z.number(),
  recordCount: z.number(),
});

/** Facade used by local-backup route modules. 로컬 백업 라우트 모듈이 사용하는 파사드. */
export interface LocalBackupService {
  hasActiveImports(): boolean;
  createImportJob(): LocalBackupImportJobCreated;
  importProgress(jobId: string): LocalBackupImportJobProgress;
  importWait(jobId: string): Promise<LocalBackupImportJobCompletion>;
  authorizeDirectUpload(jobId: string, uploadToken: string): boolean;
  importStream(
    jobId: string,
    chunks: AsyncIterable<Uint8Array>,
    options: { totalBytes: number; sourceClientId?: string },
  ): Promise<LocalBackupImportJobCompletion>;
  appendUploadChunk(
    jobId: string,
    offset: number,
    chunks: AsyncIterable<Uint8Array>,
    totalBytes: number,
  ): Promise<LocalBackupImportUploadState>;
  finalizeUpload(
    jobId: string,
    options: { sourceClientId?: string },
  ): Promise<LocalBackupImportJobCompletion>;
  cancelImportJob(jobId: string): Promise<void>;
  createExportJob(query: {
    mode?: string;
    pageSize?: string;
    fragmentRecords?: string;
  }): LocalBackupExportJobCreated;
  exportProgress(jobId: string): LocalBackupExportJobProgress;
  exportWaitAndRemove(jobId: string): Promise<LocalBackupExportJobCompletion>;
  createExportResponse(jobId: string): Response;
  createDbStreamSession(): Promise<LocalBackupDatabaseStreamSession>;
  appendDbStreamRecords(
    sessionId: string,
    body: unknown,
  ): Promise<LocalBackupDatabaseStreamSession>;
  finalizeDbStreamSession(
    sessionId: string,
    manifest: unknown,
    sourceClientId: unknown,
  ): Promise<LocalBackupDbStreamFinalizeResponse>;
  cleanupDbStreamSession(sessionId: string): Promise<void>;
  mapError(error: unknown): LocalBackupErrorMapping | null;
}

/** Dependencies needed by the local backup service. 로컬 백업 서비스 의존성. */
export interface LocalBackupServiceDependencies {
  savePath: string;
  storageRuntime: StorageRuntime;
  assetStorageManager: AssetStorageManager;
  assetCatalog: AssetCatalogService;
  finalizeGate: StorageSyncFinalizeGate;
  realtime: RealtimeEventHub;
}

/** SQL storage context shared by finalize helpers. finalize 헬퍼가 공유하는 SQL 저장소 컨텍스트. */
interface LocalBackupSqlContext {
  storageRuntime: StorageRuntime;
  finalizeGate: StorageSyncFinalizeGate;
}

/** Progress sink for an applied restore. 복원 적용용 진행률 싱크. */
type RestoreProgressSink = (progress: {
  phase: "applying" | "committing";
  current: number;
  total: number;
  detail?: string;
}) => void;

/** Pending throttled progress entry. 스로틀링된 진행률 대기 항목. */
interface PendingLocalBackupProgress {
  state: LocalBackupImportJobProgress;
  timer: ReturnType<typeof setTimeout>;
}

/** Decodes and validates a stored sync record. 저장된 동기화 레코드를 디코딩하고 검증한다. */
function decodedSqlRecord(value: unknown): StorageSyncSqlRecord {
  const parsed = parseJsonValue(value);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new StoragePayloadError("Decoded sync record is not an object");
  }
  const type = parsed.type;
  if (typeof type !== "string") {
    throw new StoragePayloadError("Decoded sync record has no type");
  }
  return { ...parsed, type };
}

/** Finalize gate interface returning a release handle. 해제 핸들을 반환하는 finalize 게이트 인터페이스. */
interface TypedFinalizeGate {
  acquire(key: string): Promise<() => void>;
}

/** Acquires the finalize gate. finalize 게이트를 획득한다. */
function acquireFinalizeGate(
  gate: TypedFinalizeGate,
  key: string,
): Promise<() => void> {
  return gate.acquire(key);
}

/** Extracts stream-store record input from the route body. 라우트 본문에서 스트림 저장소 레코드 입력을 추출한다. */
function dbStreamRecordsInput(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  return {
    fragmentIndex: objectProperty(value, "fragmentIndex"),
    records: objectProperty(value, "records"),
    fragmentComplete: objectProperty(value, "fragmentComplete"),
  };
}

/** Builds the database-stream store for a save path. 저장 경로의 데이터베이스 스트림 저장소를 생성한다. */
function createDatabaseStreamStore(savePath: string) {
  return new LocalBackupDatabaseStreamStore(
    path.join(savePath, "__local_backup_database_stream"),
    {
      createValidationState: (): SqlValidationState => ({
        sourceRevision: null,
        entityPhase: false,
      }),
      cloneValidationState: (state: SqlValidationState) => ({ ...state }),
      decodeRecord: (value: unknown) => decodedSqlRecord(decodeStorageSyncValue(value)),
      encodeRecord: encodeStorageSyncValue,
      validateRecord: validateStorageSyncSqlRecord,
      getSourceRevision: (state: SqlValidationState) => state.sourceRevision,
    },
  );
}

/** Builds the staged-record validator for a stream file. 스트림 파일용 스테이징 레코드 검증기를 생성한다. */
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
 * Applies a streamed local-backup database through the restore queue.
 * Replays the staged file through the standard restore path.
 * 스트리밍된 로컬 백업 데이터베이스를 복원 큐로 적용한다.
 * 스테이징된 파일을 일반 복원 경로로 재생한다.
 *
 * @param context - Storage and finalize-gate context. 저장소 및 finalize 게이트 컨텍스트.
 * @param prepared - Prepared stream from the database-stream store. 데이터베이스 스트림 저장소가 준비한 스트림.
 * @param gateKey - Finalize gate key for this session. 이 세션의 finalize 게이트 키.
 * @returns Result of the applied restore. 적용된 복원 결과.
 */
async function finalizePreparedLocalBackupSql(
  context: LocalBackupSqlContext,
  prepared: {
    sourceRevision: number;
    recordCount: number;
    sqlStaging?: ReturnType<typeof createLocalBackupSqlStaging>;
    rollback?: () => Promise<void>;
  },
  gateKey: string,
) {
  const release = await acquireFinalizeGate(context.finalizeGate, gateKey);
  try {
    if (!prepared.sqlStaging) {
      throw new Error("Local backup database stream has no staged records");
    }

    await context.storageRuntime.getStorage().restore.abort();
    await context.storageRuntime.getStorage().restore.begin({
      sourceRevision: prepared.sourceRevision,
      recordCount: prepared.recordCount,
    });

    let batch: RestoreRecord[] = [];
    await prepared.sqlStaging.validate(
      {},
      {
        onRecord: async (record) => {
          const parsed = parseRestoreRecord(record);
          if (!parsed) {
            throw new StoragePayloadError(
              "Local backup stream record has no restore type",
            );
          }
          batch.push(parsed);
          if (batch.length >= RESTORE_APPLY_BATCH_RECORDS) {
            await context.storageRuntime.getStorage().restore.append(batch);
            batch = [];
          }
        },
      },
    );
    if (batch.length > 0) {
      await context.storageRuntime.getStorage().restore.append(batch);
    }

    const result = await context.storageRuntime.getStorage().restore.apply();
    return { revision: result.revision, applied: result.applied };
  } catch (error) {
    await prepared.rollback?.().catch(() => {});
    throw error;
  } finally {
    release();
  }
}

/** Finalizes a database-stream session. 데이터베이스 스트림 세션을 마무리한다. */
async function finalizeLocalBackupDatabaseStreamSession(
  context: LocalBackupSqlContext,
  store: ReturnType<typeof createDatabaseStreamStore>,
  sessionId: string,
  manifest: unknown,
): Promise<LocalBackupDbStreamFinalizeResponse> {
  const finalized = store.getFinalizedResult(sessionId);
  if (finalized) {
    return dbStreamFinalizeResponseSchema.parse(finalized);
  }

  const preparedStream = store.prepareFinalize(sessionId, manifest);
  const prepared = {
    ...preparedStream,
    sqlStaging: createLocalBackupSqlStaging(
      preparedStream.filePath,
      preparedStream.recordCount,
      preparedStream.sourceRevision,
    ),
  };

  const result = await finalizePreparedLocalBackupSql(
    context,
    prepared,
    `local-backup:${sessionId}`,
  );
  const response: LocalBackupDbStreamFinalizeResponse = {
    status: "completed",
    revision: result.revision,
    sourceRevision: prepared.sourceRevision,
    recordCount: prepared.recordCount,
  };
  await store.markFinalized(sessionId, response);
  return response;
}

/** Completes a staged restore through the finalize gate. finalize 게이트를 통해 스테이징된 복원을 완료한다. */
async function completeRestore(
  session: {
    sqlStorage: ServerSqlStorage;
    catalog: ReturnType<typeof createAssetCatalogBatch>;
    finalizeGate: StorageSyncFinalizeGate;
  },
  prepared: { databaseRecordCount: number },
  onProgress: RestoreProgressSink,
) {
  await session.catalog.finish();
  const release = await acquireFinalizeGate(
    session.finalizeGate,
    "local-backup",
  );
  try {
    const result = await session.sqlStorage.restore.apply({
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
    release();
  }
}

/** Aborts a staged restore and finishes the catalog. 스테이징된 복원을 중단하고 카탈로그를 마무리한다. */
async function abortRestore(
  sqlStorage: ServerSqlStorage,
  catalog: ReturnType<typeof createAssetCatalogBatch>,
) {
  try {
    await catalog.finish();
  } finally {
    await sqlStorage.restore.abort();
  }
}

/** Restore asset write stream view. 복원 자산 기록 스트림 뷰. */
interface RestoreAssetWriterView {
  stream: Writable;
  done(): Promise<unknown>;
  abort?(): Promise<void>;
}

/** Restore asset storage handle view. 복원 자산 저장소 핸들 뷰. */
interface RestoreAssetStorageView {
  createWriteStream(
    key: string,
    options: { generateThumbnail: boolean },
  ): RestoreAssetWriterView;
}

/** Calls an asset writer method and wraps its result in a Promise. 자산 기록기 메서드를 호출하고 결과를 Promise로 반환한다. */
function callRestoreWriterMethod(
  fn: unknown,
  receiver: object,
): Promise<unknown> {
  if (typeof fn !== "function") {
    throw new Error("Asset write stream method is unavailable");
  }
  const result: unknown = Reflect.apply(fn, receiver, []);
  return Promise.resolve(result);
}

/** Adapts a runtime handle to `RestoreAssetWriterView`. 런타임 핸들을 `RestoreAssetWriterView`로 변환한다. */
function viewRestoreAssetWriter(value: unknown): RestoreAssetWriterView {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Asset write stream is unavailable");
  }
  const stream = objectProperty(value, "stream");
  if (!(stream instanceof Writable)) {
    throw new Error("Asset write stream is not writable");
  }
  const done = objectProperty(value, "done");
  const abort = objectProperty(value, "abort");
  return {
    stream,
    done: () => callRestoreWriterMethod(done, value),
    ...(typeof abort === "function"
      ? {
          abort: async () => {
            await callRestoreWriterMethod(abort, value);
          },
        }
      : {}),
  };
}

/** Adapts an asset storage handle for direct restore. 직접 복원용 자산 저장소 핸들을 변환한다. */
function viewRestoreAssetStorage(value: unknown): RestoreAssetStorageView {
  if (!value || typeof value !== "object") {
    throw new Error("Asset storage is unavailable");
  }
  return {
    createWriteStream: (key, options) => {
      const fn = objectProperty(value, "createWriteStream");
      if (typeof fn !== "function") {
        throw new Error("Asset storage lacks createWriteStream");
      }
      const stream: unknown = Reflect.apply(fn, value, [key, options]);
      return viewRestoreAssetWriter(stream);
    },
  };
}

/** Builds the restore-session adapter for the import service. 가져오기 서비스용 복원 세션 어댑터를 생성한다. */
function createRestoreAdapter(deps: {
  storageRuntime: StorageRuntime;
  assetStorageManager: AssetStorageManager;
  assetCatalog: AssetCatalogService;
  backupAssetCatalogBatchSize: number;
  finalizeGate: StorageSyncFinalizeGate;
}) {
  return {
    async beginRestore() {
      const sqlStorage = deps.storageRuntime.getStorage();
      await sqlStorage.restore.abort();
      await sqlStorage.restore.begin({
        sourceRevision: 0,
        recordCount: 0,
      });
      const catalog = createAssetCatalogBatch(
        deps.backupAssetCatalogBatchSize,
        (entries) =>
          deps.assetCatalog.upsertEntries(entries, { throwOnError: true }),
      );
      const session = { sqlStorage, catalog, finalizeGate: deps.finalizeGate };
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
            viewRestoreAssetStorage(deps.assetStorageManager.getStorage()),
            key,
            size,
            catalog.add,
          );
        },
        complete: (
          prepared: { sourceRevision: number; databaseRecordCount: number },
          _sourceClientId: unknown,
          onProgress: RestoreProgressSink,
        ) => completeRestore(session, prepared, onProgress),
        abort: () => abortRestore(sqlStorage, catalog),
      };
    },
  };
}

/**
 * Broadcasts throttled local-backup import progress.
 * 스로틀링된 로컬 백업 가져오기 진행률을 전파한다.
 *
 * @param realtime - Realtime event hub. 실시간 이벤트 허브.
 * @returns Progress callback. 진행률 콜백.
 */
function createProgressBroadcaster(realtime: RealtimeEventHub) {
  const progressPending = new Map<string, PendingLocalBackupProgress>();
  const progressLastSentAt = new Map<string, number>();
  const progressIntervalMs = 250;

  function broadcastLocalBackupProgress(
    jobId: string,
    state: LocalBackupImportJobProgress,
  ): void {
    const send = (latest: LocalBackupImportJobProgress): void => {
      progressLastSentAt.set(jobId, Date.now());
      realtime.broadcastTransient("local-backup-import-progress", {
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
    timer.unref();
    progressPending.set(jobId, pending);
  }
  return broadcastLocalBackupProgress;
}

/** Builds the import job, staging, and upload stores for a save path. 저장 경로의 가져오기 잡/스테이징/업로드 저장소를 생성한다. */
function createImportStores(savePath: string) {
  const importJobs = new LocalBackupImportJobStore();
  const importStagingRoot = path.join(savePath, "__local_backup_import");
  fsSync.rmSync(importStagingRoot, { recursive: true, force: true });
  const importStaging = new BackupImportStagingStore(importStagingRoot);
  const importUploadRoot = path.join(savePath, "__local_backup_import_upload");
  fsSync.rmSync(importUploadRoot, { recursive: true, force: true });
  const importUploads = new BackupImportUploadStore(importUploadRoot);
  return { importJobs, importStaging, importUploads };
}

/** Builds the route facade from the assembled stores. 조립된 저장소에서 라우트 파사드를 생성한다. */
function createLocalBackupFacade(parts: {
  localBackupImportService: LocalBackupImportService;
  exportService: LocalBackupExportService;
  exportDeps: LocalBackupExportStreamDependencies;
  databaseStreamStore: ReturnType<typeof createDatabaseStreamStore>;
  sqlContext: LocalBackupSqlContext;
}): LocalBackupService {
  const {
    localBackupImportService,
    exportService,
    exportDeps,
    databaseStreamStore,
    sqlContext,
  } = parts;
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
    createExportResponse: (jobId) => createExportResponse(exportDeps, jobId),
    createDbStreamSession: async () => databaseStreamStore.create(),
    appendDbStreamRecords: (sessionId, body) =>
      databaseStreamStore.appendRecords(
        sessionId,
        dbStreamRecordsInput(body),
      ),
    finalizeDbStreamSession: (sessionId, manifest) =>
      finalizeLocalBackupDatabaseStreamSession(
        sqlContext,
        databaseStreamStore,
        sessionId,
        manifest,
      ),
    cleanupDbStreamSession: (sessionId) =>
      databaseStreamStore.cleanup(sessionId),
    mapError: (error) => mapLocalBackupImportError(error),
  };
}

/**
 * Creates the local backup import/export service.
 * 로컬 백업 가져오기/내보내기 서비스를 생성한다.
 *
 * @param deps - Storage, catalog, and realtime dependencies. 저장소, 카탈로그, 실시간 의존성.
 * @returns Local backup facade. 로컬 백업 파사드.
 */
export function createLocalBackupService(
  deps: LocalBackupServiceDependencies,
): LocalBackupService {
  const { savePath, storageRuntime, assetStorageManager, assetCatalog } = deps;
  const databaseStreamStore = createDatabaseStreamStore(savePath);
  const stores = createImportStores(savePath);
  const exportJobs = new LocalBackupExportJobStore();
  const exportService = new LocalBackupExportService(exportJobs, {
    stream: () => {
      throw new Error("Use createExportResponse for local backup downloads");
    },
  });
  const exportDeps = {
    storageRuntime,
    assetStorageManager,
    assetCatalog,
    exportJobs,
  };
  const sqlContext: LocalBackupSqlContext = {
    storageRuntime,
    finalizeGate: deps.finalizeGate,
  };
  const broadcastProgress = createProgressBroadcaster(deps.realtime);
  const localBackupImportService = new LocalBackupImportService(
    stores.importJobs,
    stores.importStaging,
    createRestoreAdapter({
      storageRuntime,
      assetStorageManager,
      assetCatalog,
      backupAssetCatalogBatchSize: readAssetCatalogBatchSize(
        process.env.HAEJEOK_BACKUP_ASSET_CATALOG_BATCH_SIZE,
      ),
      finalizeGate: deps.finalizeGate,
    }),
    { uploads: stores.importUploads, onProgress: broadcastProgress },
  );
  return createLocalBackupFacade({
    localBackupImportService,
    exportService,
    exportDeps,
    databaseStreamStore,
    sqlContext,
  });
}