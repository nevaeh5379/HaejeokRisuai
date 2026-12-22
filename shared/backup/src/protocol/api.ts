import { z } from "zod";
import type { JsonObject } from "../../../protocol/json.ts";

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

function parseNonNegativeSafeInteger(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    return null;
  }
  return value;
}

const nonNegativeSafeIntSchema = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER);

const EXPORT_JOB_STATUSES = [
  "pending",
  "streaming",
  "complete",
  "error",
] as const;

const localBackupProgressSchema = z.object({
  stage: z.enum(LOCAL_BACKUP_PROGRESS_STAGES),
  current: nonNegativeSafeIntSchema.optional(),
  total: nonNegativeSafeIntSchema.optional(),
});

const exportJobCompletionSchema = z.object({
  status: z.enum(EXPORT_JOB_STATUSES),
  error: z.string().nullable().optional(),
});

function parseExportJobStatus(
  value: unknown,
): LocalBackupExportJobStatus | null {
  if (typeof value !== "string") return null;
  const match = EXPORT_JOB_STATUSES.find((status) => status === value);
  return match ?? null;
}

function parseProgress(value: unknown): LocalBackupProgress | null {
  const parsed = localBackupProgressSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function validateLocalBackupDatabaseStreamSession(
  value: unknown,
): LocalBackupDatabaseStreamSession {
  const session = parseDatabaseStreamSession(value);
  if (session === null) {
    throw new BackupApiContractError(
      "The backup API returned an invalid database stream session.",
    );
  }
  return session;
}

interface SessionKeyFields {
  id: unknown;
  nextFragmentIndex: unknown;
  recordCount: unknown;
  createdAt: unknown;
  expiresAt: unknown;
}

function parseSessionKeys(value: unknown): SessionKeyFields | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  if (
    !("id" in value) ||
    !("nextFragmentIndex" in value) ||
    !("recordCount" in value) ||
    !("createdAt" in value) ||
    !("expiresAt" in value)
  ) {
    return null;
  }
  const { id, nextFragmentIndex, recordCount, createdAt, expiresAt } = value;
  return { id, nextFragmentIndex, recordCount, createdAt, expiresAt };
}

function parseSessionFields(
  fields: SessionKeyFields,
): LocalBackupDatabaseStreamSession | null {
  const { id, nextFragmentIndex, recordCount, createdAt, expiresAt } = fields;
  if (typeof id !== "string" || id.length === 0) return null;
  const next = parseNonNegativeSafeInteger(nextFragmentIndex);
  const count = parseNonNegativeSafeInteger(recordCount);
  const created = parseNonNegativeSafeInteger(createdAt);
  const expires = parseNonNegativeSafeInteger(expiresAt);
  if (next === null || next < 1) return null;
  if (count === null || created === null || expires === null) return null;
  return {
    id,
    nextFragmentIndex: next,
    recordCount: count,
    createdAt: created,
    expiresAt: expires,
  };
}

function parseDatabaseStreamSession(
  value: unknown,
): LocalBackupDatabaseStreamSession | null {
  const keys = parseSessionKeys(value);
  if (keys === null) return null;
  return parseSessionFields(keys);
}

export function validateLocalBackupDatabaseStreamFinalizeResult(
  value: unknown,
): LocalBackupDatabaseStreamFinalizeResult {
  const result = parseDatabaseStreamFinalizeResult(value);
  if (result === null) {
    throw new BackupApiContractError(
      "The backup API returned an invalid database stream finalize result.",
    );
  }
  return result;
}

interface FinalizeKeyFields {
  status: unknown;
  revision: unknown;
  revisionId: unknown;
  sourceRevision: unknown;
  recordCount: unknown;
}

function parseFinalizeKeys(value: unknown): FinalizeKeyFields | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  if (
    !("status" in value) ||
    !("revision" in value) ||
    !("revisionId" in value) ||
    !("sourceRevision" in value) ||
    !("recordCount" in value)
  ) {
    return null;
  }
  const { status, revision, revisionId, sourceRevision, recordCount } = value;
  return { status, revision, revisionId, sourceRevision, recordCount };
}

function parseFinalizeFields(
  fields: FinalizeKeyFields,
): LocalBackupDatabaseStreamFinalizeResult | null {
  if (fields.status !== "completed") return null;
  const { revision, revisionId, sourceRevision, recordCount } = fields;
  const revisionNum = parseNonNegativeSafeInteger(revision);
  const sourceNum = parseNonNegativeSafeInteger(sourceRevision);
  const count = parseNonNegativeSafeInteger(recordCount);
  if (revisionNum === null || sourceNum === null || count === null) {
    return null;
  }
  const revisionIdNum =
    typeof revisionId === "string"
      ? revisionId
      : parseNonNegativeSafeInteger(revisionId);
  if (revisionIdNum === null) return null;
  return {
    status: "completed",
    revision: revisionNum,
    revisionId: revisionIdNum,
    sourceRevision: sourceNum,
    recordCount: count,
  };
}

function parseDatabaseStreamFinalizeResult(
  value: unknown,
): LocalBackupDatabaseStreamFinalizeResult | null {
  const keys = parseFinalizeKeys(value);
  if (keys === null) return null;
  return parseFinalizeFields(keys);
}

export function validateLocalBackupExportJobCreated(
  value: unknown,
): LocalBackupExportJobCreated {
  const created = parseExportJobCreated(value);
  if (created === null) {
    throw new BackupApiContractError(
      "The backup API returned an invalid export job.",
    );
  }
  return created;
}

function parseExportJobCreated(
  value: unknown,
): LocalBackupExportJobCreated | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  if (!("id" in value)) return null;
  const { id } = value;
  if (typeof id !== "string" || id.length === 0) return null;
  return { id };
}

