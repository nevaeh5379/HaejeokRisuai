import { z } from "zod";
import {
  nonNegativeSafeIntegerSchema,
  positiveSafeIntegerSchema,
} from "../../../protocol/domain/primitives.ts";
import type { StorageSyncSqlRecord } from "../../../protocol/domain/storageSyncSqlRecord.ts";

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

const nonNegativeSafeIntSchema = nonNegativeSafeIntegerSchema;

const positiveSafeIntSchema = positiveSafeIntegerSchema;

const EXPORT_JOB_STATUSES = [
  "pending",
  "streaming",
  "complete",
  "error",
] as const;

export type LocalBackupExportJobStatus = (typeof EXPORT_JOB_STATUSES)[number];

export const localBackupProgressSchema = z.strictObject({
  stage: z.enum(LOCAL_BACKUP_PROGRESS_STAGES),
  current: nonNegativeSafeIntSchema.optional(),
  total: nonNegativeSafeIntSchema.optional(),
});
export type LocalBackupProgress = z.infer<typeof localBackupProgressSchema>;

export const localBackupDatabaseStreamSessionSchema = z.object({
  id: z.string().min(1),
  nextFragmentIndex: positiveSafeIntSchema,
  recordCount: nonNegativeSafeIntSchema,
  createdAt: nonNegativeSafeIntSchema,
  expiresAt: nonNegativeSafeIntSchema,
});
export type LocalBackupDatabaseStreamSession = z.infer<
  typeof localBackupDatabaseStreamSessionSchema
>;

export interface LocalBackupDatabaseStreamAppendInput {
  fragmentIndex: number;
  records: StorageSyncSqlRecord[];
  fragmentComplete: boolean;
}

export const localBackupDatabaseStreamFinalizeResultSchema = z.object({
  status: z.literal("completed"),
  revision: nonNegativeSafeIntSchema,
  revisionId: z.union([z.string(), nonNegativeSafeIntSchema]),
  sourceRevision: nonNegativeSafeIntSchema,
  recordCount: nonNegativeSafeIntSchema,
});
export type LocalBackupDatabaseStreamFinalizeResult = z.infer<
  typeof localBackupDatabaseStreamFinalizeResultSchema
>;

export interface LocalBackupExportJobCreateInput {
  mode: LocalBackupMode;
  pageSize: number;
  fragmentRecords: number;
}

export const localBackupExportJobCreatedSchema = z.object({
  id: z.string().min(1),
});
export type LocalBackupExportJobCreated = z.infer<
  typeof localBackupExportJobCreatedSchema
>;

export const localBackupExportJobProgressSchema = z.object({
  status: z.enum(EXPORT_JOB_STATUSES),
  progress: localBackupProgressSchema.optional(),
});
export type LocalBackupExportJobProgress = z.infer<
  typeof localBackupExportJobProgressSchema
>;

export const localBackupExportJobCompletionSchema = z.strictObject({
  status: z.enum(EXPORT_JOB_STATUSES),
  error: z.string().nullable().optional(),
});
export type LocalBackupExportJobCompletion = z.infer<
  typeof localBackupExportJobCompletionSchema
>;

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

const LOCAL_BACKUP_IMPORT_STATUSES = [
  "pending",
  "uploading",
  "restoring",
  "complete",
  "error",
] as const;

export type LocalBackupImportJobStatus =
  (typeof LOCAL_BACKUP_IMPORT_STATUSES)[number];

export const localBackupImportProgressSchema = z.strictObject({
  stage: z.enum(LOCAL_BACKUP_IMPORT_PROGRESS_STAGES),
  current: nonNegativeSafeIntSchema.optional(),
  total: nonNegativeSafeIntSchema.optional(),
  detail: z.string().optional(),
});
export type LocalBackupImportProgress = z.infer<
  typeof localBackupImportProgressSchema
>;

export const localBackupImportJobCreatedSchema = z.object({
  id: z.string().min(1),
  uploadToken: z.string().min(1),
});
export type LocalBackupImportJobCreated = z.infer<
  typeof localBackupImportJobCreatedSchema
