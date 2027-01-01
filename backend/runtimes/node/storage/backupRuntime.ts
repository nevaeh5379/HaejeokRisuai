import {
  MIN_BACKUP_SNAPSHOT_INTERVAL_MINUTES,
  instantiateVendorStorage,
  isVendorConfigComplete,
  readStoredDbConfig,
} from "./storageDriver.ts";
import type { ServerSqlStorage } from "../serverTypes.ts";
import type {
  BackupConfig,
  BackupProgress,
  BackupResult,
  BackupRuntime,
} from "../api/db/backup/routes.ts";
import { onBoundaryError } from "../boundaries/error.ts";
import { toServerError } from "../http/serverError.ts";
import type { StorageRuntime } from "./storageRuntime.ts";

/** Passive backup replica runtime. 패시브 백업 레플리카 런타임. */
export interface BackupRuntimeService {
  readonly runtime: BackupRuntime;
  getStorage(): ServerSqlStorage | null;
  setStorage(storage: ServerSqlStorage | null): void;
  getConfig(): BackupConfig;
  setConfig(config: BackupConfig): void;
  enqueueBackupWrite<T>(
    task: () => Promise<T>,
    label?: string,
  ): Promise<T | null>;
  scheduleMirrorSync(): void;
  mirrorFullBackupToBackup(
    onProgress?: (event: BackupProgress) => void,
  ): Promise<BackupResult>;
  restoreBackupToMainDatabase(
    onProgress?: (event: BackupProgress) => void,
  ): Promise<BackupResult>;
  activateBackupStorage(storage: ServerSqlStorage): Promise<void>;
  syncBackupSnapshotTimer(): void;
  deactivateBackupStorage(): Promise<void>;
  loadFromConfig(): Promise<void>;
  close(): Promise<void>;
}

/** Mutable state shared by backup operations. 백업 작업이 공유하는 가변 상태. */
interface BackupRuntimeState {
  storage: ServerSqlStorage | null;
  config: BackupConfig;
  runtime: BackupRuntime;
  snapshotTimer: ReturnType<typeof setInterval> | null;
  mirrorTimer: ReturnType<typeof setTimeout> | null;
  mirrorPending: boolean;
  mirrorChain: Promise<void>;
}

const MIRROR_DEBOUNCE_MS = 250;

/** Dependencies passed to backup helpers. 백업 도우미가 받는 의존성. */
interface BackupServiceContext {
  savePath: string;
  storageRuntime: StorageRuntime;
  state: BackupRuntimeState;
}

/** Builds the inactive default backup config. 비활성 기본 백업 설정을 생성한다. */
function emptyBackupConfig(): BackupConfig {
  return {
    vendor: null,
    enabled: false,
    poolMax: 10,
    params: {},
    mirroring: { enabled: false },
    snapshot: { enabled: false, intervalMinutes: 60 },
  };
}

function delayMs(ms: number): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

// 직렬 큐: 백업 DB로의 모든 쓰기는 순서를 보장하며 하나씩 수행.
// 실패는 재시도(백오프) 후 상태 기록만 남기고 큐는 계속 진행 (메인 저장에는 영향 없음).
// 반환되는 promise는 task별 결과를 전달: 성공 시 resolve, 최종 실패 시 reject.
function enqueueBackupWrite<T>(
  context: BackupServiceContext,
  task: () => Promise<T>,
  label = "write",
): Promise<T | null> {
  const { state } = context;
  const execute = async () => {
    if (!state.storage?.isEnabled()) return null;
    state.runtime.inFlight = true;
    const backoffs = [1000, 5000, 15000];
    let lastError = null;
    for (let attempt = 0; attempt <= backoffs.length; attempt++) {
      try {
        const result = await task();
        return result;
      } catch (error) {
        lastError = error;
        console.error(
          `[db-backup] ${label} failed (attempt ${attempt + 1}):`,
          toServerError(error).message,
        );
        if (attempt < backoffs.length) await delayMs(backoffs[attempt]);
      }
    }

    throw lastError;
  };
  return new Promise<T | null>((resolve, reject) => {
    state.mirrorChain = state.mirrorChain.then(async () => {
      try {
        const result = await execute();
        resolve(result);
      } catch (error) {
        if (label === "mirror") {
          state.runtime.lastMirrorError = toServerError(error).message;
        } else if (label === "snapshot") {
          state.runtime.lastSnapshotError = toServerError(error).message;
        } else {
          state.runtime.lastFullSyncError = toServerError(error).message;
        }

        reject(error);
      } finally {
        state.runtime.inFlight = false;
      }
      // 재투하 안 함: 큐의 다음 작업은 계속 진행
    });
  });
}

