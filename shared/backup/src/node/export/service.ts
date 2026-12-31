import type {
  LocalBackupExportJobCompletion,
  LocalBackupExportJobProgress,
  LocalBackupMode,
  LocalBackupProgress,
} from "../../protocol/api.ts";
import { LOCAL_BACKUP_DATABASE_STREAM_MAX_FRAGMENT_RECORDS } from "../databaseStreamStore.ts";
import {
  LocalBackupExportJobStore,
  type LocalBackupExportJob,
} from "./jobStore.ts";

export const LOCAL_BACKUP_EXPORT_DEFAULT_PAGE_SIZE = 128;
export const LOCAL_BACKUP_EXPORT_DEFAULT_FRAGMENT_RECORDS = 128;
export const LOCAL_BACKUP_EXPORT_MAX_PAGE_SIZE = 500;

export interface LocalBackupExportServiceCreateInput {
  mode?: string;
  pageSize?: string | number;
  fragmentRecords?: string | number;
}

export interface LocalBackupExportAdapter<TContext = undefined> {
  stream(
    job: LocalBackupExportJob,
    context: TContext,
    onProgress: (progress: LocalBackupProgress) => void,
  ): Promise<void>;
}

function normalizeInteger(
  value: string | number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(min, Math.min(max, Math.round(numeric)));
}

function normalizeMode(value: string | undefined): LocalBackupMode {
  return value === "compatible" || value === "partial" ? value : "native";
}

export class LocalBackupExportService<TContext = undefined> {
  readonly jobs: LocalBackupExportJobStore;
  private readonly adapter: LocalBackupExportAdapter<TContext>;
  constructor(
    jobs: LocalBackupExportJobStore,
    adapter: LocalBackupExportAdapter<TContext>,
  ) {
    this.jobs = jobs;
    this.adapter = adapter;
  }

  createJob(input: LocalBackupExportServiceCreateInput = {}): { id: string } {
    const job = this.jobs.create({
      mode: normalizeMode(input.mode),
      streamOptions: {
        pageSize: normalizeInteger(
          input.pageSize,
          LOCAL_BACKUP_EXPORT_DEFAULT_PAGE_SIZE,
          1,
          LOCAL_BACKUP_EXPORT_MAX_PAGE_SIZE,
        ),
        fragmentRecords: normalizeInteger(
          input.fragmentRecords,
          LOCAL_BACKUP_EXPORT_DEFAULT_FRAGMENT_RECORDS,
          1,
          LOCAL_BACKUP_DATABASE_STREAM_MAX_FRAGMENT_RECORDS,
        ),
      },
    });
    return { id: job.id };
  }

  progress(id: string): LocalBackupExportJobProgress {
    return this.jobs.progress(id);
  }

  async wait(id: string): Promise<LocalBackupExportJobCompletion> {
    return await this.jobs.wait(id);
  }

  async waitAndRemove(id: string): Promise<LocalBackupExportJobCompletion> {
    const result = await this.jobs.wait(id);
    this.jobs.remove(id);
    return result;
  }

  async stream(id: string, context: TContext): Promise<void> {
    const job = this.jobs.beginStreaming(id);
    try {
      await this.adapter.stream(job, context, (progress) => {
        this.jobs.updateProgress(id, progress);
      });
      this.jobs.updateProgress(id, {
        stage: "finalizing",
        current: 1,
        total: 1,
      });
      this.jobs.settle(id, "complete");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      try {
        this.jobs.settle(id, "error", message);
      } catch {
        // Settlement is best-effort; the original error is rethrown below.
      }
      throw error;
    }
  }
}
