import {
  LocalRestoreSession,
  restoreInlayBackupEntry,
  type RestoreOptions,
  type RestoreOutcome,
} from "./archiveRestore";
export { restoreInlayBackupEntry };
import { BlobUploadTransport, NodeRestorer } from "./nodeRestore";
import { relaunch } from "@tauri-apps/plugin-process";
import {
  alertClear,
  alertError,
  alertNormal,
  alertStore,
} from "../../../gui/alert";
import { isCapacitor, isTauri } from "src/ts/core/platform";
import { forageStorage } from "../../../core/globalApi.svelte";
import type { LocalBackupSource } from "@risuai/backup-core/container/importSource";
import {
  createBackupErrorCallback,
} from "../../../boundaries/backup";
import { describeBoundaryError } from "../../../boundaries/error";
import {
  reportLocalBackupRestoreProgress,
  usesRemoteBackupApi,
} from "./shared";
import { runExclusiveLocalBackupOperation } from "./operationGate";
import type { PreparedLocalBackup } from "../importer";
import {
  AndroidImporter,
  androidBackupPlugin,
} from "../importer/android";
import { TauriImporter } from "../importer/tauri";
export {
  createAndroidAssetCommit,
  createAndroidImportSource,
} from "../importer/android";
export { ensureTauriBackupAssetsDirectory } from "../importer/tauri";

const DEFAULT_PROGRESS = { start: 2, end: 90 } as const;

/**
 * Restores a backup source assuming the exclusive restore lock is already held.
 * 배타 복원 잠금을 이미 보유한 상태에서 백업 소스 복원.
 *
 * @param file - Backup archive source to restore. 복원할 백업 아카이브 소스.
 * @param parserProgress - Optional reading progress percentage range. 선택적 읽기 진행률 구간.
 * @param options - Optional pre-apply restore hook. 선택적 DB 적용 전 복원 훅.
 */
async function restoreSourceUnlocked(
  file: LocalBackupSource,
  parserProgress?: { start: number; end: number },
  options: RestoreOptions = {},
): Promise<void> {
  const progress = parserProgress ?? DEFAULT_PROGRESS;
  const session = new LocalRestoreSession(file, progress, options);
  const outcome: RestoreOutcome | null = await session.run();
  if (outcome === null) return;

  await finishRestore(outcome.storage, outcome.invalidInlayCount);
}

/**
 * Reports completion, closes storage when needed, and reloads or relaunches the app.
 * 완료 상태 보고 후 필요 시 스토리지 종료 및 앱 재시작·새로고침.
 *
 * @param storage - SQL storage instance to close on non-Tauri runtimes. 비 Tauri 환경에서 닫을 SQL 스토리지.
 * @param invalidInlayCount - Number of invalid inlay entries skipped during restore. 복원 중 건너뛴 손상 인레이 수.
 */
async function finishRestore(
  storage: RestoreOutcome["storage"],
  invalidInlayCount: number,
): Promise<void> {
  reportLocalBackupRestoreProgress("finalizing", { percent: 100 });

  const completionMessage =
    invalidInlayCount > 0
      ? `Success, but skipped ${invalidInlayCount} invalid inlay item(s). Refreshing your app.`
      : "Success, Refreshing your app.";

  if (isTauri) {
    alertStore.set({
      type: "wait",
      msg: completionMessage,
    });
    await relaunch();
  } else {
    await storage.close();
    alertStore.set({
      type: "wait",
      msg: completionMessage,
    });
    const cleanUrl = new URL(location.href);
    cleanUrl.search = "";
    location.replace(cleanUrl);
  }

  alertNormal(
    invalidInlayCount > 0
      ? `Success, but skipped ${invalidInlayCount} invalid inlay item(s).`
      : "Success",
  );
}

/**
 * Reports initial reading progress and restores a source under the exclusive lock.
 * 초기 읽기 진행률 보고 후 배타 잠금 아래에서 소스 복원.
 *
 * @param file - Backup archive source to restore. 복원할 백업 아카이브 소스.
 * @param parserProgress - Optional reading progress percentage range. 선택적 읽기 진행률 구간.
 */
async function restoreSource(
  file: LocalBackupSource,
  parserProgress?: { start: number; end: number },
): Promise<void> {
  const progress = parserProgress ?? DEFAULT_PROGRESS;
  reportLocalBackupRestoreProgress("reading", {
    percent: progress.start,
  });
  await runExclusiveLocalBackupOperation("restore", () =>
    restoreSourceUnlocked(file, progress),
  );
}

/**
 * Restores a prepared backup locally with its progress range and pre-apply hooks.
 * 준비된 백업을 진행률 구간과 DB 적용 전 훅으로 로컬 복원.
 *
 * @param prepared - Prepared backup source and restore settings. 준비된 백업 소스·복원 설정.
 */