>;

export const localBackupImportUploadStateSchema = z
  .object({
    receivedBytes: nonNegativeSafeIntSchema,
    totalBytes: nonNegativeSafeIntSchema,
    complete: z.boolean(),
  })
  .refine(
    (data) =>
      data.receivedBytes <= data.totalBytes &&
      data.complete === (data.receivedBytes === data.totalBytes),
    { message: "Invalid import upload state bounds" },
  );
export type LocalBackupImportUploadState = z.infer<
  typeof localBackupImportUploadStateSchema
>;

export const localBackupImportJobProgressSchema = z.object({
  status: z.enum(LOCAL_BACKUP_IMPORT_STATUSES),
  progress: localBackupImportProgressSchema.optional(),
});
export type LocalBackupImportJobProgress = z.infer<
  typeof localBackupImportJobProgressSchema
>;

export const localBackupImportJobCompletionSchema = z.strictObject({
  status: z.enum(LOCAL_BACKUP_IMPORT_STATUSES),
  error: z.string().nullable().optional(),
  revision: nonNegativeSafeIntSchema.optional(),
  recordCount: nonNegativeSafeIntSchema.optional(),
});
export type LocalBackupImportJobCompletion = z.infer<
  typeof localBackupImportJobCompletionSchema
>;

/**
 * Error raised when a backup API response fails contract validation.
 * 백업 API 응답이 계약 검증에 실패했을 때 발생하는 오류.
 */
export class BackupApiContractError extends Error {
  /**
   * Creates a contract validation error with the given message.
   * 지정된 메시지로 계약 검증 오류를 생성한다.
   *
   * @param message - Human-readable error message. 사람이 읽을 수 있는 오류 메시지.
   */
  constructor(message: string) {
    super(message);
    this.name = "BackupApiContractError";
  }
}

/**
 * Parses an untrusted backup API payload with a Zod schema and throws
 * {@link BackupApiContractError} on failure.
 * 신뢰할 수 없는 백업 API 페이로드를 Zod 스키마로 검증하고 실패 시
 * {@link BackupApiContractError}를 던진다.
 *
 * @param schema - Concrete Zod schema for the response. 응답용 구체 Zod 스키마.
 * @param value - Untrusted decoded HTTP JSON value. 신뢰할 수 없는 디코딩된 HTTP JSON 값.
 * @param errorMessage - Error message used when validation fails. 검증 실패 시 사용할 오류 메시지.
 * @returns Validated payload. 검증된 페이로드.
 */
function parseContract<T>(
  schema: z.ZodType<T>,
  value: unknown,
  errorMessage: string,
): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new BackupApiContractError(errorMessage);
  return parsed.data;
}

/**
 * Validates a database stream session payload from the backup API.
 * 백업 API가 반환한 데이터베이스 스트림 세션 응답을 검증한다.
 *
 * @param value - Decoded HTTP JSON payload. 디코딩된 HTTP JSON 응답.
 * @returns Validated database stream session. 검증된 데이터베이스 스트림 세션.
 */
export function validateLocalBackupDatabaseStreamSession(
  value: unknown,
): LocalBackupDatabaseStreamSession {
  return parseContract(
    localBackupDatabaseStreamSessionSchema,
    value,
    "The backup API returned an invalid database stream session.",
  );
}

/**
 * Validates a database stream finalize payload from the backup API.
 * 백업 API가 반환한 데이터베이스 스트림 완료 응답을 검증한다.
 *
 * @param value - Decoded HTTP JSON payload. 디코딩된 HTTP JSON 응답.
 * @returns Validated finalize result. 검증된 스트림 완료 결과.
 */
export function validateLocalBackupDatabaseStreamFinalizeResult(
  value: unknown,
): LocalBackupDatabaseStreamFinalizeResult {
  return parseContract(
    localBackupDatabaseStreamFinalizeResultSchema,
    value,
    "The backup API returned an invalid database stream finalize result.",
  );
}

