import type { JsonObject, JsonRecord } from "../../protocol/json.ts";

export type LocalBackupMode = "native" | "compatible" | "partial";

export const LOCAL_BACKUP_PROGRESS_STAGES = [
  "selectingDestination",
  "preparing",
  "database",
  "coldStorage",
  "assets",
  "inlays",
  "finalizing",
] as const;

export type LocalBackupProgressStage =
  (typeof LOCAL_BACKUP_PROGRESS_STAGES)[number];

export interface LocalBackupProgress {
  stage: LocalBackupProgressStage;
  current?: number;
  total?: number;
}

export interface LocalBackupDatabaseStreamSession {
  id: string;
  nextFragmentIndex: number;
  recordCount: number;
  createdAt: number;
  expiresAt: number;
}

export interface LocalBackupDatabaseStreamAppendInput {
  fragmentIndex: number;
  records: JsonObject[];
  fragmentComplete: boolean;
}

export interface LocalBackupDatabaseStreamFinalizeResult {
  status: "completed";
  revision: number;
  revisionId: number | string;
  sourceRevision: number;
  recordCount: number;
}

export interface LocalBackupExportJobCreateInput {
  mode: LocalBackupMode;
  pageSize: number;
  fragmentRecords: number;
}

export interface LocalBackupExportJobCreated {
  id: string;
}

export type LocalBackupExportJobStatus =
  "pending" | "streaming" | "complete" | "error";

export interface LocalBackupExportJobProgress {
  status: LocalBackupExportJobStatus;
  progress?: LocalBackupProgress;
}

export interface LocalBackupExportJobCompletion {
  status: LocalBackupExportJobStatus;
  error?: string | null;
}

