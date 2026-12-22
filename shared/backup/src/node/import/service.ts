import type {
  LocalBackupImportJobCompletion,
  LocalBackupImportJobCreated,
  LocalBackupImportJobProgress,
  LocalBackupImportUploadState,
} from "../../protocol/api.ts";
import type { LegacyBackupSqlRecord } from "../../format/legacyRecords.ts";
import {
  ActiveImport,
  type ImportSourceKind,
  type ProgressReporter,
  type ProgressUpdate,
} from "./activeImport.ts";
import {
  LocalBackupImportJobError,
  LocalBackupImportJobStore,
} from "./jobStore.ts";
import {
  StagingStore,
  type EntryWriter,
} from "./stagingStore.ts";
import {
  BackupImportUploadError,
  BackupImportUploadStore,
} from "./uploadStore.ts";

const DEFAULT_IDLE_MS = 60 * 60 * 1000;
const DEFAULT_MAX_ACTIVE = 1;

export interface RestoreResult {
  revision?: number;
  recordCount?: number;
}

export interface PreparedRestore {
  sourceRevision: number;
  databaseRecordCount: number;
}

export interface FinalizeProgress {
  phase: "applying" | "committing";
  current: number;
  total: number;
  detail?: string;
}

export interface RestoreSession {
  stageDatabaseRecords(
    records: readonly LegacyBackupSqlRecord[],
  ): Promise<void>;
  stageColdStorage(key: string, value: unknown): Promise<void>;
  openAsset(key: string, size: number): Promise<EntryWriter>;
  complete(
    prepared: PreparedRestore,
    sourceClientId: unknown,
    onProgress?: (progress: FinalizeProgress) => void,
  ): Promise<RestoreResult>;
  abort(): Promise<void>;
}

export interface ImportAdapter {
  beginRestore(id: string): Promise<RestoreSession>;
}

export interface ImportOptions {
  totalBytes?: number;
  sourceClientId?: unknown;
}

interface ImportServiceOptions {
  uploads?: BackupImportUploadStore;
  idleTimeoutMs?: number;
  maxActiveImports?: number;
  onProgress?: (
    id: string,
    state: LocalBackupImportJobProgress,
  ) => void;
}

/**
 * Coordinates backup import jobs, idle expiry, chunked uploads, and finalization
 * while delegating per-job entry staging to {@link ActiveImport}.
 * 작업별 스테이징은 {@link ActiveImport}에 위임하고 작업·만료·청크 업로드·최종화 조율.
 */
export class BackupImportService implements ProgressReporter {
  private readonly active = new Map<string, Promise<ActiveImport>>();
  private readonly finalizations = new Map<
    string,
    Promise<LocalBackupImportJobCompletion>
  >();
  private readonly idleTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private readonly idleTimeoutMs: number;
  private readonly maxActiveImports: number;
  private readonly onProgress?: (
    id: string,
    state: LocalBackupImportJobProgress,
  ) => void;

  readonly jobs: LocalBackupImportJobStore;
  readonly staging: StagingStore;
  private readonly adapter: ImportAdapter;
  readonly uploads?: BackupImportUploadStore;

  constructor(
    jobs: LocalBackupImportJobStore,
    staging: StagingStore,
    adapter: ImportAdapter,
    options: ImportServiceOptions = {},
  ) {
    this.jobs = jobs;
    this.staging = staging;
    this.adapter = adapter;
    this.uploads = options.uploads;
    this.onProgress = options.onProgress;
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_MS;
    if (!Number.isSafeInteger(this.idleTimeoutMs) || this.idleTimeoutMs <= 0) {
      throw new TypeError("Local backup import idle timeout must be positive");
    }

    this.maxActiveImports = options.maxActiveImports ?? DEFAULT_MAX_ACTIVE;
    if (
      !Number.isSafeInteger(this.maxActiveImports) ||
      this.maxActiveImports <= 0
    ) {
      throw new TypeError("Local backup active import limit must be positive");
    }
  }

  createJob(): LocalBackupImportJobCreated {
    return this.jobs.create();
  }

  authorizeDirectUpload(id: string, uploadToken: string): boolean {
    return this.jobs.authorizeDirectUpload(id, uploadToken);
  }

  progress(id: string): LocalBackupImportJobProgress {
    return this.jobs.progress(id);
  }

  hasActiveImports(): boolean {
    return this.active.size > 0 || this.finalizations.size > 0;
  }

  async wait(id: string): Promise<LocalBackupImportJobCompletion> {
    return await this.jobs.wait(id);
  }

