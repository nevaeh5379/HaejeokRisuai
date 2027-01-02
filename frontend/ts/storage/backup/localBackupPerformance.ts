import { MAX_FRAGMENT_RECORDS } from "@risuai/backup-core/stream/databaseBackup";

export const LOCAL_BACKUP_PERFORMANCE_LIMITS = {
  databasePageRecords: { min: 1, max: 500 },
  // Never exceeds the streamed-fragment format bound owned by backup-core.
  fragmentRecords: {
    min: 1,
    max: MAX_FRAGMENT_RECORDS,
  },
  writerBufferKiB: { min: 256, max: 16 * 1024 },
  progressUpdateMs: { min: 50, max: 2_000 },
} as const;

export const DEFAULT_LOCAL_BACKUP_PERFORMANCE = {
  databasePageRecords: 128,
  fragmentRecords: 128,
  writerBufferKiB: 1024,
  progressUpdateMs: 200,
} as const;

export interface LocalBackupPerformanceSettings {
  databasePageRecords: number;
  fragmentRecords: number;
  writerBufferKiB: number;
  progressUpdateMs: number;
}

export interface LocalBackupPerformanceInput {
  localBackupDatabasePageRecords?: number;
  localBackupFragmentRecords?: number;
  localBackupWriterBufferKiB?: number;
  localBackupProgressUpdateMs?: number;
}

function boundedInteger(
  value: number | undefined,
  fallback: number,
  limits: { readonly min: number; readonly max: number },
): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(limits.min, Math.min(limits.max, Math.round(value)));
}

export function normalizeLocalBackupPerformance(
  input: LocalBackupPerformanceInput,
): LocalBackupPerformanceSettings {
  return {
    databasePageRecords: boundedInteger(
      input.localBackupDatabasePageRecords,
      DEFAULT_LOCAL_BACKUP_PERFORMANCE.databasePageRecords,
      LOCAL_BACKUP_PERFORMANCE_LIMITS.databasePageRecords,
    ),
    fragmentRecords: boundedInteger(
      input.localBackupFragmentRecords,
      DEFAULT_LOCAL_BACKUP_PERFORMANCE.fragmentRecords,
      LOCAL_BACKUP_PERFORMANCE_LIMITS.fragmentRecords,
    ),
    writerBufferKiB: boundedInteger(
      input.localBackupWriterBufferKiB,
      DEFAULT_LOCAL_BACKUP_PERFORMANCE.writerBufferKiB,
      LOCAL_BACKUP_PERFORMANCE_LIMITS.writerBufferKiB,
    ),
    progressUpdateMs: boundedInteger(
      input.localBackupProgressUpdateMs,
      DEFAULT_LOCAL_BACKUP_PERFORMANCE.progressUpdateMs,
      LOCAL_BACKUP_PERFORMANCE_LIMITS.progressUpdateMs,
    ),
  };
}

export function applyLocalBackupPerformanceDefaults(
  input: LocalBackupPerformanceInput,
): LocalBackupPerformanceSettings {
  const normalized = normalizeLocalBackupPerformance(input);
  input.localBackupDatabasePageRecords = normalized.databasePageRecords;
  input.localBackupFragmentRecords = normalized.fragmentRecords;
  input.localBackupWriterBufferKiB = normalized.writerBufferKiB;
  input.localBackupProgressUpdateMs = normalized.progressUpdateMs;
  return normalized;
}
