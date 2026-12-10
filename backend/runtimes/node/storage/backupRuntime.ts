import type { SqlCommit } from "../../../../shared/protocol/src/sqlCommit.ts";
import {
  MIN_BACKUP_SNAPSHOT_INTERVAL_MINUTES,
  instantiateVendorStorage,
  isVendorConfigComplete,
  readStoredDbConfig,
} from "./storageDriver.ts";
import type { ServerError, ServerSqlStorage } from "../serverTypes.ts";
import type {
  BackupConfig,
  BackupProgress,
  BackupResult,
  BackupRuntime,
} from "../api/db/backup/routes.ts";
import { toServerError } from "../http/serverError.ts";
import type { StorageRuntime } from "./storageRuntime.ts";

/** Passive backup replica runtime. 패시브 백업 레플리카 런타임입니다. */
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
  awaitBackgroundMirror(task: () => Promise<unknown>): Promise<void>;
  mirrorCommitToBackup(commit: SqlCommit): Promise<void>;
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

/**
 * Creates the passive backup replica service.
 * 패시브 백업 레플리카 서비스를 만듭니다.
 *
 * @param savePath - Server data directory. 서버 데이터 디렉터리입니다.
 * @param storageRuntime - Primary storage runtime. 기본 저장소 런타임입니다.
 * @returns Backup replica facade. 백업 레플리카 파사드입니다.
 */
