import * as fsSync from "node:fs";
import * as path from "node:path";
import { RESTORE_APPLY_BATCH_RECORDS } from "../../../../drivers/common/restoreRecords.ts";
import {
  LocalBackupDatabaseStreamStore,
} from "../../../../shared/backup/src/node/databaseStreamStore.ts";
import { LocalBackupExportJobStore } from "../../../../shared/backup/src/node/export/jobStore.ts";
import { LocalBackupExportService } from "../../../../shared/backup/src/node/export/service.ts";
import {
  LocalBackupImportJobStore,
} from "../../../../shared/backup/src/node/import/jobStore.ts";
import { StagingStore } from "../../../../shared/backup/src/node/import/stagingStore.ts";
import {
  BackupImportUploadStore,
} from "../../../../shared/backup/src/node/import/uploadStore.ts";
import {
  BackupImportService,
  type ImportAdapter,
  type RestoreSession,
} from "../../../../shared/backup/src/node/import/service.ts";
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
} from "../../../../shared/backup/src/protocol/api.ts";
import type { RestoreRecord } from "../../../../shared/storage/src/sqlStorage.ts";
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

const dbStreamRecordsInputSchema = z.object({
  fragmentIndex: z.unknown().optional(),
  records: z.unknown().optional(),
  fragmentComplete: z.unknown().optional(),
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

/**
 * Decodes and validates a stored sync record.
 * 저장된 동기화 레코드 디코딩·검증.
 *
 * @param value - Raw encoded sync record payload. 인코딩된 원본 동기화 레코드 페이로드.
 * @returns Decoded sync record object with a string `type`. 문자열 `type`을 가진 디코딩 동기화 레코드 객체.
 * @throws {@link StoragePayloadError} When the decoded payload is not an object or lacks a string `type`. 비객체이거나 문자열 `type` 누락 시.
 */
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

/**
 * Acquires the finalize gate for the given key.
 * 지정 키로 finalize 게이트 획득.
 *
 * @param gate - Finalize gate instance. finalize 게이트 인스턴스.
 * @param key - Lock key identifying the restore scope. 복원 범위를 식별하는 잠금 키.
 * @returns Release callback that frees the gate lock. 게이트 잠금을 해제하는 콜백.
 */
function acquireFinalizeGate(
  gate: TypedFinalizeGate,
  key: string,
): Promise<() => void> {
  return gate.acquire(key);
}

/**
 * Extracts stream-store record input fields from the route body.
 * 라우트 본문에서 스트림 저장소 레코드 입력 필드 추출.
 *
 * @param value - Unvalidated HTTP request body. 미검증 HTTP 요청 본문.
 * @returns Parsed subset of stream record fields, or an empty object when invalid. 파싱된 스트림 레코드 필드, 형식 오류 시 빈 객체.
 */
function dbStreamRecordsInput(value: unknown) {
  const parsed = dbStreamRecordsInputSchema.safeParse(value);
  if (!parsed.success) return {};
  return {
    fragmentIndex: parsed.data.fragmentIndex,
    records: parsed.data.records,
    fragmentComplete: parsed.data.fragmentComplete,
  };
}

/**
 * Builds the database-stream store for a save path.
 * 저장 경로용 DB 스트림 저장소 생성.
 *
 * @param savePath - Server data root directory. 서버 데이터 루트 디렉터리.
 * @returns Configured database stream store instance. 구성된 DB 스트림 저장소 인스턴스.
 */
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

/**
 * Builds the staged-record validator for a stream file.
 * 스트림 파일용 스테이징 레코드 검증기 생성.
 *
 * @param filePath - Path to the staged SQL records file. 스테이징 SQL 레코드 파일 경로.
 * @param recordCount - Expected total record count. 예상 전체 레코드 수.
 * @param sourceRevision - Expected source database revision. 예상 원본 DB 리비전.
 * @returns Staging validator exposing `validate`. `validate` 메서드를 제공하는 스테이징 검증기.
 */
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
 * 스트리밍된 로컬 백업 DB를 복원 큐로 적용.
 * 스테이징 파일을 일반 복원 경로로 재생.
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

/**
 * Finalizes a database-stream session and persists its idempotent response.
 * DB 스트림 세션 마무리 및 멱등 응답 기록.
 *
 * @param context - SQL storage and finalize-gate context. SQL 저장소·finalize 게이트 컨텍스트.
 * @param store - Database stream store owning the session. 세션을 소유한 DB 스트림 저장소.
 * @param sessionId - Stream session identifier. 스트림 세션 ID.
 * @param manifest - Raw manifest payload supplied by the client. 클라이언트가 전달한 원본 매니페스트.
 * @returns Completed stream finalize response. 완료된 스트림 최종화 응답.
 */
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

interface RestoreAdapterDeps {
  storageRuntime: StorageRuntime;
  assetStorageManager: AssetStorageManager;
  assetCatalog: AssetCatalogService;
  backupAssetCatalogBatchSize: number;
  finalizeGate: StorageSyncFinalizeGate;
}

/**
 * Node runtime restore session backed by SQL restore staging and batched asset catalog writes.
 * SQL 스테이징 및 배치 에셋 카탈로그 쓰기 기반 Node 복원 세션.
 */
class ServerRestoreSession implements RestoreSession {
  private readonly sqlStorage: ServerSqlStorage;
  private readonly catalog: ReturnType<typeof createAssetCatalogBatch>;
  private readonly assetStorageManager: AssetStorageManager;
  private readonly finalizeGate: StorageSyncFinalizeGate;

  /**
   * Creates a server-side restore session backed by SQL staging and asset catalog batching.
   * SQL 스테이징·에셋 카탈로그 배치 기반 서버 복원 세션 생성.
   *
   * @param sqlStorage - Target server SQL storage instance. 대상 서버 SQL 저장소 인스턴스.
   * @param catalog - Asset catalog batch writer. 에셋 카탈로그 배치 라이터.
   * @param assetStorageManager - Asset binary storage manager. 에셋 바이너리 저장소 매니저.
   * @param finalizeGate - Concurrency gate protecting restore apply. 복원 적용 보호용 동시성 게이트.
   */
  constructor(
    sqlStorage: ServerSqlStorage,
    catalog: ReturnType<typeof createAssetCatalogBatch>,
    assetStorageManager: AssetStorageManager,
    finalizeGate: StorageSyncFinalizeGate,
  ) {
    this.sqlStorage = sqlStorage;
    this.catalog = catalog;
    this.assetStorageManager = assetStorageManager;
    this.finalizeGate = finalizeGate;
  }

  /**
   * Appends staged SQL restore records.
   * 스테이징 SQL 복원 레코드 추가.
   *
   * @param records - Batch of validated restore records. 검증된 복원 레코드 배치.
   */
  async stageDatabaseRecords(records: readonly RestoreRecord[]): Promise<void> {
    await this.sqlStorage.restore.append(records);
  }

  /**
   * Appends a single cold-storage restore record.
   * 단일 콜드 스토리지 복원 레코드 추가.
   *
   * @param key - Cold-storage item key. 콜드 스토리지 항목 키.
   * @param value - Serialized cold-storage JSON value. 직렬화된 콜드 스토리지 JSON 값.
   */
  async stageColdStorage(key: string, value: string): Promise<void> {
    await this.sqlStorage.restore.append([
      { type: "cold-storage", key, value },
    ]);
  }

  /**
   * Opens a direct asset write stream that records the stored entry in the catalog batch.
   * 저장 항목을 카탈로그 배치에 기록하는 직접 에셋 쓰기 스트림 오픈.
   *
   * @param key - Normalized asset storage key. 정규화된 에셋 저장소 키.
   * @param size - Expected asset size in bytes. 예상 에셋 크기(바이트).
   * @returns Direct restore asset writer. 직접 복원 에셋 라이터.
   */
  async openAsset(key: string, size: number) {
    return await openDirectRestoreAsset(
      this.assetStorageManager,
      key,
      size,
      this.catalog.add,
    );
  }

  /**
   * Flushes the asset catalog and applies staged SQL restore records under the finalize gate.
   * 카탈로그 플러시 후 finalize 게이트 아래에서 스테이징 SQL 레코드 적용.
   *
   * @param prepared - Validated source revision and record count summary. 검증된 원본 리비전·레코드 수 요약.
   * @param _sourceClientId - Unused originating client identifier. 미사용 요청 클라이언트 ID.
   * @param onProgress - Optional apply/commit progress sink. 선택적 적용·커밋 진행률 싱크.
   * @returns Applied revision and total record count. 적용된 리비전·전체 레코드 수.
   */
  async complete(
    prepared: { sourceRevision: number; databaseRecordCount: number },
    _sourceClientId: unknown,
    onProgress?: RestoreProgressSink,
  ) {
    await this.catalog.finish();
    const release = await acquireFinalizeGate(
      this.finalizeGate,
      "local-backup",
    );
    try {
      const result = await this.sqlStorage.restore.apply({
        onProgress: (progress) => {
          onProgress?.({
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

  /**
   * Flushes pending catalog updates and aborts the SQL restore transaction.
   * 대기 카탈로그 플러시 및 SQL 복원 트랜잭션 중단.
   */
  async abort(): Promise<void> {
    try {
      await this.catalog.finish();
    } finally {
      await this.sqlStorage.restore.abort();
    }
  }
}

/**
 * Factory adapter that opens {@link ServerRestoreSession} instances for backup imports.
 * 백업 가져오기용 {@link ServerRestoreSession} 생성 어댑터.
 *
 * @example
 * ```ts
 * // Open a server restore session, stage records, and commit / 세션 오픈·스테이징·커밋
 * const session = await adapter.beginRestore();
 * try {
 *   await session.stageDatabaseRecords(records);
 *   const result = await session.complete({ sourceRevision: 0, databaseRecordCount: records.length }, clientId);
 * } catch (error) {
 *   await session.abort();
 *   throw error;
 * }
 * ```
 */
class ServerRestoreAdapter implements ImportAdapter {
  private readonly deps: RestoreAdapterDeps;

  /**
   * Creates a server restore adapter with runtime storage and catalog dependencies.
   * 런타임 저장소·카탈로그 의존성으로 서버 복원 어댑터 생성.
   *
   * @param deps - Storage runtime, asset storage, catalog, batch size, and finalize gate. 저장소 런타임·에셋 저장소·카탈로그·배치 크기·finalize 게이트.
   */
  constructor(deps: RestoreAdapterDeps) {
    this.deps = deps;
  }

  /**
   * Resets any stale restore state and opens a fresh {@link ServerRestoreSession}.
   * 이전 복원 상태 초기화 후 새 {@link ServerRestoreSession} 오픈.
   *
   * @returns Fresh server restore session. 새 서버 복원 세션.
   */
  async beginRestore(): Promise<RestoreSession> {
    const sqlStorage = this.deps.storageRuntime.getStorage();
    await sqlStorage.restore.abort();
    await sqlStorage.restore.begin({
      sourceRevision: 0,
      recordCount: 0,
    });
    const catalog = createAssetCatalogBatch(
      this.deps.backupAssetCatalogBatchSize,
      (entries) =>
        this.deps.assetCatalog.upsertEntries(entries, { throwOnError: true }),
    );
    return new ServerRestoreSession(
      sqlStorage,
      catalog,
      this.deps.assetStorageManager,
      this.deps.finalizeGate,
    );
  }
}

/**
 * Broadcasts throttled local-backup import progress.
 * 스로틀된 로컬 백업 가져오기 진행률 전파.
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

/**
 * Builds the import job, staging, and upload stores for a save path.
 * 저장 경로용 작업·스테이징·업로드 저장소 생성.
 *
 * @param savePath - Server data root directory. 서버 데이터 루트 디렉터리.
 * @returns Initialized job, staging, and upload stores. 초기화된 작업·스테이징·업로드 저장소.
 */
function createImportStores(savePath: string) {
  const importJobs = new LocalBackupImportJobStore();
  const importStagingRoot = path.join(savePath, "__local_backup_import");
  fsSync.rmSync(importStagingRoot, { recursive: true, force: true });
  const importStaging = new StagingStore(importStagingRoot);
  const importUploadRoot = path.join(savePath, "__local_backup_import_upload");
  fsSync.rmSync(importUploadRoot, { recursive: true, force: true });
  const importUploads = new BackupImportUploadStore(importUploadRoot);
  return { importJobs, importStaging, importUploads };
}

/**
 * Builds the route facade from the assembled stores.
 * 조립된 저장소 기반 라우트 파사드 생성.
 *
 * @param parts - Assembled import, export, database-stream, and SQL context collaborators. 조립된 가져오기·내보내기·DB 스트림·SQL 컨텍스트 객체.
 * @returns Local backup route service facade. 로컬 백업 라우트 서비스 파사드.
 */
function createLocalBackupFacade(parts: {
  localBackupImportService: BackupImportService;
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
 * 로컬 백업 가져오기·내보내기 서비스 생성.
 *
 * @param deps - Storage, catalog, and realtime dependencies. 저장소, 카탈로그, 실시간 의존성.
 * @returns Local backup facade. 로컬 백업 파사드.
 *
 * @example
 * ```ts
 * // Create facade and run a direct import job / 파사드 생성 후 직접 가져오기 작업 실행
 * const localBackup = createLocalBackupService({
 *   savePath,
 *   storageRuntime,
 *   assetStorageManager,
 *   assetCatalog,
 *   finalizeGate,
 *   realtime,
 * });
 * const job = localBackup.createImportJob();
 * await localBackup.importStream(job.id, chunks, { totalBytes });
 * ```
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
  const importService = new BackupImportService(
    stores.importJobs,
    stores.importStaging,
    new ServerRestoreAdapter({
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
    localBackupImportService: importService,
    exportService,
    exportDeps,
    databaseStreamStore,
    sqlContext,
  });
}