  remove(id: string): void {
    this.clearIdleTimer(id);
    this.jobs.remove(id);
  }

  /**
   * Records a progress snapshot emitted by an active import and notifies listeners.
   * 활성 가져오기의 진행률 스냅샷 기록 및 리스너 알림.
   */
  reportProgress(update: ProgressUpdate): void {
    this.jobs.updateProgress(update.id, {
      stage: update.stage,
      current: Math.max(0, update.current),
      total: Math.max(0, update.total),
      ...(update.detail ? { detail: update.detail } : {}),
    });
    this.notifyProgress(update.id);
  }

  private clearIdleTimer(id: string): void {
    const timer = this.idleTimers.get(id);
    if (timer) clearTimeout(timer);
    this.idleTimers.delete(id);
  }

  private armIdleTimer(id: string): void {
    this.clearIdleTimer(id);
    const timer = setTimeout(() => {
      void this.expireIdleImport(id);
    }, this.idleTimeoutMs);
    timer.unref();
    this.idleTimers.set(id, timer);
  }

  private async expireIdleImport(id: string): Promise<void> {
    this.clearIdleTimer(id);
    await this.uploads?.cleanup(id).catch(() => {});
    await this.abortActive(id);
    await this.staging.cleanup(id).catch(() => {});
    this.jobs.remove(id);
  }

  private notifyProgress(id: string): void {
    if (!this.onProgress) return;
    try {
      this.onProgress(id, this.jobs.progress(id));
    } catch {
      // Progress reporting is best-effort.
    }
  }

  private beginUpload(id: string, totalBytes: number): void {
    this.jobs.beginUpload(id, totalBytes);
    this.notifyProgress(id);
  }

  private markRestoring(id: string): void {
    this.jobs.markRestoring(id);
    this.notifyProgress(id);
  }

  private settle(
    id: string,
    status: "complete" | "error",
    result: { error?: string | null; revision?: number; recordCount?: number },
  ): void {
    this.jobs.settle(id, status, result);
    this.notifyProgress(id);
  }

  private settleFailure(id: string, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    try {
      this.settle(id, "error", { error: message });
    } catch {
      // Settlement is best-effort; the original error is rethrown by callers.
    }
  }

  private async createActive(
    id: string,
    totalBytes: number,
    sourceKind: ImportSourceKind,
  ): Promise<ActiveImport> {
    const restore = await this.adapter.beginRestore(id);
    return await ActiveImport.open({
      id,
      restore,
      staging: this.staging,
      sourceKind,
      totalBytes,
      progress: this,
    });
  }

  private async activeImport(
    id: string,
    totalBytes: number,
    sourceKind: ImportSourceKind,
  ): Promise<ActiveImport> {
    let active = this.active.get(id);
    if (!active) {
      if (this.active.size >= this.maxActiveImports) {
        throw new LocalBackupImportJobError(
          "Another local backup import is already active",
        );
      }

      active = this.createActive(id, totalBytes, sourceKind);
      this.active.set(id, active);
    }
    let resolved: ActiveImport;
    try {
      resolved = await active;
    } catch (error) {
      if (this.active.get(id) === active) this.active.delete(id);
      throw error;
    }
    if (resolved.sourceKind !== sourceKind) {
      throw new LocalBackupImportJobError(
        "Local backup import upload mode cannot change after it starts",
      );
    }

    return resolved;
  }

  private async abortActive(id: string): Promise<void> {
    this.clearIdleTimer(id);
    const activePromise = this.active.get(id);
    this.active.delete(id);
    if (!activePromise) return;
    const active = await activePromise.catch(() => null);
    if (!active) return;
    await active.abort();
  }

  private async completeActive(
    id: string,
    sourceClientId: unknown,
  ): Promise<LocalBackupImportJobCompletion> {
    const activePromise = this.active.get(id);
    if (!activePromise) {
      throw new LocalBackupImportJobError(
        "Local backup import has no active stream",
      );
    }

    const active = await activePromise;
    try {
      const result = await active.complete(sourceClientId);
      this.settle(id, "complete", result);
      return await this.jobs.wait(id);
    } catch (error) {
      await active.abort();
      this.settleFailure(id, error);
      throw error;
    } finally {
      this.clearIdleTimer(id);
      this.active.delete(id);
      await this.staging.cleanup(id).catch(() => {});
    }
  }

