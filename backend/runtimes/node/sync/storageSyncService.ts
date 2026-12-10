import * as path from "node:path";
import {
  STORAGE_SYNC_CHUNK_SIZE_BYTES,
  STORAGE_SYNC_SESSION_TTL_MS,
  StorageSyncSessionManager,
} from "./storageSync.ts";
import { StorageSyncStagingStore } from "./storageSyncStaging.ts";
import { StorageSyncSqlStagingStore } from "./storageSyncSqlStaging.ts";
import { StorageSyncSessionPersistence } from "./storageSyncPersistence.ts";
import {
  StorageSyncFinalizeGate,
  preflightStorageSyncFinalize,
} from "./storageSyncFinalize.ts";
import { StorageSyncRecoveryStore } from "./storageSyncRecovery.ts";
import type { LegacyObject } from "../serverTypes.ts";
import type { StorageRuntime } from "../storage/storageRuntime.ts";
import type { AssetStorageManager } from "../storage/assetStorage.ts";
import type { createBulkRestoreMutations } from "./bulkRestoreMutations.ts";

/** Storage-sync session and finalize service. 저장소 동기화 세션·finalize 서비스입니다. */
export interface StorageSyncService {
  readonly finalizeGate: StorageSyncFinalizeGate;
  readonly chunkSizeBytes: number;
  getSession(sessionId: string): Promise<LegacyObject | null | undefined>;
  createSession(input: {
    direction: unknown;
    expectedRevision: unknown;
    peerRevision: unknown;
    summary: LegacyObject;
  }): LegacyObject;
  getRawSession(sessionId: string): LegacyObject | undefined;
  cancelSession(sessionId: string): void;
  planAssets(session: LegacyObject, assets: unknown): Promise<LegacyObject>;
  getAssetPlan(session: LegacyObject): LegacyObject;
  writeAssetChunk(
    session: LegacyObject,
    assetId: string,
    offset: number,
    body: Uint8Array,
  ): Promise<LegacyObject>;
  planSql(session: LegacyObject, body: unknown): Promise<LegacyObject>;
  getSqlPlan(session: LegacyObject): LegacyObject;
  writeSqlChunk(
    session: LegacyObject,
    offset: number,
    body: Uint8Array,
  ): Promise<LegacyObject>;
  validateSql(session: LegacyObject): Promise<LegacyObject>;
  preflightFinalize(session: LegacyObject): Promise<LegacyObject>;
  finalizeSync(session: LegacyObject): Promise<LegacyObject>;
}

/**
 * Creates the storage-sync service and its on-disk staging stores.
 * 저장소 동기화 서비스와 디스크 스테이징 저장소를 만듭니다.
 *
 * @param savePath - Server data directory. 서버 데이터 디렉터리입니다.
 * @param storageRuntime - Primary storage runtime. 기본 저장소 런타임입니다.
 * @param assetStorageManager - Active asset storage manager. 활성 자산 저장소
 *   관리자입니다.
 * @param databaseMutations - Bulk restore mutation facade. 대량 복원 뮤테이션
 *   파사드입니다.
 * @returns Storage-sync facade. 저장소 동기화 파사드입니다.
 */
export function createStorageSyncService(
  savePath: string,
  storageRuntime: StorageRuntime,
  assetStorageManager: AssetStorageManager,
  databaseMutations: ReturnType<typeof createBulkRestoreMutations>,
): StorageSyncService {
  const root = path.join(savePath, "__storage_sync");
  const persistence = new StorageSyncSessionPersistence(root);
  const staging = new StorageSyncStagingStore(root);
  const sqlStaging = new StorageSyncSqlStagingStore(root);
  const recovery = new StorageSyncRecoveryStore(
    path.join(savePath, "__storage_sync_recovery"),
  );
  const finalizeGate = new StorageSyncFinalizeGate();
  const sessions = new StorageSyncSessionManager({
    initialSessions: persistence.loadActiveSessions(),
    onCreate: (session: LegacyObject) => persistence.saveBase(session),
    onExpire: (id: string) => persistence.cleanup(id),
  });

  async function getSession(sessionId: string) {
    const session = sessions.get(sessionId);
    if (!session || !session.needsHydration) return session;
    if (!session.hydrationPromise) {
      session.hydrationPromise = (async () => {
        await staging.hydrateSession(session);
        const assetStatus = session.status;
        await sqlStaging.hydrateSession(session);
        if (session.assets && assetStatus !== "assets-ready") {
          session.status = assetStatus;
        }
        session.needsHydration = false;
      })().finally(() => {
        delete session.hydrationPromise;
      });
    }
    await session.hydrationPromise;
    return session;
  }

  async function finalizeSync(session: LegacyObject) {
    const result = await databaseMutations.storageSyncFinalize({
      session: session as { id: string; status: string },
      sqlStaging,
      assetStaging: staging,
      assetStorage: assetStorageManager.getStorage(),
      recoveryStore: recovery,
      gate: finalizeGate,
    });
    session.status = "finalized";
    session.finalizedResult = result;
    session.expiresAt = Date.now() + STORAGE_SYNC_SESSION_TTL_MS;
    let cleanupWarning = null;
    try {
      persistence.saveBase(session);
      await Promise.all([
        staging.cleanupAssets(session.id),
        sqlStaging.cleanupSql(session.id),
      ]);
      delete session.assets;
      delete session.sql;
      delete session.activeUploads;
      delete session.sqlUploadInProgress;
    } catch (error) {
      cleanupWarning = error instanceof Error ? error.message : String(error);
      console.warn(
        "[storage-sync] Finalized staging cleanup failed:",
        cleanupWarning,
      );
    }
    const response = cleanupWarning ? { ...result, cleanupWarning } : result;
    session.finalizedResult = response;
    try {
      persistence.saveBase(session);
    } catch {}
    return response;
  }

  return {
    finalizeGate,
    chunkSizeBytes: STORAGE_SYNC_CHUNK_SIZE_BYTES,
    getSession,
    createSession: (input) => sessions.create(input),
    getRawSession: (sessionId) => sessions.get(sessionId),
    cancelSession: (sessionId) => {
      persistence.cleanup(sessionId);
      sessions.cancel(sessionId);
    },
    planAssets: (session, assets) =>
      staging.planAssets(session, assets, assetStorageManager.getStorage()),
    getAssetPlan: (session) => staging.getPlan(session),
    writeAssetChunk: (session, assetId, offset, body) =>
      staging.writeAssetChunk(session, assetId, offset, body),
    planSql: (session, body) => sqlStaging.plan(session, body),
    getSqlPlan: (session) => sqlStaging.getPlan(session),
    writeSqlChunk: (session, offset, body) =>
      sqlStaging.writeChunk(session, offset, body),
    validateSql: (session) => sqlStaging.validate(session),
    preflightFinalize: (session) =>
      preflightStorageSyncFinalize({
        session,
        sqlStaging,
        assetStaging: staging,
        sqlStorage: storageRuntime.getStorage(),
        assetStorage: assetStorageManager.getStorage(),
      }),
    finalizeSync,
  };
}
