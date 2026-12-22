import { forageStorage } from "../../../core/globalApi.svelte";
import { alertStore, alertProgress as showProgressAlert } from "../../../gui/alert";
import { sleep } from "../../../util/util";
import { NodeStorage } from "../../../storage/files/nodeStorage";
import {
  isNodeRealtimeConnected,
  subscribeNodeBackupProgress,
} from "../../../process/realtime/nodeRealtimeBackupProgress";
import type {
  LocalBackupImportJobCompletion,
  LocalBackupImportJobProgress,
} from "@risuai/backup-core/protocol/api";
import type { LocalBackupSource } from "@risuai/backup-core/container/importSource";
import {
  createNodeLocalBackupRestoreProgressReporter,
  type NodeLocalBackupRestoreProgressReporter,
} from "./progress";
import { getLocalBackupPerformance } from "./shared";
import type { LocalBackupPerformanceSettings } from "../../../storage/backup/localBackupPerformance";

export type ImportJob = Awaited<
  ReturnType<NodeStorage["backup"]["createImportJob"]>
>;

/**
 * Receives incremental upload byte counts during a Node backup import.
 * Node 백업 업로드 중 점진 바이트 수 수신 싱크.
 */
export interface UploadProgress {
  updateUpload(receivedBytes: number, totalBytes: number): void;
}

/**
 * Transport strategy that uploads a backup payload for one Node import job.
 * 단일 Node 가져오기 작업의 백업 페이로드 업로드 전략.
 */
export interface UploadTransport {
  readonly reportRemoteUploadProgress?: boolean;
  upload(
    nodeStorage: NodeStorage,
    job: ImportJob,
    progress: UploadProgress,
  ): Promise<LocalBackupImportJobCompletion>;
}

/**
 * Uploads a browser Blob directly in one multipart/body request.
 * 브라우저 Blob 단일 요청 직접 업로드.
 */
export class BlobUploadTransport implements UploadTransport {
  readonly reportRemoteUploadProgress = true;
  private readonly blob: Blob;

  /**
   * Creates a direct Blob upload transport.
   * 직접 Blob 업로드 전송 전략 생성.
   *
   * @param blob - Backup file blob to upload. 업로드할 백업 파일 Blob.
   */
  constructor(blob: Blob) {
    this.blob = blob;
  }