  /**
   * Streams a direct backup upload through staging and finalizes it.
   * 직접 백업 업로드를 스테이징으로 스트리밍 후 최종화.
   */
  async importStream(
    id: string,
    chunks: AsyncIterable<Uint8Array>,
    options: ImportOptions = {},
  ): Promise<LocalBackupImportJobCompletion> {
    const totalBytes = Math.max(0, options.totalBytes ?? 0);
    this.beginUpload(id, totalBytes);
    try {
      const active = await this.activeImport(id, totalBytes, "direct");
      await active.writeAll(chunks);
      this.markRestoring(id);
      return await this.completeActive(id, options.sourceClientId);
    } catch (error) {
      await this.abortActive(id);
      this.settleFailure(id, error);
      throw error;
    }
  }

  /**
   * Appends one resumable upload chunk and feeds accepted bytes to the parser.
   * 재개 가능한 업로드 청크 추가 후 수락 바이트를 파서에 전달.
   */
  async appendUploadChunk(
    id: string,
    offset: number,
    chunks: AsyncIterable<Uint8Array>,
    totalBytes: number,
  ): Promise<LocalBackupImportUploadState> {
    if (!this.uploads) {
      throw new Error("Chunked local backup uploads are not configured");
    }

    const status = this.jobs.progress(id).status;
    if (status !== "pending" && status !== "uploading") {
      throw new LocalBackupImportJobError(
        "Local backup import is not accepting upload chunks",
      );
    }

    if (status === "pending") this.beginUpload(id, totalBytes);
    this.clearIdleTimer(id);

    try {
      const active = await this.activeImport(id, totalBytes, "chunked");
      const state = await this.uploads.append({
        id,
        offset,
        chunks,
        totalBytes,
        consume: async (acceptedChunks): Promise<void> =>
          await active.writeAll(acceptedChunks),
      });
      this.reportProgress({
        id,
        stage: "uploading",
        current: state.receivedBytes,
        total: state.totalBytes,
      });
      this.armIdleTimer(id);
      return state;
    } catch (error) {
      if (
        error instanceof BackupImportUploadError ||
        error instanceof LocalBackupImportJobError
      ) {
        this.armIdleTimer(id);
        throw error;
      }
      await this.abortActive(id);
      this.settleFailure(id, error);
      throw error;
    }
  }

  private isTerminalImportStatus(status: string): boolean {
    return status === "restoring" || status === "complete" || status === "error";
  }

  private async finalizeUploadOnce(
    id: string,
    options: Pick<ImportOptions, "sourceClientId"> = {},
  ): Promise<LocalBackupImportJobCompletion> {
    if (!this.uploads) {
      throw new Error("Chunked local backup uploads are not configured");
    }

    const initialStatus = this.jobs.progress(id).status;
    if (this.isTerminalImportStatus(initialStatus)) {
      return await this.jobs.wait(id);
    }

    try {
      await this.uploads.finalize(id);
    } catch (error) {
      if (
        error instanceof BackupImportUploadError &&
        error.code === "upload_finalized" &&
        this.isTerminalImportStatus(this.jobs.progress(id).status)
      ) {
        return await this.jobs.wait(id);
      }
      this.armIdleTimer(id);
      throw error;
    }
    this.markRestoring(id);
    try {
      return await this.completeActive(id, options.sourceClientId);
    } finally {
      await this.uploads.cleanup(id).catch(() => {});
    }
  }

  /**
   * Deduplicates and runs finalization for a completed chunked upload.
   * 완료된 청크 업로드의 최종화를 중복 방지해 실행.
   */
  async finalizeUpload(
    id: string,
    options: Pick<ImportOptions, "sourceClientId"> = {},
  ): Promise<LocalBackupImportJobCompletion> {
    this.clearIdleTimer(id);
    const existing = this.finalizations.get(id);
    if (existing) return await existing;
    const operation = this.finalizeUploadOnce(id, options);
    this.finalizations.set(id, operation);
    try {
      return await operation;
    } finally {
      if (this.finalizations.get(id) === operation) {
        this.finalizations.delete(id);
      }
    }
  }

  /**
   * Cancels a pending or active import and removes its scratch state.
   * 대기·활성 가져오기 취소 및 임시 상태 제거.
   */
  async cancel(id: string): Promise<void> {
    this.clearIdleTimer(id);
    await this.uploads?.cleanup(id).catch(() => {});
    const active = await this.active.get(id)?.catch(() => null);
    if (active?.isFinalizing()) {
      await this.jobs.wait(id).catch(() => {});
      this.jobs.remove(id);
      return;
    }
    await this.abortActive(id);
    await this.staging.cleanup(id).catch(() => {});
    this.jobs.remove(id);
  }
}
