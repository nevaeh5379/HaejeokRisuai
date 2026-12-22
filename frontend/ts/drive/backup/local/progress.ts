import * as m from "src/paraglide/messages";
import {
  LOCAL_BACKUP_PROGRESS_STAGES,
  type LocalBackupImportJobStatus,
  type LocalBackupImportProgress,
  type LocalBackupProgressStage,
} from "@risuai/backup-core/protocol/api";
import { classifyBackupEntry } from "@risuai/backup-core/container/entryPolicy";
import {
  createBackupProgressReporter,
  type BackupProgressInput,
  type BackupProgressView,
} from "@risuai/backup-core/protocol/progress";

export type LocalBackupRestoreStage =
  "selectingSource" | "reading" | "database" | "branches" | "finalizing";

export interface LocalBackupProgressStepState {
  steps: string[];
  currentStep: number;
  currentStepRatio?: number;
  bars?: LocalBackupProgressBar[];
}

export interface LocalBackupProgressBar {
  label: string;
  progress: number;
  detail?: string;
}

export type LocalBackupProgressOutput = (
  message: string,
  progress: number,
  stepState: LocalBackupProgressStepState,
) => void;

export interface LocalBackupProgressReporters {
  exportProgress(
    stage: LocalBackupProgressStage,
    input?: BackupProgressInput,
  ): void;
  restoreProgress(
    stage: LocalBackupRestoreStage,
    input?: BackupProgressInput,
  ): void;
}

export interface NodeLocalBackupRestoreProgressReporter {
  start(totalBytes?: number): void;
  updateUpload(current: number, total: number): void;
  updateRemote(
    progress: LocalBackupImportProgress | undefined,
    status?: LocalBackupImportJobStatus,
  ): void;
  complete(): void;
}

const EXPORT_RANGES: Record<
  LocalBackupProgressStage,
  readonly [number, number]
> = {
  selectingDestination: [0, 2],
  preparing: [2, 5],
  database: [5, 60],
  coldStorage: [60, 68],
  assets: [68, 92],
  inlays: [92, 97],
  finalizing: [97, 100],
};

const RESTORE_STAGES: readonly LocalBackupRestoreStage[] = [
  "selectingSource",
  "reading",
  "database",
  "branches",
  "finalizing",
];

const RESTORE_RANGES: Record<
  LocalBackupRestoreStage,
  readonly [number, number]
> = {
  selectingSource: [0, 2],
  reading: [2, 90],
  database: [90, 98],
  branches: [98, 99.5],
  finalizing: [99.5, 100],
};

function exportLabel(stage: LocalBackupProgressStage): string {
  const labels: Record<LocalBackupProgressStage, string> = {
    selectingDestination: m.localBackupProgressSelectingDestination(),
    preparing: m.localBackupProgressPreparing(),
    database: m.localBackupProgressDatabase(),
    coldStorage: m.localBackupProgressColdStorage(),
    assets: m.localBackupProgressAssets(),
    inlays: m.localBackupProgressInlays(),
    finalizing: m.localBackupProgressFinalizing(),
  };
  return labels[stage];
}

function restoreLabel(stage: LocalBackupRestoreStage): string {
  const labels: Record<LocalBackupRestoreStage, string> = {
    selectingSource: m.localBackupRestoreSelectingSource(),
    reading: m.localBackupRestoreReading(),
    database: m.localBackupRestoreDatabase(),
    branches: m.localBackupRestoreBranches(),
    finalizing: m.localBackupRestoreFinalizing(),
  };
  return labels[stage];
}

function emitProgress<TStage extends string>(
  output: LocalBackupProgressOutput,
  view: BackupProgressView<TStage>,
): void {
  const count: string =
    view.total > 0 ? ` (${view.current} / ${view.total})` : "";
  const detail: string = view.detail ? `\n${view.detail}` : "";
  output(`${view.label}${count}${detail}`, view.percent, {
    steps: view.steps,
    currentStep: view.currentStep,
    currentStepRatio: view.currentStepRatio,
  });
}

export function createLocalBackupProgressReporters(
  output: LocalBackupProgressOutput,
): LocalBackupProgressReporters {
  return {
    exportProgress: createBackupProgressReporter({
      stages: LOCAL_BACKUP_PROGRESS_STAGES,
      ranges: EXPORT_RANGES,
      label: exportLabel,
      report(view: BackupProgressView<LocalBackupProgressStage>): void {
        emitProgress(output, view);
      },
    }),
    restoreProgress: createBackupProgressReporter({
      stages: RESTORE_STAGES,
      ranges: RESTORE_RANGES,
      label: restoreLabel,
      report(view: BackupProgressView<LocalBackupRestoreStage>): void {
        emitProgress(output, view);
      },
    }),
  };
}

