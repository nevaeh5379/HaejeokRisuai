import * as path from "node:path";
import { parseJsonObject } from "../../../../shared/protocol/jsonValue.ts";
import {
  STORAGE_SYNC_CHUNK_SIZE_BYTES,
  STORAGE_SYNC_SESSION_TTL_MS,
  StorageSyncSessionManager,
  type StorageSyncSession,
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

interface StorageServiceContext {
  persistence: StorageSyncSessionPersistence;
  staging: StorageSyncStagingStore;
  sqlStaging: StorageSyncSqlStagingStore;
  recovery: StorageSyncRecoveryStore;
  finalizeGate: StorageSyncFinalizeGate;
  sessions: StorageSyncSessionManager;
  assetStorageManager: AssetStorageManager;
  storageRuntime: StorageRuntime;
  databaseMutations: ReturnType<typeof createBulkRestoreMutations>;
}

function toLegacyObject(value: unknown): LegacyObject {
  const parsed = parseJsonObject(value);
  if (!parsed) {
    throw new Error("Storage sync operation did not return an object");
  }
  return parsed;
}

function assetStorageObject(manager: AssetStorageManager): object {
  const storage: unknown = manager.getStorage();
  if (!storage || typeof storage !== "object") {
    throw new Error("Asset storage is unavailable");
  }
  return storage;
}

async function getSession(
  context: StorageServiceContext,
  sessionId: string,
) {
  const session = context.sessions.get(sessionId);
  if (!session || !session.needsHydration) return session;
  if (!session.hydrationPromise) {
    session.hydrationPromise = hydrateSession(context, session).finally(() => {
      delete session.hydrationPromise;
    });
  }
  await session.hydrationPromise;
  return session;
}

async function hydrateSession(
  context: StorageServiceContext,
  session: StorageSyncSession,
) {
  await context.staging.hydrateSession(session);
  const assetStatus = session.status;
  await context.sqlStaging.hydrateSession(session);
  if (session.assets && assetStatus !== "assets-ready") {
    session.status = assetStatus;
  }
  session.needsHydration = false;
}

async function finalizeSync(
  context: StorageServiceContext,
  session: LegacyObject,
) {
  const result = await context.databaseMutations.storageSyncFinalize({
    session: { id: String(session.id), status: String(session.status) },
    sqlStaging: context.sqlStaging,
    assetStaging: context.staging,
    assetStorage: assetStorageObject(context.assetStorageManager),
    recoveryStore: context.recovery,
    gate: context.finalizeGate,
  });
  const persistedSession = context.sessions.get(String(session.id));
  if (persistedSession) {
    persistedSession.status = "finalized";
    persistedSession.finalizedResult = toLegacyObject(result);
    persistedSession.expiresAt = Date.now() + STORAGE_SYNC_SESSION_TTL_MS;
  }
  let cleanupWarning: string | null = null;
  try {
    if (persistedSession) context.persistence.saveBase(persistedSession);
    await Promise.all([
      context.staging.cleanupAssets(String(session.id)),
      context.sqlStaging.cleanupSql(String(session.id)),
    ]);
    if (persistedSession) {
      delete persistedSession.assets;
      delete persistedSession.sql;
      delete persistedSession.activeUploads;
      delete persistedSession.sqlUploadInProgress;
    }
  } catch (error) {
    cleanupWarning = error instanceof Error ? error.message : String(error);
    console.warn(
      "[storage-sync] Finalized staging cleanup failed:",
      cleanupWarning,
    );
  }
  const response = cleanupWarning
    ? { ...toLegacyObject(result), cleanupWarning }
    : toLegacyObject(result);
  if (persistedSession) {
    persistedSession.finalizedResult = response;
    try {
      context.persistence.saveBase(persistedSession);
    } catch {
      // The committed sync remains authoritative when its metadata write fails.
    }
  }
  return response;
}

function createSessionHandlers(context: StorageServiceContext): {
  createSession: StorageSyncService["createSession"];
  getRawSession: StorageSyncService["getRawSession"];
  cancelSession: StorageSyncService["cancelSession"];
  planAssets: StorageSyncService["planAssets"];
  getAssetPlan: StorageSyncService["getAssetPlan"];
  writeAssetChunk: StorageSyncService["writeAssetChunk"];
  planSql: StorageSyncService["planSql"];
  getSqlPlan: StorageSyncService["getSqlPlan"];
  writeSqlChunk: StorageSyncService["writeSqlChunk"];
  validateSql: StorageSyncService["validateSql"];
  preflightFinalize: StorageSyncService["preflightFinalize"];
} {
  return {
    createSession: (input) => context.sessions.create(input),
    getRawSession: (sessionId) => context.sessions.get(sessionId) ?? undefined,
    cancelSession: (sessionId) => {
      context.persistence.cleanup(sessionId);
      context.sessions.cancel(sessionId);
    },
    planAssets: (session, assets) =>
      context.staging
        .planAssets(session, assets, context.assetStorageManager.getStorage())
        .then(toLegacyObject),
    getAssetPlan: (session) => toLegacyObject(context.staging.getPlan(session)),
    writeAssetChunk: (session, assetId, offset, body) =>
      context.staging
        .writeAssetChunk(session, assetId, offset, body)
        .then(toLegacyObject),
    planSql: (session, body) =>
      context.sqlStaging.plan(session, body).then(toLegacyObject),
    getSqlPlan: (session) => toLegacyObject(context.sqlStaging.getPlan(session)),
    writeSqlChunk: (session, offset, body) =>
      context.sqlStaging
        .writeChunk(session, offset, body)
        .then(toLegacyObject),
    validateSql: (session) =>
      context.sqlStaging.validate(session).then(toLegacyObject),
    preflightFinalize: (session) =>
      preflightStorageSyncFinalize({
        session,
        sqlStaging: context.sqlStaging,
        assetStaging: context.staging,
        sqlStorage: context.storageRuntime.getStorage(),
        assetStorage: assetStorageObject(context.assetStorageManager),
      }).then(toLegacyObject),
  };
}

/**
 * Creates the storage-sync service and its on-disk staging stores.
 * 저장소 동기화 서비스와 디스크 스테이징 저장소를 만듭니다.
 */
export function createStorageSyncService(
  savePath: string,
  storageRuntime: StorageRuntime,
  assetStorageManager: AssetStorageManager,
  databaseMutations: ReturnType<typeof createBulkRestoreMutations>,
): StorageSyncService {
  const root = path.join(savePath, "__storage_sync");
  const persistence = new StorageSyncSessionPersistence(root);
  const context: StorageServiceContext = {
    persistence,
    staging: new StorageSyncStagingStore(root),
    sqlStaging: new StorageSyncSqlStagingStore(root),
    recovery: new StorageSyncRecoveryStore(
      path.join(savePath, "__storage_sync_recovery"),
    ),
    finalizeGate: new StorageSyncFinalizeGate(),
    sessions: new StorageSyncSessionManager({
      initialSessions: persistence.loadActiveSessions(),
      onCreate: (session) => context.persistence.saveBase(session),
      onExpire: (id) => context.persistence.cleanup(id),
    }),
    assetStorageManager,
    storageRuntime,
    databaseMutations,
  };
  return {
    finalizeGate: context.finalizeGate,
    chunkSizeBytes: STORAGE_SYNC_CHUNK_SIZE_BYTES,
    getSession: (sessionId) => getSession(context, sessionId),
    ...createSessionHandlers(context),
    finalizeSync: (session) => finalizeSync(context, session),
  };
}
