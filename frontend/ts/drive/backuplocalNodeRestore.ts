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
import { getLocalBackupPerformance } from "./localBackupShared";
import type { LocalBackupPerformanceSettings } from "../storage/backup/localBackupPerformance";

export type NodeImportJob = Awaited<
  ReturnType<NodeStorage["backup"]["createImportJob"]>
>;

/**
 * Receives incremental upload byte counts during a Node backup import.
 * Node 백업 가져오기 중 점진적 업로드 바이트 수를 수신합니다.
 */
export interface NodeImportUploadProgressSink {
  updateUpload(receivedBytes: number, totalBytes: number): void;
}

/**
 * Transport strategy that uploads a backup payload for one Node import job.
 * 단일 Node 가져오기 작업에 대해 백업 페이로드를 업로드하는 전송 전략입니다.
 */
export interface NodeImportUploadTransport {
  readonly reportRemoteUploadProgress?: boolean;
  upload(
    nodeStorage: NodeStorage,
    job: NodeImportJob,
    progress: NodeImportUploadProgressSink,
  ): Promise<LocalBackupImportJobCompletion>;
}

/**
 * Uploads a browser Blob directly in one multipart/body request.
 * 브라우저 Blob을 단일 요청으로 직접 업로드합니다.
 */
export class DirectBlobUploadTransport implements NodeImportUploadTransport {
  readonly reportRemoteUploadProgress = true;
  private readonly blob: Blob;

  constructor(blob: Blob) {
    this.blob = blob;
  }

  /**
   * Sends the blob to the Node server's direct upload endpoint.
   * Node 서버의 직접 업로드 엔드포인트로 Blob을 전송합니다.
   */
  upload(
    nodeStorage: NodeStorage,
    job: NodeImportJob,
  ): Promise<LocalBackupImportJobCompletion> {
    return nodeStorage.backup.uploadImportFile(
      job.id,
      this.blob,
      job.uploadToken,
    );
  }
}

/**
 * Streams a {@link LocalBackupSource} to the Node server with byte progress updates.
 * 바이트 진행률 업데이트와 함께 {@link LocalBackupSource}를 Node 서버로 스트리밍합니다.
 */
export class StreamedUploadTransport implements NodeImportUploadTransport {
  private readonly source: LocalBackupSource;

  constructor(source: LocalBackupSource) {
    this.source = source;
  }

  /**
   * Streams the source to the server while forwarding upload byte counts.
   * 업로드 바이트 수를 전달하며 소스를 서버로 스트리밍합니다.
   */
  upload(
    nodeStorage: NodeStorage,
    job: NodeImportJob,
    progress: NodeImportUploadProgressSink,
  ): Promise<LocalBackupImportJobCompletion> {
    return nodeStorage.backup.uploadImportStream(
      job.id,
      this.source.stream(),
      this.source.size,
      {
        onProgress: (state): void =>
          progress.updateUpload(state.receivedBytes, state.totalBytes),
      },
    );
  }
}

/**
 * Best-effort HTTP poller used when realtime backup progress events are offline.
 * 실시간 백업 진행률 이벤트가 오프라인일 때 사용하는 최선의 노력형 HTTP 폴러입니다.
 */
class NodeImportProgressPoller {
  private readonly nodeStorage: NodeStorage;
  private readonly jobId: string;
  private readonly performance: LocalBackupPerformanceSettings;
  private readonly onProgress: (state: LocalBackupImportJobProgress) => void;
  private keepPolling = false;
  private loopPromise: Promise<void> = Promise.resolve();

  constructor(
    nodeStorage: NodeStorage,
    jobId: string,
    performance: LocalBackupPerformanceSettings,
    onProgress: (state: LocalBackupImportJobProgress) => void,
  ) {
    this.nodeStorage = nodeStorage;
    this.jobId = jobId;
    this.performance = performance;
    this.onProgress = onProgress;
  }

  /**
   * Starts the polling loop until {@link stop} is called or the job settles.
   * {@link stop}이 호출되거나 작업이 종료될 때까지 폴링 루프를 시작합니다.
   */
  start(): void {
    this.keepPolling = true;
    this.loopPromise = this.runLoop();
  }