  /**
   * Sends the blob to the Node server's direct upload endpoint.
   * Node 직접 업로드 엔드포인트로 Blob 전송.
   *
   * @param nodeStorage - Node storage API client. Node 스토리지 API 클라이언트.
   * @param job - Created import job descriptor and upload token. 생성된 가져오기 작업 정보·업로드 토큰.
   * @returns Server import completion payload. 서버 가져오기 완료 페이로드.
   */
  upload(
    nodeStorage: NodeStorage,
    job: ImportJob,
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
 * 바이트 진행률 보고와 함께 {@link LocalBackupSource}를 Node 서버로 스트리밍.
 */
export class StreamUploadTransport implements UploadTransport {
  private readonly source: LocalBackupSource;

  /**
   * Creates a streaming upload transport for a {@link LocalBackupSource}.
   * {@link LocalBackupSource}용 스트리밍 업로드 전송 전략 생성.
   *
   * @param source - Backup source to stream. 스트리밍할 백업 소스.
   */
  constructor(source: LocalBackupSource) {
    this.source = source;
  }

  /**
   * Streams the source to the server while forwarding upload byte counts.
   * 업로드 바이트 수를 전달하며 소스를 서버로 스트리밍.
   *
   * @param nodeStorage - Node storage API client. Node 스토리지 API 클라이언트.
   * @param job - Created import job descriptor. 생성된 가져오기 작업 정보.
   * @param progress - Upload byte progress sink. 업로드 바이트 진행률 싱크.
   * @returns Server import completion payload. 서버 가져오기 완료 페이로드.
   */
  upload(
    nodeStorage: NodeStorage,
    job: ImportJob,
    progress: UploadProgress,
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
 * 실시간 진행 이벤트 오프라인 시 쓰는 HTTP 폴러.
 */
class ImportPoller {
  private readonly nodeStorage: NodeStorage;
  private readonly jobId: string;
  private readonly performance: LocalBackupPerformanceSettings;
  private readonly onProgress: (state: LocalBackupImportJobProgress) => void;
  private keepPolling = false;
  private loopPromise: Promise<void> = Promise.resolve();

  /**
   * Creates a fallback HTTP poller for one Node import job.
   * 단일 Node 가져오기 작업용 폴백 HTTP 폴러 생성.
   *
   * @param nodeStorage - Node storage API client. Node 스토리지 API 클라이언트.
   * @param jobId - Remote import job identifier. 원격 가져오기 작업 ID.
   * @param performance - Backup performance settings controlling polling interval. 폴링 간격 성능 설정.
   * @param onProgress - Callback receiving polled progress snapshots. 폴링된 진행률 스냅샷 콜백.
   */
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
   * {@link stop} 호출 또는 작업 종료까지 폴링 루프 시작.
   */
  start(): void {
    this.keepPolling = true;
    this.loopPromise = this.runLoop();
  }

  /**
   * Stops polling and waits for any in-flight poll cycle to finish.
   * 폴링 중지 및 진행 중 주기 완료 대기.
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

export interface NodeRestoreOptions {
  file: LocalBackupSource;
  uploadStart?: number;
  transport?: UploadTransport;
}

/**
 * Coordinates creating, uploading, monitoring, and completing a Node backup restore.
 * Node 백업 복원의 생성·업로드·모니터링·완료 조율.
 *
 * @example
 * ```ts
 * // Upload a browser File via Blob transport / Blob 전송 전략으로 브라우저 파일 복원
 * const restorer = new NodeRestorer({
 *   file,
 *   uploadStart: 2,
 *   transport: new BlobUploadTransport(file),
 * });
 * await restorer.restore();
 *
 * // Or stream a LocalBackupSource by default / 기본 스트림 전송 전략으로 소스 복원
 * await new NodeRestorer({ file: source }).restore();
 * ```
 */
export class NodeRestorer {
  private readonly file: LocalBackupSource;
  private readonly uploadStart: number;
  private readonly transport: UploadTransport;

  /**
   * Creates a Node backup restorer using the given source and optional upload transport.
   * 지정 소스와 선택적 업로드 전략으로 Node 백업 복원기 생성.
   *
   * @param options - Source file, starting progress percentage, and optional transport override. 소스 파일·시작 진행률·선택적 전송 전략.
   */
  constructor(options: NodeRestoreOptions) {
    this.file = options.file;
    this.uploadStart = options.uploadStart ?? 2;
    this.transport = options.transport ?? new StreamUploadTransport(options.file);
  }

  /**
   * Runs the full Node backup import and refreshes the app upon completion.
   * Node 백업 가져오기 실행 후 완료 시 앱 새로고침.
   *
   * @throws Error when storage is not `NodeStorage` or the server reports import failure. `NodeStorage`가 아니거나 서버 가져오기 실패 시.
   */
  async restore(): Promise<void> {
    await forageStorage.Init();
    const nodeStorage = this.requireNodeRestoreStorage();
    const performance = await getLocalBackupPerformance();
    const job = await nodeStorage.backup.createImportJob();
    const reporter: NodeLocalBackupRestoreProgressReporter =
      createNodeLocalBackupRestoreProgressReporter(
        (message, progress, stepState): void => {
          showProgressAlert(message, progress, "backup", stepState);
        },
        this.uploadStart,
      );
    reporter.start(this.file.size);

    const onRemoteProgress = (state: LocalBackupImportJobProgress): void =>
      this.applyRemoteProgress(reporter, state);
    const unsub = subscribeNodeBackupProgress(job.id, onRemoteProgress);
    const poller = new ImportPoller(
      nodeStorage,
      job.id,
      performance,
      onRemoteProgress,
    );
    poller.start();

    let completed: LocalBackupImportJobCompletion;
    try {
      completed = await this.transport.upload(nodeStorage, job, reporter);
    } finally {
      await poller.stop();
      unsub();
    }
    if (completed.status !== "complete") {
      throw new Error(completed.error ?? "Local backup import failed");
    }

    reporter.complete();
    this.showSuccess();
  }

  private applyRemoteProgress(
    reporter: NodeLocalBackupRestoreProgressReporter,
    state: LocalBackupImportJobProgress,
  ): void {
    if (
      this.transport.reportRemoteUploadProgress &&
      (state.progress?.stage === "uploading" ||
        state.progress?.stage === "reading")
    ) {
      reporter.updateUpload(
        state.progress.current ?? 0,
        state.progress.total ?? this.file.size,
      );
    }
    reporter.updateRemote(state.progress, state.status);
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