function boundedProgressRatio(current: number, total: number): number | null {
  const safeCurrent: number = Math.max(0, Number(current) || 0);
  const safeTotal: number = Math.max(0, Number(total) || 0);
  if (safeTotal <= 0) return null;
  return Math.max(0, Math.min(1, safeCurrent / safeTotal));
}

interface NodeRestoreLanes {
  uploadRatio: number;
  restoreRatio: number;
  uploadBytes: number;
  uploadTotalBytes: number;
  restoreBytes: number;
  restoreTotalBytes: number;
  restoreDetail: string | undefined;
  completed: boolean;
  message: string;
}

function createRestoreLanes(): NodeRestoreLanes {
  return {
    uploadRatio: 0,
    restoreRatio: 0,
    uploadBytes: 0,
    uploadTotalBytes: 0,
    restoreBytes: 0,
    restoreTotalBytes: 0,
    restoreDetail: undefined,
    completed: false,
    message: m.localBackupRestoreReading(),
  };
}

/**
 * Marks both restore lanes as finished and switches the message to finalizing.
 * 두 복원 레인을 완료로 표시하고 메시지를 최종 처리 중으로 전환함.
 */
function markRestoreLanesCompleted(lanes: NodeRestoreLanes): void {
  lanes.uploadRatio = 1;
  lanes.restoreRatio = 1;
  lanes.uploadBytes = lanes.uploadTotalBytes;
  lanes.restoreBytes = lanes.restoreTotalBytes;
  lanes.completed = true;
  lanes.message = m.localBackupRestoreFinalizing();
}

/**
 * Advances the upload lane only when its ratio is monotonic.
 * 업로드 레인은 비율이 단조 증가할 때만 전진함.
 */
function applyUploadLane(lanes: NodeRestoreLanes, current: number, total: number): void {
  const ratio: number | null = boundedProgressRatio(current, total);
  if (ratio === null || ratio < lanes.uploadRatio) return;
  lanes.uploadRatio = ratio;
  lanes.uploadTotalBytes = Math.max(0, Number(total) || 0);
  lanes.uploadBytes = Math.min(
    lanes.uploadTotalBytes,
    Math.max(0, Number(current) || 0),
  );
}

/**
 * Applies container transfer/parsing progress to the restore lane. Reserve the
 * remaining lane for measured SQL apply.
 * 컨테이너 전송/파싱 진행률을 복원 레인에 적용함. 남은 레인은 측정된 SQL 적용을 위해 비워 둠.
 */
function applyRemoteTransferLane(
  lanes: NodeRestoreLanes,
  progress: LocalBackupImportProgress,
  byteDetail: (current: number, total: number) => string | undefined,
): void {
  const ratio: number | null = boundedProgressRatio(
    progress.current ?? 0,
    progress.total ?? 0,
  );
  if (ratio === null) return;
  const nextRatio: number = ratio * 0.55;
  if (nextRatio < lanes.restoreRatio) return;
  lanes.restoreRatio = nextRatio;
  lanes.restoreTotalBytes = Math.max(0, Number(progress.total) || 0);
  lanes.restoreBytes = Math.min(
    lanes.restoreTotalBytes,
    Math.max(0, Number(progress.current) || 0),
  );
  lanes.restoreDetail = byteDetail(lanes.restoreBytes, lanes.restoreTotalBytes);
}

/**
 * Applies measured SQL apply progress to the restore lane.
 * 측정된 SQL 적용 진행률을 복원 레인에 적용함.
 */
function applyRemoteDatabaseLane(
  lanes: NodeRestoreLanes,
  progress: LocalBackupImportProgress,
): void {
  lanes.message = m.localBackupRestoreDatabase();
  const ratio: number | null = boundedProgressRatio(
    progress.current ?? 0,
    progress.total ?? 0,
  );
  if (ratio === null) return;
  lanes.restoreRatio = Math.max(lanes.restoreRatio, 0.55 + ratio * 0.4);
  const count = `${Math.max(0, progress.current ?? 0)} / ${Math.max(0, progress.total ?? 0)}`;
  lanes.restoreDetail = progress.detail
    ? `${count} · ${progress.detail}`
    : count;
}

/**
 * Applies finalizing-stage progress to the restore lane.
 * 최종 처리 단계의 진행률을 복원 레인에 적용함.
 */
function applyRemoteFinalizingLane(
  lanes: NodeRestoreLanes,
  progress: LocalBackupImportProgress,
): void {
  lanes.message = m.localBackupRestoreFinalizing();
  const ratio: number =
    boundedProgressRatio(progress.current ?? 0, progress.total ?? 0) ?? 0;
  lanes.restoreRatio = Math.max(lanes.restoreRatio, 0.95 + ratio * 0.05);
  lanes.restoreDetail = undefined;
}

/**
 * Formats a byte-range detail string, or `undefined` when the total is unknown.
 * 바이트 범위 상세 문자열을 형식화하고 합계를 알 수 없으면 `undefined`를 반환함.
 */