  /**
   * Stops polling and waits for any in-flight poll cycle to finish.
   * 폴링을 중지하고 진행 중인 폴 주기가 완료될 때까지 대기합니다.
   */
  async stop(): Promise<void> {
    this.keepPolling = false;
    await this.loopPromise;
  }

  private async runLoop(): Promise<void> {
    while (this.keepPolling) {
      if (!isNodeRealtimeConnected()) {
        const settled = await this.pollOnce();
        if (settled) break;
      }
      await sleep(
        isNodeRealtimeConnected()
          ? Math.max(1_000, this.performance.progressUpdateMs)
          : this.performance.progressUpdateMs,
      );
    }
  }

  private async pollOnce(): Promise<boolean> {
    try {
      const state = await this.nodeStorage.backup.getImportProgress(this.jobId);
      this.onProgress(state);
      return state.status === "complete" || state.status === "error";
    } catch {
      // The upload request remains authoritative. Fallback polling is
      // best-effort and must not abort a valid restore.
      return false;
    }
  }
}

export interface NodeLocalBackupRestorerOptions {
  file: LocalBackupSource;
  uploadStart?: number;
  transport?: NodeImportUploadTransport;
}

/**
 * Coordinates creating, uploading, monitoring, and completing a Node backup restore.
 * Node 백업 복원의 생성, 업로드, 모니터링, 완료를 조율합니다.
 */
export class NodeLocalBackupRestorer {
  private readonly file: LocalBackupSource;
  private readonly uploadStart: number;
  private readonly transport: NodeImportUploadTransport;

  constructor(options: NodeLocalBackupRestorerOptions) {
    this.file = options.file;
    this.uploadStart = options.uploadStart ?? 2;
    this.transport = options.transport ?? new StreamedUploadTransport(options.file);
  }

  /**
   * Runs the full Node backup import and refreshes the app upon completion.
   * 전체 Node 백업 가져오기를 실행하고 완료 시 앱을 새로 고칩니다.
   */
  async restore(): Promise<void> {
    await forageStorage.Init();
    const nodeStorage = this.requireNodeRestoreStorage();
    const performance = await getLocalBackupPerformance();
    const job = await nodeStorage.backup.createImportJob();
    const progressReporter: NodeLocalBackupRestoreProgressReporter =
      createNodeLocalBackupRestoreProgressReporter(
        (message, progress, stepState): void => {
          showProgressAlert(message, progress, "backup", stepState);
        },
        this.uploadStart,
      );
    progressReporter.start(this.file.size);

    const handleRemoteProgress = (state: LocalBackupImportJobProgress): void =>
      this.applyRemoteProgress(progressReporter, state);
    const unsubscribeProgress = subscribeNodeBackupProgress(
      job.id,
      handleRemoteProgress,
    );
    const poller = new NodeImportProgressPoller(
      nodeStorage,
      job.id,
      performance,
      handleRemoteProgress,
    );
    poller.start();

    let completed: LocalBackupImportJobCompletion;
    try {
      completed = await this.transport.upload(nodeStorage, job, progressReporter);
    } finally {
      await poller.stop();
      unsubscribeProgress();
    }
    if (completed.status !== "complete") {
      throw new Error(completed.error ?? "Local backup import failed");
    }

    progressReporter.complete();
    this.showSuccess();
  }

  private applyRemoteProgress(
    progressReporter: NodeLocalBackupRestoreProgressReporter,
    state: LocalBackupImportJobProgress,
  ): void {
    if (
      this.transport.reportRemoteUploadProgress &&
      (state.progress?.stage === "uploading" ||
        state.progress?.stage === "reading")
    ) {
      progressReporter.updateUpload(
        state.progress.current ?? 0,
        state.progress.total ?? this.file.size,
      );
    }
    progressReporter.updateRemote(state.progress, state.status);
  }

  private requireNodeRestoreStorage(): NodeStorage {
    const storage = forageStorage.realStorage;
    if (!(storage instanceof NodeStorage)) {
      throw new Error("Node local backup restore requires NodeStorage");
    }
    return storage;
  }

  private showSuccess(): void {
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
}