export function validateLocalBackupExportJobProgress(
  value: unknown,
): LocalBackupExportJobProgress {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    !("status" in value)
  ) {
    throw new BackupApiContractError(
      "The backup API returned an invalid export progress response.",
    );
  }
  const status = parseExportJobStatus(value.status);
  if (status === null) {
    throw new BackupApiContractError(
      "The backup API returned an invalid export progress response.",
    );
  }
  const rawProgress = "progress" in value ? value.progress : undefined;
  if (rawProgress === undefined) return { status };
  const progress = parseProgress(rawProgress);
  if (progress === null) {
    throw new BackupApiContractError(
      "The backup API returned invalid export progress data.",
    );
  }
  return { status, progress };
}

export function validateLocalBackupExportJobCompletion(
  value: unknown,
): LocalBackupExportJobCompletion {
  const completion = parseExportJobCompletion(value);
  if (completion === null) {
    throw new BackupApiContractError(
      "The backup API returned an invalid export completion response.",
    );
  }
  return completion;
}

function parseExportJobCompletion(
  value: unknown,
): LocalBackupExportJobCompletion | null {
  const parsed = exportJobCompletionSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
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

const LOCAL_BACKUP_IMPORT_STATUSES = [
  "pending",
  "uploading",
  "restoring",
  "complete",
  "error",
] as const;

const importProgressSchema = z.object({
  stage: z.enum(LOCAL_BACKUP_IMPORT_PROGRESS_STAGES),
  current: nonNegativeSafeIntSchema.optional(),
  total: nonNegativeSafeIntSchema.optional(),
  detail: z.string().optional(),
});

const importJobCompletionSchema = z.object({
  status: z.enum(LOCAL_BACKUP_IMPORT_STATUSES),
  error: z.string().nullable().optional(),
  revision: nonNegativeSafeIntSchema.optional(),
  recordCount: nonNegativeSafeIntSchema.optional(),
});

function parseImportJobStatus(
  value: unknown,
): LocalBackupImportJobStatus | null {
  if (typeof value !== "string") return null;
  const match = LOCAL_BACKUP_IMPORT_STATUSES.find((status) => status === value);
  return match ?? null;
}

function parseImportProgress(
  value: unknown,
): LocalBackupImportProgress | null {
  const parsed = importProgressSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function validateLocalBackupImportJobCreated(
  value: unknown,
): LocalBackupImportJobCreated {
  const created = parseImportJobCreated(value);
  if (created === null) {
    throw new BackupApiContractError(
      "The backup API returned an invalid import job.",
    );
  }
  return created;
}

function parseImportJobCreated(
  value: unknown,
): LocalBackupImportJobCreated | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  if (!("id" in value) || !("uploadToken" in value)) return null;
  const { id, uploadToken } = value;
  if (typeof id !== "string" || id.length === 0) return null;
  if (typeof uploadToken !== "string" || uploadToken.length === 0) return null;
  return { id, uploadToken };
}

export function validateLocalBackupImportUploadState(
  value: unknown,
): LocalBackupImportUploadState {
  const state = parseImportUploadState(value);
  if (state === null) {
    throw new BackupApiContractError(
      "The backup API returned an invalid import upload state.",
    );
  }
  return state;
}

interface UploadStateKeyFields {
  receivedBytes: unknown;
  totalBytes: unknown;
  complete: unknown;
}

function parseUploadStateKeys(
  value: unknown,
): UploadStateKeyFields | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  if (
    !("receivedBytes" in value) ||
    !("totalBytes" in value) ||
    !("complete" in value)
  ) {
    return null;
  }
  const { receivedBytes, totalBytes, complete } = value;
  return { receivedBytes, totalBytes, complete };
}

function parseUploadStateFields(
  fields: UploadStateKeyFields,
): LocalBackupImportUploadState | null {
  const { receivedBytes, totalBytes, complete } = fields;
  const received = parseNonNegativeSafeInteger(receivedBytes);
  const total = parseNonNegativeSafeInteger(totalBytes);
  if (received === null || total === null) return null;
  if (received > total || typeof complete !== "boolean") return null;
  if (complete !== (received === total)) return null;
  return { receivedBytes: received, totalBytes: total, complete };
}

function parseImportUploadState(
  value: unknown,
): LocalBackupImportUploadState | null {
  const keys = parseUploadStateKeys(value);
  if (keys === null) return null;
  return parseUploadStateFields(keys);
}

export function validateLocalBackupImportJobProgress(
  value: unknown,
): LocalBackupImportJobProgress {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    !("status" in value)
  ) {
    throw new BackupApiContractError(
      "The backup API returned an invalid import progress response.",
    );
  }
  const status = parseImportJobStatus(value.status);
  if (status === null) {
    throw new BackupApiContractError(
      "The backup API returned an invalid import progress response.",
    );
  }
  const rawProgress = "progress" in value ? value.progress : undefined;
  if (rawProgress === undefined) return { status };
  const progress = parseImportProgress(rawProgress);
  if (progress === null) {
    throw new BackupApiContractError(
      "The backup API returned invalid import progress data.",
    );
  }
  return { status, progress };
}

export function validateLocalBackupImportJobCompletion(
  value: unknown,
): LocalBackupImportJobCompletion {
  const completion = parseImportJobCompletion(value);
  if (completion === null) {
    throw new BackupApiContractError(
      "The backup API returned an invalid import completion response.",
    );
  }
  return completion;
}

function parseImportJobCompletion(
  value: unknown,
): LocalBackupImportJobCompletion | null {
  const parsed = importJobCompletionSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
