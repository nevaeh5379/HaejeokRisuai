import { forageStorage } from "../core/globalApi.svelte";
import { alertStore, alertProgress as showProgressAlert } from "../gui/alert";
import { sleep } from "../util/util";
import { NodeStorage } from "../storage/files/nodeStorage";
import {
  isNodeRealtimeConnected,
  subscribeNodeBackupProgress,
} from "../process/realtime/nodeRealtimeBackupProgress";
import type {
  LocalBackupImportJobCompletion,
  LocalBackupImportJobProgress,
} from "@risuai/backup-core/api";
import type { LocalBackupSource } from "@risuai/backup-core/importSource";
import {
  createNodeLocalBackupRestoreProgressReporter,
  type NodeLocalBackupRestoreProgressReporter,
} from "./localBackupProgress";
import {
  getLocalBackupPerformance,
} from "./localBackupShared";
import type { LocalBackupPerformanceSettings } from "../storage/backup/localBackupPerformance";

type NativeDirectBackupUploader = (
  nodeStorage: NodeStorage,
  job: Awaited<ReturnType<NodeStorage["backup"]["createImportJob"]>>,
  onUploadProgress: (receivedBytes: number, totalBytes: number) => void,
) => Promise<Awaited<ReturnType<NodeStorage["backup"]["uploadImportFile"]>>>;

interface NodeImportUploadContext {
  nodeStorage: NodeStorage;
  job: Awaited<ReturnType<NodeStorage["backup"]["createImportJob"]>>;
  file: LocalBackupSource;
  directFile?: Blob;
  nativeDirectUpload?: NativeDirectBackupUploader;
  progressReporter: NodeLocalBackupRestoreProgressReporter;
}

/**
 * Starts the Node import upload through the most suitable transport.
 * 가장 적합한 전송 방식으로 Node 가져오기 업로드를 시작합니다.
 */
function startNodeImportUpload(
  context: NodeImportUploadContext,
): Promise<LocalBackupImportJobCompletion> {
  if (context.nativeDirectUpload) {
    return context.nativeDirectUpload(
      context.nodeStorage,
      context.job,
      (receivedBytes, totalBytes) =>
        context.progressReporter.updateUpload(receivedBytes, totalBytes),
    );
  }
  if (context.directFile) {
    return context.nodeStorage.backup.uploadImportFile(
      context.job.id,
      context.directFile,
      context.job.uploadToken,
    );
  }
  return context.nodeStorage.backup.uploadImportStream(
    context.job.id,
    context.file.stream(),
    context.file.size,
    {
      onProgress: (state) =>
        context.progressReporter.updateUpload(
          state.receivedBytes,
          state.totalBytes,
        ),
    },
  );
}

interface NodeImportPolling {
  keepPolling: boolean;
  promise: Promise<void>;
}

async function pollNodeImportOnce(
  nodeStorage: NodeStorage,
  jobId: string,
  applyRemoteProgress: (state: LocalBackupImportJobProgress) => void,
): Promise<boolean> {
  try {
    const state = await nodeStorage.backup.getImportProgress(jobId);
    applyRemoteProgress(state);
    return state.status === "complete" || state.status === "error";
  } catch {
    // The upload request remains authoritative. Fallback polling is
    // best-effort and must not abort a valid restore.
    return false;
  }
}

/**
 * Starts best-effort import progress polling until the upload settles.
 * 업로드가 확정될 때까지 최선의 노력형 가져오기 진행률 폴링을 시작합니다.
 */