function restoreByteDetail(current: number, total: number): string | undefined {
  return total > 0
    ? `${formatBackupBytes(current)} / ${formatBackupBytes(total)}`
    : undefined;
}

/**
 * Emits the aggregated mascot progress derived from both restore lanes.
 * 두 복원 레인에서 파생된 집계된 마스코트 진행률을 방출함.
 */
function emitRestoreProgress(
  output: LocalBackupProgressOutput,
  lanes: NodeRestoreLanes,
  startPercent: number,
): void {
  const aggregateRatio: number = (lanes.uploadRatio + lanes.restoreRatio) / 2;
  const percent: number = lanes.completed
    ? 100
    : startPercent + (99.5 - startPercent) * aggregateRatio;
  output(lanes.message, percent, {
    steps: RESTORE_STAGES.map(restoreLabel),
    currentStep: lanes.completed ? RESTORE_STAGES.indexOf("finalizing") : 1,
    currentStepRatio: lanes.completed ? 1 : aggregateRatio,
    bars: [
      {
        label: m.localBackupRestoreUploading(),
        progress: lanes.uploadRatio * 100,
        detail: restoreByteDetail(lanes.uploadBytes, lanes.uploadTotalBytes),
      },
      {
        label: m.localBackupRestoreProcessing(),
        progress: Number((lanes.restoreRatio * 100).toFixed(3)),
        detail: lanes.restoreDetail,
      },
    ],
  });
}

/**
 * Keeps the client upload and server restore lanes independent. Their updates
 * can arrive out of order while a remote Node restore is running, so each lane
 * is monotonic and the mascot follows only their monotonic aggregate.
 */
export function createNodeLocalBackupRestoreProgressReporter(
  output: LocalBackupProgressOutput,
  startPercent = 2,
): NodeLocalBackupRestoreProgressReporter {
  const lanes: NodeRestoreLanes = createRestoreLanes();
  const emit = (): void => emitRestoreProgress(output, lanes, startPercent);

  return {
    start(totalBytes = 0): void {
      const safeTotal: number = Math.max(0, Number(totalBytes) || 0);
      lanes.uploadTotalBytes = safeTotal;
      lanes.restoreTotalBytes = safeTotal;
      emit();
    },
    updateUpload(current: number, total: number): void {
      applyUploadLane(lanes, current, total);
      emit();
    },
    updateRemote(
      progress: LocalBackupImportProgress | undefined,
      status?: LocalBackupImportJobStatus,
    ): void {
      if (status === "complete") {
        markRestoreLanesCompleted(lanes);
        emit();
        return;
      }
      if (!progress?.stage) return;

      if (progress.stage === "uploading" || progress.stage === "reading") {
        applyRemoteTransferLane(lanes, progress, restoreByteDetail);
      } else if (progress.stage === "database") {
        applyRemoteDatabaseLane(lanes, progress);
      } else if (progress.stage === "finalizing") {
        applyRemoteFinalizingLane(lanes, progress);
      } else lanes.message = m.localBackupRestoreReading();

      emit();
    },
    complete(): void {
      markRestoreLanesCompleted(lanes);
      lanes.restoreDetail = restoreByteDetail(
        lanes.restoreBytes,
        lanes.restoreTotalBytes,
      );
      emit();
    },
  };
}

export function formatBackupBytes(bytes: number): string {
  const value: number = Math.max(0, Number(bytes) || 0);
  if (value < 1024) return `${Math.round(value)} B`;
  const units: readonly string[] = ["KiB", "MiB", "GiB", "TiB"];
  let scaled: number = value / 1024;
  let unitIndex: number = 0;
  while (scaled >= 1024 && unitIndex < units.length - 1) {
    scaled /= 1024;
    unitIndex += 1;
  }
  return `${scaled >= 100 ? scaled.toFixed(0) : scaled.toFixed(1)} ${units[unitIndex]}`;
}

function restoreEntryLabel(name: string): string {
  const labels: Partial<
    Record<ReturnType<typeof classifyBackupEntry>["kind"], string>
  > = {
    database: m.localBackupRestoreReadingDatabase(),
    databaseStream: m.localBackupRestoreReadingDatabase(),
    asset: m.localBackupRestoreReadingAssets(),
    inlay: m.localBackupRestoreReadingInlays(),
    coldStorage: m.localBackupRestoreReadingColdStorage(),
  };
  return labels[classifyBackupEntry(name).kind] ?? "";
}

export function formatLocalBackupReadProgress(
  entryName: string,
  bytesRead: number,
  totalBytes: number,
): string {
  const entryLabel: string = entryName ? restoreEntryLabel(entryName) : "";
  const byteProgress: string =
    totalBytes > 0
      ? `${formatBackupBytes(bytesRead)} / ${formatBackupBytes(totalBytes)}`
      : formatBackupBytes(bytesRead);
  return entryLabel ? `${byteProgress} · ${entryLabel}` : byteProgress;
}