export class BackupApiContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackupApiContractError";
  }
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isJsonObject(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isExportJobStatus(
  value: unknown,
): value is LocalBackupExportJobStatus {
  return (
    value === "pending" ||
    value === "streaming" ||
    value === "complete" ||
    value === "error"
  );
}

const EXPORT_PROGRESS_STAGE_STRINGS: readonly string[] =
  LOCAL_BACKUP_PROGRESS_STAGES;

function isProgressStage(value: unknown): value is LocalBackupProgressStage {
  return (
    typeof value === "string" && EXPORT_PROGRESS_STAGE_STRINGS.includes(value)
  );
}

function isProgress(value: unknown): value is LocalBackupProgress {
  if (!isJsonObject(value)) return false;
  const { stage, current, total } = value;
  return (
    isProgressStage(stage) &&
    (current === undefined || isNonNegativeSafeInteger(current)) &&
    (total === undefined || isNonNegativeSafeInteger(total))
  );
}

export function validateLocalBackupDatabaseStreamSession(
  value: unknown,
): LocalBackupDatabaseStreamSession {
  if (!isJsonObject(value)) {
    throw new BackupApiContractError(
      "The backup API returned an invalid database stream session.",
    );
  }

  const { id, nextFragmentIndex, recordCount, createdAt, expiresAt } = value;
  if (
    typeof id !== "string" ||
    id.length === 0 ||
    !isNonNegativeSafeInteger(nextFragmentIndex) ||
    nextFragmentIndex < 1 ||
    !isNonNegativeSafeInteger(recordCount) ||
    !isNonNegativeSafeInteger(createdAt) ||
    !isNonNegativeSafeInteger(expiresAt)
  ) {
    throw new BackupApiContractError(
      "The backup API returned an invalid database stream session.",
    );
  }

  return { id, nextFragmentIndex, recordCount, createdAt, expiresAt };
}

export function validateLocalBackupDatabaseStreamFinalizeResult(
  value: unknown,
): LocalBackupDatabaseStreamFinalizeResult {
  if (!isJsonObject(value) || value.status !== "completed") {
    throw new BackupApiContractError(
      "The backup API returned an invalid database stream finalize result.",
    );
  }

  const { revision, revisionId, sourceRevision, recordCount } = value;
  if (
    !isNonNegativeSafeInteger(revision) ||
    !(typeof revisionId === "string" || isNonNegativeSafeInteger(revisionId)) ||
    !isNonNegativeSafeInteger(sourceRevision) ||
    !isNonNegativeSafeInteger(recordCount)
  ) {
    throw new BackupApiContractError(
      "The backup API returned an invalid database stream finalize result.",
    );
  }

  return {
    status: "completed",
    revision,
    revisionId,
    sourceRevision,
    recordCount,
  };
}

export function validateLocalBackupExportJobCreated(
  value: unknown,
): LocalBackupExportJobCreated {
  if (
    !isJsonObject(value) ||
    typeof value.id !== "string" ||
    value.id.length === 0
  ) {
    throw new BackupApiContractError(
      "The backup API returned an invalid export job.",
    );
  }

  return { id: value.id };
}

export function validateLocalBackupExportJobProgress(
  value: unknown,
): LocalBackupExportJobProgress {
  if (!isJsonObject(value) || !isExportJobStatus(value.status)) {
    throw new BackupApiContractError(
      "The backup API returned an invalid export progress response.",
    );
  }

  const progress = value.progress;
  if (progress !== undefined && !isProgress(progress)) {
    throw new BackupApiContractError(
      "The backup API returned invalid export progress data.",
    );
  }

  return { status: value.status, progress };
}

export function validateLocalBackupExportJobCompletion(
  value: unknown,
): LocalBackupExportJobCompletion {
  if (
    !isJsonObject(value) ||
    !isExportJobStatus(value.status) ||
    !(value.error === undefined || value.error === null || typeof value.error === "string")
  ) {
    throw new BackupApiContractError(
      "The backup API returned an invalid export completion response.",
    );
  }

  return { status: value.status, error: value.error };
}

export type LocalBackupImportJobStatus =
  "pending" | "uploading" | "restoring" | "complete" | "error";

export const LOCAL_BACKUP_IMPORT_PROGRESS_STAGES = [
  "uploading",
  "reading",
  "database",
  "coldStorage",
  "assets",
  "inlays",
  "finalizing",
] as const;

export type LocalBackupImportProgressStage =
  (typeof LOCAL_BACKUP_IMPORT_PROGRESS_STAGES)[number];

export interface LocalBackupImportProgress {
  stage: LocalBackupImportProgressStage;
  current?: number;
  total?: number;
  detail?: string;
}

export interface LocalBackupImportJobCreated {
  id: string;
  uploadToken: string;
}

export interface LocalBackupImportUploadState {
  receivedBytes: number;
  totalBytes: number;
  complete: boolean;
}

export interface LocalBackupImportJobProgress {
  status: LocalBackupImportJobStatus;
  progress?: LocalBackupImportProgress;
}

export interface LocalBackupImportJobCompletion {
  status: LocalBackupImportJobStatus;
  error?: string | null;
  revision?: number;
  recordCount?: number;
}

const LOCAL_BACKUP_IMPORT_STATUSES: LocalBackupImportJobStatus[] = [
  "pending",
  "uploading",
  "restoring",
  "complete",
  "error",
];

const IMPORT_STATUS_STRINGS: readonly string[] = LOCAL_BACKUP_IMPORT_STATUSES;

const IMPORT_PROGRESS_STAGE_STRINGS: readonly string[] =
  LOCAL_BACKUP_IMPORT_PROGRESS_STAGES;

function isImportJobStatus(value: unknown): value is LocalBackupImportJobStatus {
  return typeof value === "string" && IMPORT_STATUS_STRINGS.includes(value);
}

function isImportProgressStage(
  value: unknown,
): value is LocalBackupImportProgressStage {
  return (
    typeof value === "string" && IMPORT_PROGRESS_STAGE_STRINGS.includes(value)
  );
}

function isImportProgress(value: unknown): value is LocalBackupImportProgress {
  if (!isJsonObject(value)) return false;
  const { stage, current, total, detail } = value;
  return (
    isImportProgressStage(stage) &&
    (current === undefined || isNonNegativeSafeInteger(current)) &&
    (total === undefined || isNonNegativeSafeInteger(total)) &&
    (detail === undefined || typeof detail === "string")
  );
}

export function validateLocalBackupImportJobCreated(
  value: unknown,
): LocalBackupImportJobCreated {
  if (
    !isJsonObject(value) ||
    typeof value.id !== "string" ||
    value.id.length === 0 ||
    typeof value.uploadToken !== "string" ||
    value.uploadToken.length === 0
  ) {
    throw new BackupApiContractError(
      "The backup API returned an invalid import job.",
    );
  }

  return { id: value.id, uploadToken: value.uploadToken };
}

export function validateLocalBackupImportUploadState(
  value: unknown,
): LocalBackupImportUploadState {
  if (!isJsonObject(value)) {
    throw new BackupApiContractError(
      "The backup API returned an invalid import upload state.",
    );
  }

  const { receivedBytes, totalBytes, complete } = value;
  if (
    !isNonNegativeSafeInteger(receivedBytes) ||
    !isNonNegativeSafeInteger(totalBytes) ||
    receivedBytes > totalBytes ||
    typeof complete !== "boolean" ||
    complete !== (receivedBytes === totalBytes)
  ) {
    throw new BackupApiContractError(
      "The backup API returned an invalid import upload state.",
    );
  }

  return { receivedBytes, totalBytes, complete };
}

export function validateLocalBackupImportJobProgress(
  value: unknown,
): LocalBackupImportJobProgress {
  if (!isJsonObject(value) || !isImportJobStatus(value.status)) {
    throw new BackupApiContractError(
      "The backup API returned an invalid import progress response.",
    );
  }

  const progress = value.progress;
  if (progress !== undefined && !isImportProgress(progress)) {
    throw new BackupApiContractError(
      "The backup API returned invalid import progress data.",
    );
  }

  return { status: value.status, progress };
}

export function validateLocalBackupImportJobCompletion(
  value: unknown,
): LocalBackupImportJobCompletion {
  if (
    !isJsonObject(value) ||
    !isImportJobStatus(value.status) ||
    !(value.error === undefined || value.error === null || typeof value.error === "string") ||
    !(value.revision === undefined || isNonNegativeSafeInteger(value.revision)) ||
    !(value.recordCount === undefined || isNonNegativeSafeInteger(value.recordCount))
  ) {
    throw new BackupApiContractError(
      "The backup API returned an invalid import completion response.",
    );
  }

  return {
    status: value.status,
    error: value.error,
    revision: value.revision,
    recordCount: value.recordCount,
  };
}