export function createBackupRuntime(
  savePath: string,
  storageRuntime: StorageRuntime,
): BackupRuntimeService {
  let backupStorage: ServerSqlStorage | null = null;
  let backupConfig: BackupConfig = {
    vendor: null,
    enabled: false,
    poolMax: 10,
    params: {},
    mirroring: { enabled: false },
    snapshot: { enabled: false, intervalMinutes: 60 },
  };
  const backupRuntime: BackupRuntime = {
    initialized: false,
    lastMirrorAt: null,
    lastMirrorError: null,
    lastSnapshotAt: null,
    lastSnapshotError: null,
    lastFullSyncAt: null,
    lastFullSyncError: null,
    inFlight: false,
  };
  let backupSnapshotTimer: ReturnType<typeof setInterval> | null = null;
  let backupMirrorChain = Promise.resolve();

  function delayMs(ms: number) {
    return new Promise<void>((resolve) => setTimeout(resolve, ms));
  }

  // 직렬 큐: 백업 DB로의 모든 쓰기는 순서를 보장하며 하나씩 수행.
  // 실패는 재시도(백오프) 후 상태 기록만 남기고 큐는 계속 진행 (메인 저장에는 영향 없음).
  // 반환되는 promise는 task별 결과를 전달: 성공 시 resolve, 최종 실패 시 reject.
  function enqueueBackupWrite<T>(
    task: () => Promise<T>,
    label = "write",
  ): Promise<T | null> {
    const execute = async () => {
      if (!backupStorage?.isEnabled()) return null;
      backupRuntime.inFlight = true;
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
      backupMirrorChain = backupMirrorChain.then(async () => {
        try {
          const result = await execute();
          resolve(result);
        } catch (error) {
          if (label === "mirror") {
            backupRuntime.lastMirrorError = toServerError(error).message;
          } else if (label === "snapshot") {
            backupRuntime.lastSnapshotError = toServerError(error).message;
          } else {
            backupRuntime.lastFullSyncError = toServerError(error).message;
          }

          reject(error);
        } finally {
          backupRuntime.inFlight = false;
        }
        // 재투하 안 함: 큐의 다음 작업은 계속 진행
      });
    });
  }

  async function awaitBackgroundMirror(task: () => Promise<unknown>) {
    try {
      await enqueueBackupWrite(task, "mirror");
    } catch {
      // The primary write already succeeded. Waiting is for bounded memory and
      // ordering; backup failure remains observable through backupRuntime.
    }
  }

  /**
   * Replays one commit on the passive backup replica.
   *
   * The primary write already succeeded, so the replica gets the same commit with
   * only `baseRevision` replaced by the replica's current revision.
   * 커밋 하나를 패시브 백업 레플리카에 재생합니다. 프라이머리 쓰기는 이미 성공했으므로,
   * `baseRevision`만 레플리카의 현재 리비전으로 바꿔 같은 커밋을 적용합니다.
   *
   * @param commit - Commit accepted by the primary storage. 프라이머리 저장소가 받아들인 커밋입니다.
   */
  async function mirrorCommitToBackup(commit: SqlCommit): Promise<void> {
    if (!backupStorage) return;
    const state = await backupStorage.getState();
    await backupStorage.commit({
      ...commit,
      baseRevision: state.revision ?? 0,
    });
  }

  /**
   * Copies the whole primary database into the backup replica.
   *
   * A full snapshot is the only complete mirror: domain-level writes do not carry
   * a replayable commit, so they reach the replica through this path.
   * 프라이머리 데이터베이스 전체를 백업 레플리카로 복사합니다. 도메인 단위 쓰기는
   * 재생 가능한 커밋을 갖지 않으므로, 이 경로가 유일하게 완전한 미러입니다.
   *
   * @param onProgress - Optional progress reporter. 선택적 진행률 보고 함수입니다.
   * @returns Result summary, or a skip marker when the primary is empty.
   *   결과 요약이거나, 프라이머리가 비어 있을 때의 건너뜀 표시입니다.
   */
  async function mirrorFullBackupToBackup(
    onProgress?: (
      event: import("../api/db/backup/routes.ts").BackupProgress,
    ) => void,
  ): Promise<import("../api/db/backup/routes.ts").BackupResult> {
    if (!backupStorage) return { skipped: "backup_not_configured" };

    onProgress?.({
      stage: "reading",
      message: "Reading data from main database...",
      percentage: 10,
    });
    const loaded = await storageRuntime.getStorage().exportSnapshot();
    if (!loaded?.database) return { skipped: "primary_not_initialized" };

    onProgress?.({
      stage: "preparing",
      message: "Preparing backup data...",
      percentage: 30,
    });
    await backupStorage.replace(loaded.database, (stage, percentage) => {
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

  async function runBackupSnapshot() {
    return await mirrorFullBackupToBackup();
  }

  /**
   * Restores the backup replica into the main database.
   *
   * @param onProgress - Optional progress reporter. 선택적 진행률 보고 함수입니다.
   * @returns Result summary for the backup route. 백업 라우트에 반환할 결과 요약입니다.
   */
  async function restoreBackupToMainDatabase(
    onProgress?: (
      event: import("../api/db/backup/routes.ts").BackupProgress,
    ) => void,
  ): Promise<import("../api/db/backup/routes.ts").BackupResult> {
    if (!backupStorage) throw new Error("Backup database is not configured");

    onProgress?.({
      stage: "reading",
      message: "Reading data from backup database...",
      percentage: 10,
    });
    const loaded = await backupStorage.exportSnapshot();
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

  async function activateBackupStorage(storage: ServerSqlStorage) {
    await storage.init();
    backupStorage = storage;
    backupRuntime.initialized = true;
    backupRuntime.lastFullSyncError = null;
  }

  // 부팅 시 설정 파일의 backup 섹션으로 백업 storage 생성 (실패해도 서버 기동은 유지)
  async function loadBackupStorageFromConfig() {
    try {
      const stored = readStoredDbConfig(savePath);
      if (!stored.backup || !stored.backup.vendor || !stored.backup.enabled) {
        return;
      }

      if (!isVendorConfigComplete(stored.backup.vendor, stored.backup.params)) {
        console.warn(
          "[db-backup] Stored backup configuration is incomplete; skipping backup storage.",
        );
        return;
      }
      backupConfig = stored.backup;
      const storage = await instantiateVendorStorage(
        stored.backup.vendor,
        stored.backup.params,
        {
          poolMax: stored.backup.poolMax,
        },
      );
      activateBackupStorage(storage)
        .then(() => {
          console.log(
            `[db-backup] Backup storage ready (vendor: ${backupConfig.vendor}).`,
          );
          syncBackupSnapshotTimer();
        })
        .catch((error: ServerError) => {
          console.error(
            "[db-backup] Failed to initialize backup storage at startup:",
            toServerError(error).message,
          );
          backupStorage = null;
          backupRuntime.initialized = false;
          backupRuntime.lastFullSyncError = `startup: ${toServerError(error).message}`;
        });
    } catch (error) {
      console.error(
        "[db-backup] Failed to read backup configuration:",
        toServerError(error).message,
      );
    }
  }

  // 스냅샷 타이머를 현재 설정에 맞게 (재)설정
  function syncBackupSnapshotTimer() {
    if (backupSnapshotTimer) {
      clearInterval(backupSnapshotTimer);
      backupSnapshotTimer = null;
    }
    if (!backupStorage?.isEnabled() || !backupConfig.snapshot?.enabled) return;

    const intervalMinutes = Math.max(
      MIN_BACKUP_SNAPSHOT_INTERVAL_MINUTES,
      backupConfig.snapshot.intervalMinutes || 60,
    );
    backupSnapshotTimer = setInterval(
      () => {
        enqueueBackupWrite(
          () =>
            runBackupSnapshot().then((result) => {
              backupRuntime.lastSnapshotAt = new Date().toISOString();
              backupRuntime.lastSnapshotError = null;
              return result;
            }),
          "snapshot",
        );
      },
      intervalMinutes * 60 * 1000,
    );
    backupSnapshotTimer.unref?.();
  }

  // 백업 설정 해제: 타이머 정지, 풀 close, 설정 섹션 제거
  async function deactivateBackupStorage() {
    if (backupSnapshotTimer) {
      clearInterval(backupSnapshotTimer);
      backupSnapshotTimer = null;
    }
    const previous = backupStorage;
    backupStorage = null;
    backupConfig = {
      vendor: null,
      enabled: false,
      poolMax: 10,
      params: {},
      mirroring: { enabled: false },
      snapshot: { enabled: false, intervalMinutes: 60 },
    };
    backupRuntime.initialized = false;
    if (previous && typeof previous.close === "function") {
      try {
        await previous.close();
      } catch (e) {}
    }
  }

  return {
    runtime: backupRuntime,
    getStorage: () => backupStorage,
    setStorage: (storage) => {
      backupStorage = storage;
    },
    getConfig: () => backupConfig,
    setConfig: (config) => {
      backupConfig = config;
    },
    enqueueBackupWrite,
    awaitBackgroundMirror,
    mirrorCommitToBackup,
    mirrorFullBackupToBackup,
    restoreBackupToMainDatabase,
    activateBackupStorage,
    syncBackupSnapshotTimer,
    deactivateBackupStorage,
    loadFromConfig: loadBackupStorageFromConfig,
    close: async () => {
      if (backupSnapshotTimer) clearInterval(backupSnapshotTimer);
      if (backupStorage && typeof backupStorage.close === "function") {
        await backupStorage.close();
      }
    },
  };
}