/**
 * Copies the whole primary database into the backup replica.
 *
 * A full snapshot mirrors writes across every domain.
 * 전체 스냅샷으로 모든 도메인의 쓰기를 복제한다.
 *
 * @param onProgress - Optional progress reporter. 선택적 진행률 보고 함수.
 * @returns Result summary, or a skip marker when primary is empty.
 *   결과 요약, 프라이머리가 비어 있으면 건너뜀 표시.
 */
async function mirrorFullBackupToBackup(
  context: BackupServiceContext,
  onProgress?: (event: BackupProgress) => void,
): Promise<BackupResult> {
  const { storage } = context.state;
  if (!storage) return { skipped: "backup_not_configured" };

  onProgress?.({
    stage: "reading",
    message: "Reading data from main database...",
    percentage: 10,
  });
  const loaded =
    await context.storageRuntime.getStorage().exportSnapshot();
  if (!loaded?.database) return { skipped: "primary_not_initialized" };

  onProgress?.({
    stage: "preparing",
    message: "Preparing backup data...",
    percentage: 30,
  });
  await storage.replace(loaded.database, (stage, percentage) => {
    onProgress?.({
      stage,
      message: stage,
      percentage: percentage === undefined ? undefined : 40 + percentage * 55,
    });
  });

  const result = {
    success: true,
    revision: loaded.revision,
    settingsCount: 0,
    charactersCount: 0,
    chatsCount: 0,
    messagesCount: 0,
  };
  onProgress?.({
    stage: "done",
    message: "Backup complete",
    percentage: 100,
    ...result,
  });
  return result;
}

async function runBackupSnapshot(
  context: BackupServiceContext,
): Promise<BackupResult> {
  return await mirrorFullBackupToBackup(context);
}

/**
 * Enqueues a single coalesced write-through mirror pass when mirroring is active.
 * 미러링이 활성화된 경우 병합된 쓰기 동기화 미러 작업을 1회 큐에 등록한다.
 */
function flushScheduledMirror(context: BackupServiceContext): void {
  const { state } = context;
  state.mirrorPending = false;
  if (!state.storage?.isEnabled() || !state.config.mirroring.enabled) return;

  void enqueueBackupWrite(
    context,
    () =>
      mirrorFullBackupToBackup(context).then((result) => {
        state.runtime.lastMirrorAt = new Date().toISOString();
        state.runtime.lastMirrorError = null;
        return result;
      }),
    "mirror",
  ).catch(() => {
    // Error details are already logged and recorded in state.runtime.lastMirrorError.
  });
}

/**
 * Schedules a debounced mirror sync after primary database mutations.
 * 기본 데이터베이스 변경 이후 디바운스된 미러 동기화를 예약한다.
 */
function scheduleMirrorSync(context: BackupServiceContext): void {
  const { state } = context;
  if (!state.storage?.isEnabled() || !state.config.mirroring.enabled) return;
  state.mirrorPending = true;
  if (state.mirrorTimer) return;

  state.mirrorTimer = setTimeout(() => {
    state.mirrorTimer = null;
    if (state.mirrorPending) flushScheduledMirror(context);
  }, MIRROR_DEBOUNCE_MS);
  state.mirrorTimer.unref();
}