function startNodeImportPolling(
  nodeStorage: NodeStorage,
  jobId: string,
  applyRemoteProgress: (state: LocalBackupImportJobProgress) => void,
  performance: LocalBackupPerformanceSettings,
): NodeImportPolling {
  const polling: NodeImportPolling = {
    keepPolling: true,
    promise: Promise.resolve(),
  };
  polling.promise = (async (): Promise<void> => {
    while (polling.keepPolling) {
      if (!isNodeRealtimeConnected()) {
        const settled = await pollNodeImportOnce(
          nodeStorage,
          jobId,
          applyRemoteProgress,
        );
        if (settled) break;
      }
      await sleep(
        isNodeRealtimeConnected()
          ? Math.max(1_000, performance.progressUpdateMs)
          : performance.progressUpdateMs,
      );
    }
  })();
  return polling;
}

/**
 * Validates the Node storage instance required by a Node restore.
 * Node 복원에 필요한 NodeStorage 인스턴스를 검증합니다.
 */
function requireNodeRestoreStorage(): NodeStorage {
  const storage = forageStorage.realStorage;
  if (!(storage instanceof NodeStorage)) {
    throw new Error("Node local backup restore requires NodeStorage");
  }
  return storage;
}

/**
 * Creates the remote progress applier for one Node import session.
 * 하나의 Node 가져오기 세션에 대한 원격 진행률 적용기를 생성합니다.
 */
function createNodeImportProgressApplier(
  directFile: Blob | undefined,
  fileSize: number,
  progressReporter: NodeLocalBackupRestoreProgressReporter,
): (state: LocalBackupImportJobProgress) => void {
  return (state: LocalBackupImportJobProgress): void => {
    if (
      directFile &&
      (state.progress?.stage === "uploading" ||
        state.progress?.stage === "reading")
    ) {
      progressReporter.updateUpload(
        state.progress.current ?? 0,
        state.progress.total ?? fileSize,
      );
    }
    progressReporter.updateRemote(state.progress, state.status);
  };
}

/**
 * Shows the success alert and reloads to a clean URL after a Node restore.
 * Node 복원 후 성공 알림을 표시하고 정리된 URL로 리로드합니다.
 */
function showNodeRestoreSuccess(): void {
  // Do not close the shared Node server's SQL pool from a browser client;
  // reloading the page resets client state cleanly.
  alertStore.set({
    type: "wait",
    msg: "Success, Refreshing your app.",
  });
  const cleanUrl = new URL(location.href);
  cleanUrl.search = "";
  location.replace(cleanUrl);
}

export async function restoreNodeLocalBackupSourceUnlocked(
  file: LocalBackupSource,
  uploadStart = 2,
  directFile?: Blob,
  nativeDirectUpload?: NativeDirectBackupUploader,
): Promise<void> {
  await forageStorage.Init();
  const nodeStorage = requireNodeRestoreStorage();
  const performance = await getLocalBackupPerformance();
  const job = await nodeStorage.backup.createImportJob();
  const progressReporter: NodeLocalBackupRestoreProgressReporter =
    createNodeLocalBackupRestoreProgressReporter(
      (message, progress, stepState): void => {
        showProgressAlert(message, progress, "backup", stepState);
      },
      uploadStart,
    );
  progressReporter.start(file.size);

  const applyRemoteProgress = createNodeImportProgressApplier(
    directFile,
    file.size,
    progressReporter,
  );
  const unsubscribeProgress = subscribeNodeBackupProgress(job.id, (state) =>
    applyRemoteProgress(state),
  );

  // Native uploads stream directly via the plugin; browser Files stream in one
  // request; Tauri uses resumable bounded chunks.
  const polling = startNodeImportPolling(
    nodeStorage,
    job.id,
    applyRemoteProgress,
    performance,
  );
  let completed: LocalBackupImportJobCompletion;
  try {
    completed = await startNodeImportUpload({
      nodeStorage,
      job,
      file,
      directFile,
      nativeDirectUpload,
      progressReporter,
    });
  } finally {
    polling.keepPolling = false;
    await polling.promise;
    unsubscribeProgress();
  }
  if (completed.status !== "complete") {
    throw new Error(completed.error ?? "Local backup import failed");
  }

  progressReporter.complete();
  showNodeRestoreSuccess();
}