async function restorePreparedBackup(
  prepared: PreparedLocalBackup,
): Promise<void> {
  const progress = prepared.localProgress ?? DEFAULT_PROGRESS;
  reportLocalBackupRestoreProgress("reading", { percent: progress.start });
  await restoreSourceUnlocked(
    prepared.source,
    progress,
    prepared.localRestoreOptions,
  );
}

/**
 * Restores a browser `File` through the Node API or local archive restore.
 * 브라우저 `File`을 Node API 또는 로컬 아카이브 경로로 복원.
 *
 * @param file - Browser backup archive file. 브라우저 백업 아카이브 파일.
 *
 * @example
 * ```ts
 * // Restore a dropped or selected File / 드롭·선택된 File 복원
 * async function onDropFile(file: File): Promise<void> {
 *   await restoreLocalBackupFile(file);
 * }
 * ```
 */
export async function restoreLocalBackupFile(file: File) {
  if (usesRemoteBackupApi(forageStorage.realStorage)) {
    const restorer = new NodeRestorer({
      file,
      uploadStart: 2,
      transport: new BlobUploadTransport(file),
    });
    await runExclusiveLocalBackupOperation("restore", () => restorer.restore());
    return;
  }
  await restoreSource(file);
}

/**
 * Opens a hidden browser file input for choosing a local backup archive.
 * 로컬 백업 선택용 숨김 브라우저 파일 입력 오픈.
 */
class BrowserFilePicker {
  private readonly onError: (error: Error) => void;

  /**
   * Creates a hidden browser file picker with an error handler.
   * 오류 핸들러를 포함한 숨김 브라우저 파일 선택기 생성.
   *
   * @param onError - Callback invoked when restoring the selected file fails. 선택 파일 복원 실패 시 호출할 콜백.
   */
  constructor(onError: (error: Error) => void) {
    this.onError = onError;
  }

  /**
   * Displays the browser file picker and triggers restore when a file is chosen.
   * 파일 선택기 표시 후 선택 시 복원 시작.
   */
  open(): void {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".bin,.risubackup";
    input.addEventListener(
      "cancel",
      () => {
        input.remove();
        alertClear();
      },
      { once: true },
    );
    input.onchange = async () => {
      await this.handleSelection(input);
    };
    reportLocalBackupRestoreProgress("selectingSource", { percent: 0 });
    input.click();
  }

  private async handleSelection(input: HTMLInputElement): Promise<void> {
    if (!input.files || input.files.length === 0) {
      input.remove();
      alertClear();
      return;
    }
    const file = input.files[0];
    input.remove();
    reportLocalBackupRestoreProgress("reading", { percent: 2 });
    try {
      await restoreLocalBackupFile(file);
    } catch (error) {
      createBackupErrorCallback(this.onError)(error);
    }
  }
}

/**
 * Logs a local backup load failure and shows an error alert to the user.
 * 로컬 백업 로드 실패 로그 기록 및 사용자 오류 알림 표시.
 *
 * @param error - Thrown error value. 발생한 오류 값.
 */
function reportLoadFailure(error: Error): void {
  console.error(error);
  const detail = describeBoundaryError(error, String(error));
  void alertError(
    `Failed to load local backup: ${detail}\nCheck the server console or logs for details.`,
  );
}

/**
 * Entry point for selecting and restoring a local backup on the current platform.
 * 현재 플랫폼의 로컬 백업 선택·복원 진입점.
 *
 * @example
 * ```ts
 * // Trigger platform picker and restore / 플랫폼 선택기 호출 및 복원 실행
 * button.addEventListener("click", () => {
 *   void LoadLocalBackup();
 * });
 * ```
 */
export async function LoadLocalBackup(): Promise<void> {
  try {
    if (isCapacitor) {
      if (!androidBackupPlugin) {
        throw new Error("Android backup importer is unavailable");
      }
      const importer = new AndroidImporter(
        androidBackupPlugin,
        usesRemoteBackupApi(forageStorage.realStorage),
        restorePreparedBackup,
      );
      await runExclusiveLocalBackupOperation("restore", () => importer.run());
      return;
    }
    if (isTauri) {
      const importer = new TauriImporter(
        usesRemoteBackupApi(forageStorage.realStorage),
        restorePreparedBackup,
      );
      await runExclusiveLocalBackupOperation("restore", () => importer.run());
      return;
    }
    new BrowserFilePicker(reportLoadFailure).open();
  } catch (error) {
    reportLoadFailure(
      error instanceof Error ? error : new Error(String(error)),
    );
  }
}