/**
 * Validates an export job creation response from the backup API.
 * 백업 API가 반환한 내보내기 작업 생성 응답을 검증한다.
 *
 * @param value - Decoded HTTP JSON payload. 디코딩된 HTTP JSON 응답.
 * @returns Validated export job creation payload. 검증된 내보내기 작업 생성 응답.
 */
export function validateLocalBackupExportJobCreated(
  value: unknown,
): LocalBackupExportJobCreated {
  return parseContract(
    localBackupExportJobCreatedSchema,
    value,
    "The backup API returned an invalid export job.",
  );
}

/**
 * Validates an export job progress response from the backup API.
 * 백업 API가 반환한 내보내기 작업 진행률 응답을 검증한다.
 *
 * @param value - Decoded HTTP JSON payload. 디코딩된 HTTP JSON 응답.
 * @returns Validated export job progress payload. 검증된 내보내기 작업 진행률 응답.
 */
export function validateLocalBackupExportJobProgress(
  value: unknown,
): LocalBackupExportJobProgress {
  return parseContract(
    localBackupExportJobProgressSchema,
    value,
    "The backup API returned an invalid export progress response.",
  );
}

/**
 * Validates an export job completion response from the backup API.
 * 백업 API가 반환한 내보내기 작업 완료 응답을 검증한다.
 *
 * @param value - Decoded HTTP JSON payload. 디코딩된 HTTP JSON 응답.
 * @returns Validated export job completion payload. 검증된 내보내기 작업 완료 응답.
 */
export function validateLocalBackupExportJobCompletion(
  value: unknown,
): LocalBackupExportJobCompletion {
  return parseContract(
    localBackupExportJobCompletionSchema,
    value,
    "The backup API returned an invalid export completion response.",
  );
}

/**
 * Validates an import job creation response from the backup API.
 * 백업 API가 반환한 가져오기 작업 생성 응답을 검증한다.
 *
 * @param value - Decoded HTTP JSON payload. 디코딩된 HTTP JSON 응답.
 * @returns Validated import job creation payload. 검증된 가져오기 작업 생성 응답.
 */
export function validateLocalBackupImportJobCreated(
  value: unknown,
): LocalBackupImportJobCreated {
  return parseContract(
    localBackupImportJobCreatedSchema,
    value,
    "The backup API returned an invalid import job.",
  );
}

/**
 * Validates an import upload state response from the backup API.
 * 백업 API가 반환한 가져오기 업로드 상태 응답을 검증한다.
 *
 * @param value - Decoded HTTP JSON payload. 디코딩된 HTTP JSON 응답.
 * @returns Validated import upload state payload. 검증된 가져오기 업로드 상태 응답.
 */
export function validateLocalBackupImportUploadState(
  value: unknown,
): LocalBackupImportUploadState {
  return parseContract(
    localBackupImportUploadStateSchema,
    value,
    "The backup API returned an invalid import upload state.",
  );
}

/**
 * Validates an import job progress response from the backup API.
 * 백업 API가 반환한 가져오기 작업 진행률 응답을 검증한다.
 *
 * @param value - Decoded HTTP JSON payload. 디코딩된 HTTP JSON 응답.
 * @returns Validated import job progress payload. 검증된 가져오기 작업 진행률 응답.
 */
export function validateLocalBackupImportJobProgress(
  value: unknown,
): LocalBackupImportJobProgress {
  return parseContract(
    localBackupImportJobProgressSchema,
    value,
    "The backup API returned an invalid import progress response.",
  );
}

/**
 * Validates an import job completion response from the backup API.
 * 백업 API가 반환한 가져오기 작업 완료 응답을 검증한다.
 *
 * @param value - Decoded HTTP JSON payload. 디코딩된 HTTP JSON 응답.
 * @returns Validated import job completion payload. 검증된 가져오기 작업 완료 응답.
 */
export function validateLocalBackupImportJobCompletion(
  value: unknown,
): LocalBackupImportJobCompletion {
  return parseContract(
    localBackupImportJobCompletionSchema,
    value,
    "The backup API returned an invalid import completion response.",
  );
}