/**
 * Restores the backup replica into the main database.
 * 백업 레플리카를 메인 데이터베이스로 복원한다.
 *
 * @param onProgress - Optional progress reporter. 선택적 진행률 보고 함수.
 * @returns Result summary for the backup route. 백업 라우트에 반환할 결과 요약.
 */
async function restoreBackupToMainDatabase(
  context: BackupServiceContext,
  onProgress?: (event: BackupProgress) => void,
): Promise<BackupResult> {
  const { state, storageRuntime } = context;
  if (!state.storage) throw new Error("Backup database is not configured");

  onProgress?.({
    stage: "reading",
    message: "Reading data from backup database...",
    percentage: 10,
  });
  const loaded = await state.storage.exportSnapshot();
  if (!loaded?.database) {
    throw new Error("Backup database has no valid data to restore");
  }

  onProgress?.({
    stage: "preparing",
    message: "Preparing data for main database restore...",
    percentage: 30,
  });
  await storageRuntime
    .getStorage()
    .replace(loaded.database, (stage, percentage) => {
      onProgress?.({
        stage,
        message: stage,
        percentage:
          percentage === undefined ? undefined : 40 + percentage * 55,
      });
    });

  const result = {
    success: true,
    revision: storageRuntime.getStorage().getRevision(),
    settingsCount: 0,
    charactersCount: 0,
    chatsCount: 0,
    messagesCount: 0,
  };
  onProgress?.({
    stage: "done",
    message: "Restore complete",
    percentage: 100,
    ...result,
  });
  return result;
}

async function activateBackupStorage(
  context: BackupServiceContext,
  storage: ServerSqlStorage,
): Promise<void> {
  await storage.init();
  context.state.storage = storage;
  context.state.runtime.initialized = true;
  context.state.runtime.lastFullSyncError = null;
}

// 부팅 시 설정 파일의 backup 섹션으로 백업 storage 생성 (실패해도 서버 기동은 유지)
async function loadBackupStorageFromConfig(
  context: BackupServiceContext,
): Promise<void> {
  const { state } = context;
  try {
    const stored = readStoredDbConfig(context.savePath);
    const backup = stored.backup;
    if (!backup || !backup.enabled) {
      return;
    }

    if (!isVendorConfigComplete(backup.vendor, backup.params)) {
      console.warn(
        "[db-backup] Stored backup configuration is incomplete; skipping backup storage.",
      );
      return;
    }
    state.config = backup;
    const storage = await instantiateVendorStorage(backup.vendor, backup.params, {
      poolMax: backup.poolMax,
    });
    activateBackupStorage(context, storage)
      .then(() => {
        console.log(
          `[db-backup] Backup storage ready (vendor: ${state.config.vendor}).`,
        );
        syncBackupSnapshotTimer(context);
      })
      .catch(
        onBoundaryError((error) => {
          console.error(
            "[db-backup] Failed to initialize backup storage at startup:",
            error.message,
          );
          state.storage = null;
          state.runtime.initialized = false;
          state.runtime.lastFullSyncError = `startup: ${error.message}`;
        }),
      );
  } catch (error) {
    console.error(
      "[db-backup] Failed to read backup configuration:",
      toServerError(error).message,
    );
  }
}

// 스냅샷 타이머를 현재 설정에 맞게 (재)설정
function syncBackupSnapshotTimer(context: BackupServiceContext): void {
  const { state } = context;
  if (state.snapshotTimer) {
    clearInterval(state.snapshotTimer);
    state.snapshotTimer = null;
  }
  if (state.mirrorTimer) {
    clearTimeout(state.mirrorTimer);
    state.mirrorTimer = null;
  }
  state.mirrorPending = false;
  if (!state.storage?.isEnabled() || !state.config.snapshot.enabled) return;

  const intervalMinutes = Math.max(
    MIN_BACKUP_SNAPSHOT_INTERVAL_MINUTES,
    state.config.snapshot.intervalMinutes || 60,
  );
  state.snapshotTimer = setInterval(
    () => {
      void enqueueBackupWrite(
        context,
        () =>
          runBackupSnapshot(context).then((result) => {
            state.runtime.lastSnapshotAt = new Date().toISOString();
            state.runtime.lastSnapshotError = null;
            return result;
          }),
        "snapshot",
      );
    },
    intervalMinutes * 60 * 1000,
  );
  state.snapshotTimer.unref();
}

// 백업 설정 해제: 타이머 정지, 풀 close, 설정 섹션 제거
async function deactivateBackupStorage(
  context: BackupServiceContext,
): Promise<void> {
  const { state } = context;
  if (state.snapshotTimer) {
    clearInterval(state.snapshotTimer);
    state.snapshotTimer = null;
  }
  if (state.mirrorTimer) {
    clearTimeout(state.mirrorTimer);
    state.mirrorTimer = null;
  }
  state.mirrorPending = false;
  const previous = state.storage;
  state.storage = null;
  state.config = emptyBackupConfig();
  state.runtime.initialized = false;
  if (previous && typeof previous.close === "function") {
    try {
      await previous.close();
    } catch {
      // Close failures are not surfaced; deactivation still succeeds.
    }
  }
}

async function closeBackupRuntime(
  context: BackupServiceContext,
): Promise<void> {
  const { state } = context;
  if (state.snapshotTimer) clearInterval(state.snapshotTimer);
  if (state.mirrorTimer) {
    clearTimeout(state.mirrorTimer);
    state.mirrorTimer = null;
  }
  state.mirrorPending = false;
  if (state.storage && typeof state.storage.close === "function") {
    await state.storage.close();
  }
}

/**
 * Creates the passive backup replica service.
 * 패시브 백업 레플리카 서비스를 생성한다.
 *
 * @param savePath - Server data directory. 서버 데이터 디렉터리.
 * @param storageRuntime - Primary storage runtime. 기본 저장소 런타임.
 * @returns Backup replica facade. 백업 레플리카 파사드.
 */
export function createBackupRuntime(
  savePath: string,
  storageRuntime: StorageRuntime,
): BackupRuntimeService {
  const context: BackupServiceContext = {
    savePath,
    storageRuntime,
    state: {
      storage: null,
      config: emptyBackupConfig(),
      runtime: {
        initialized: false,
        lastMirrorAt: null,
        lastMirrorError: null,
        lastSnapshotAt: null,
        lastSnapshotError: null,
        lastFullSyncAt: null,
        lastFullSyncError: null,
        inFlight: false,
      },
      snapshotTimer: null,
      mirrorTimer: null,
      mirrorPending: false,
      mirrorChain: Promise.resolve(),
    },
  };
  return {
    runtime: context.state.runtime,
    getStorage: () => context.state.storage,
    setStorage: (storage) => {
      context.state.storage = storage;
    },
    getConfig: () => context.state.config,
    setConfig: (config) => {
      context.state.config = config;
    },
    enqueueBackupWrite: (task, label) =>
      enqueueBackupWrite(context, task, label),
    scheduleMirrorSync: () => scheduleMirrorSync(context),
    mirrorFullBackupToBackup: (onProgress) =>
      mirrorFullBackupToBackup(context, onProgress),
    restoreBackupToMainDatabase: (onProgress) =>
      restoreBackupToMainDatabase(context, onProgress),
    activateBackupStorage: (storage) => activateBackupStorage(context, storage),
    syncBackupSnapshotTimer: () => syncBackupSnapshotTimer(context),
    deactivateBackupStorage: () => deactivateBackupStorage(context),
    loadFromConfig: () => loadBackupStorageFromConfig(context),
    close: () => closeBackupRuntime(context),
  };
}