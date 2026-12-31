import { z } from "zod";
import {
  describeBoundaryError,
  onBoundaryError,
  readBoundaryErrorCode,
  readBoundaryErrorStatus,
  toBoundaryError,
} from "../../../../shared/protocol/boundaries/error.ts";
import { LocalBackupDatabaseStreamError } from "../../../../shared/backup/src/node/databaseStreamStore.ts";
import { LocalBackupExportJobError } from "../../../../shared/backup/src/node/export/jobStore.ts";
import { LocalBackupImportJobError } from "../../../../shared/backup/src/node/import/jobStore.ts";
import { BackupImportStagingError } from "../../../../shared/backup/src/node/import/stagingStore.ts";
import { BackupImportUploadError } from "../../../../shared/backup/src/node/import/uploadStore.ts";
import { BackupImportPlanError } from "../../../../shared/backup/src/node/import/plan.ts";
import type { ServerError } from "../serverTypes.ts";

export {
  describeBoundaryError,
  onBoundaryError,
  readBoundaryErrorCode,
  readBoundaryErrorStatus,
  toBoundaryError,
};

/**
 * Matches an error-like object carrying a non-empty string `message`.
 * 비어 있지 않은 문자열 `message`를 가진 오류 유사 객체 스키마.
 */
export const errorWithMessageSchema = z.object({
  message: z.string().min(1),
});

/**
 * Matches an error-like object carrying a string `code`.
 * 문자열 `code`를 가진 오류 유사 객체 스키마.
 */
export const errorWithCodeSchema = z.object({
  code: z.string(),
});

/**
 * Matches an error-like object carrying a safe integer `revision`.
 * 안전한 정수 `revision`을 가진 오류 유사 객체 스키마.
 */
export const errorWithRevisionSchema = z.object({
  revision: z.number().int().safe(),
});

/**
 * Matches an error-like object carrying a safe integer `currentRevision`.
 * 안전한 정수 `currentRevision`을 가진 오류 유사 객체 스키마.
 */
export const errorWithCurrentRevisionSchema = z.object({
  currentRevision: z.number().int().safe(),
});

const serviceErrorSchema = z.strictObject({
  $metadata: z.strictObject({
    httpStatusCode: z.number(),
  }),
});

const pushErrorSchema = z.strictObject({
  code: z.string().optional(),
  statusCode: z.number().optional(),
});

const diagnosticErrorSchema = z.strictObject({
  code: z.union([z.string(), z.number()]).optional(),
  errno: z.union([z.number(), z.string()]).optional(),
  syscall: z.string().optional(),
  address: z.string().optional(),
  port: z.union([z.number(), z.string()]).optional(),
  message: z.string().optional(),
});

/**
 * Parsed diagnostic fields extracted from a thrown error.
 * 던져진 오류에서 추출한 진단 필드.
 */
export type DiagnosticErrorFields = z.infer<typeof diagnosticErrorSchema>;

const SWALLOWED_SOCKET_ERROR_CODES = new Set([
  "EPIPE",
  "ECONNRESET",
  "ECONNABORTED",
]);

const FRIENDLY_ERROR_MESSAGES: Record<string, string> = {
  InvalidAccessKeyId:
    "S3 asset storage authentication failed: the access key ID is not valid (InvalidAccessKeyId). Check the S3 access key configuration.",
  InvalidClientTokenId:
    "S3 asset storage authentication failed: the access key ID is not valid (InvalidClientTokenId). Check the S3 access key configuration.",
  SignatureDoesNotMatch:
    "S3 asset storage authentication failed: the access key ID is not valid (SignatureDoesNotMatch). Check the S3 secret key configuration.",
  AccessDenied:
    "S3 access denied (AccessDenied). Check the bucket permissions for this key.",
  NoSuchBucket: "The specified bucket does not exist (NoSuchBucket).",
  BucketAlreadyExists:
    "The specified bucket already exists (BucketAlreadyExists).",
  ENOENT: "File or directory not found (ENOENT).",
  ENOSPC: "Server disk is full (ENOSPC).",
  EACCES: "File permission denied (EACCES).",
  EPERM: "Operation not permitted (EPERM).",
  EMFILE: "Too many open files (EMFILE).",
  ENFILE: "Too many open files system-wide (ENFILE).",
  EROFS: "Read-only filesystem (EROFS).",
  EISDIR: "Path is a directory (EISDIR).",
  ECONNREFUSED: "Connection to the remote service was refused (ECONNREFUSED).",
  ECONNRESET: "Connection to the remote service was reset (ECONNRESET).",
  ETIMEDOUT: "Connection to the remote service timed out (ETIMEDOUT).",
  EAI_AGAIN: "DNS lookup failed (EAI_AGAIN).",
  TimeoutError: "Request timed out (TimeoutError).",
  ERR_STREAM_PREMATURE_CLOSE: "The stream closed before the request completed.",
};

/**
 * Status code and JSON body mapped from a failed request.
 * 실패한 요청이 매핑되는 상태 코드와 JSON 본문.
 */
export interface MappedServerError {
  status: number;
  body: { error: string; code?: string };
}

/**
 * Narrows a thrown value into the server error shape while preserving vendor
 * fields (`code`, `status`, `revision`).
 * 예외 값을 서버 오류 형태로 좁히며 벤더 필드(`code`, `status`, `revision`)를 유지한다.
 *
 * @param error - Thrown value. 발생한 예외 값.
 * @returns Original Error instance, or a wrapping Error. Error이면 그대로, 아니면 감싼 Error.
 */
export function toServerError(error: unknown): ServerError {
  if (error instanceof Error) return error;
  return new Error(typeof error === "string" ? error : "Unknown error");
}

/**
 * Converts a thrown value into an Error instance.
 * 던져진 값을 Error 인스턴스로 변환한다.
 *
 * @param err - Thrown value. 발생한 예외 값.
 * @returns Error instance. Error 인스턴스.
 */
export function asError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

/**
 * Converts a caught value into an Error instance preserving the original as `cause`.
 * 캐치된 값을 원래 값을 `cause`로 유지하는 Error 인스턴스로 변환한다.
 *
 * @param error - Caught value. 캐치된 값.
 * @returns Error instance. Error 인스턴스.
 */
export function toRethrowableError(error: unknown): Error {
  if (error instanceof Error) return error;
  return new Error(String(error), { cause: error });
}

/**
 * Reads the message of a thrown value.
 * 던져진 값의 메시지를 읽는다.
 *
 * @param err - Thrown value. 발생한 예외 값.
 * @returns Message text. 메시지 문자열.
 */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Reads the name of a thrown value.
 * 던져진 값의 이름을 읽는다.
 *
 * @param err - Thrown value. 발생한 예외 값.
 * @returns Error name text. 오류 이름 문자열.
 */
export function errorName(err: unknown): string {
  return err instanceof Error ? err.name : String(err);
}

/**
 * Reads the HTTP status code from an AWS SDK service error, if present.
 * AWS SDK 서비스 오류의 HTTP 상태 코드를 읽는다.
 *
 * @param err - Thrown value. 발생한 예외 값.
 * @returns HTTP status code or undefined. HTTP 상태 코드 또는 undefined.
 */
export function errorStatusCode(err: unknown): number | undefined {
  const parsed = serviceErrorSchema.safeParse(err);
  return parsed.success ? parsed.data.$metadata.httpStatusCode : undefined;
}

/**
 * Formats a thrown value as an error description string.
 * 던져진 값을 오류 설명 문자열로 포맷한다.
 *
 * @param error - Thrown value. 발생한 예외 값.
 * @returns Error description string. 오류 설명 문자열.
 */
export function describeThrownError(error: unknown): string {
  if (error instanceof Error) return error.message || String(error);
  return String(error);
}

/**
 * Reads the message property of an error-like object or returns a fallback.
 * 오류 유사 객체의 `message` 속성을 읽고 없으면 폴백을 반환한다.
 *
 * @param error - Thrown value. 발생한 예외 값.
 * @param fallback - Fallback text when missing. 없을 때 반환할 대체 문자열.
 * @returns Extracted message or fallback. 추출한 메시지 또는 폴백.
 */
export function readErrorMessageOrFallback(
  error: unknown,
  fallback: string,
): string {
  const parsed = errorWithMessageSchema.safeParse(error);
  return parsed.success ? parsed.data.message : fallback;
}

/**
 * Reads a string `code` property from an error-like object or returns a fallback.
 * 오류 유사 객체의 문자열 `code` 속성을 읽고 없으면 폴백을 반환한다.
 *
 * @param error - Thrown value. 발생한 예외 값.
 * @param fallback - Fallback code when absent. 없을 때 반환할 대체 코드.
 * @returns Error code string. 오류 코드 문자열.
 */
export function readErrorCode(
  error: unknown,
  fallback = "storage_sync_error",
): string {
  const parsed = errorWithCodeSchema.safeParse(error);
  return parsed.success ? parsed.data.code : fallback;
}

/**
 * Reads an error `code` from an `Error` instance as a string, or returns empty string.
 * `Error` 인스턴스의 `code`를 문자열로 읽고 없으면 빈 문자열을 반환한다.
 *
 * @param error - Thrown value. 발생한 예외 값.
 * @returns Error code string or empty string. 오류 코드 문자열 또는 빈 문자열.
 */
export function readInstanceErrorCode(error: unknown): string {
  if (error instanceof Error && "code" in error) {
    return String(error.code);
  }
  return "";
}

/**
 * Checks whether a thrown error represents a transient socket error that can be swallowed.
 * 삼킬 수 있는 일시적 소켓 오류인지 확인한다.
 *
 * @param error - Thrown value. 발생한 예외 값.
 * @returns Whether the error code is in the swallowed socket set. 무시 대상 소켓 오류 여부.
 */
export function isSwallowedSocketError(error: unknown): boolean {
  return SWALLOWED_SOCKET_ERROR_CODES.has(readInstanceErrorCode(error));
}

/**
 * Checks whether a caught error carries the given Node error code.
 * 오류가 지정된 Node 오류 코드를 가지는지 확인한다.
 *
 * @param error - Thrown value. 발생한 예외 값.
 * @param code - Expected error code. 기대하는 오류 코드.
 * @returns Whether the code matches. 코드 일치 여부.
 */
export function hasErrorCode(error: unknown, code: string): boolean {
  const parsed = errorWithCodeSchema.safeParse(error);
  return parsed.success && parsed.data.code === code;
}

/**
 * Checks whether a commit failure carries a usable current revision.
 * 커밋 실패에 사용 가능한 현재 리비전이 있는지 확인한다.
 *
 * @param error - Thrown value. 발생한 예외 값.
 * @returns Whether the error carries a safe integer `currentRevision`. 안전한 정수 `currentRevision` 보유 여부.
 */
export function isRevisionConflict(error: unknown): boolean {
  return (
    error instanceof Error &&
    errorWithCurrentRevisionSchema.safeParse(error).success
  );
}

/**
 * Extracts a safe integer `revision` from a thrown conflict error, if present.
 * 충돌 오류에서 안전한 정수 `revision`을 추출한다.
 *
 * @param error - Thrown value. 발생한 예외 값.
 * @returns Revision number or undefined. 리비전 번호 또는 undefined.
 */
export function readErrorRevision(error: unknown): number | undefined {
  const parsed = errorWithRevisionSchema.safeParse(error);
  return parsed.success ? parsed.data.revision : undefined;
}

/**
 * Extracts a finalize `target_changed` error using a caller-supplied error factory.
 * 호출자가 제공한 팩토리로 finalize `target_changed` 오류를 생성한다.
 *
 * @param error - Caught error. 캐치된 오류.
 * @param makeError - Factory building the domain error. 도메인 오류 생성 팩토리.
 * @returns Wrapped target-changed error or null. 감싼 오류 또는 null.
 */
export function buildTargetChangedError<E extends Error>(
  error: unknown,
  makeError: (revision: number, cause: Error) => E,
): E | null {
  const revision = readErrorRevision(error);
  if (revision === undefined) return null;
  return makeError(revision, asError(error));
}

/**
 * Extracts known error properties from a Web Push error object.
 * Web Push 오류 객체에서 알려진 오류 속성을 추출한다.
 *
 * @param error - Thrown value. 발생한 예외 값.
 * @returns Parsed push error fields or null. 파싱된 푸시 오류 필드 또는 null.
 */
export function parsePushError(
  error: unknown,
): { code?: string; statusCode?: number } | null {
  const parsed = pushErrorSchema.safeParse(error);
  return parsed.success ? parsed.data : null;
}

/**
 * Converts a thrown value into a loggable `Error` or string.
 * 던져진 값을 로그 출력 가능한 `Error` 또는 문자열로 변환한다.
 *
 * @param value - Value to log. 로그에 남길 값.
 * @returns Error instance or string. Error 인스턴스 또는 문자열.
 */
export function toLoggableError(value: unknown): Error | string {
  return value instanceof Error ? value : String(value);
}

/**
 * Picks the first integer status candidate, falling back to 500.
 * 정수 상태 후보 중 첫 값을 고르며 없으면 500을 반환한다.
 */
function selectStatusCode(
  status: number | undefined,
  fallbackStatus: number | undefined,
): number {
  if (Number.isInteger(status)) return Number(status);
  if (Number.isInteger(fallbackStatus)) return Number(fallbackStatus);
  return 500;
}

/**
 * Finds the first friendly-error key among error name and vendor fields.
 * 오류 이름과 벤더 필드에서 첫 친숙한 오류 키를 찾는다.
 */
function firstFriendlyErrorKey(values: (string | undefined)[]): string {
  for (const value of values) {
    if (
      typeof value === "string" &&
      Object.hasOwn(FRIENDLY_ERROR_MESSAGES, value)
    ) {
      return value;
    }
  }
  return "";
}

/**
 * Maps a thrown value into the error response used by the root Hono app.
 * 예외 값을 루트 Hono 앱의 오류 응답으로 매핑한다.
 *
 * @param error - Thrown value. 발생한 예외 값.
 * @param context - Method and path for server-side logging. 서버 로그용 메서드 및 경로.
 * @returns Status code and JSON body for the client. 클라이언트용 상태 코드와 JSON 본문.
 */
export function mapServerError(
  error: unknown,
  context: { method?: string; path?: string },
): MappedServerError {
  const failure = toServerError(error);
  const statusCode = selectStatusCode(failure.status, failure.statusCode);
  const errorKey = firstFriendlyErrorKey([
    failure.name,
    failure.code,
    failure.type,
  ]);
  const rawMessage = failure.message || "Unknown error";
  const message = errorKey
    ? `${FRIENDLY_ERROR_MESSAGES[errorKey]} (${rawMessage})`
    : rawMessage;

  if (statusCode >= 500) {
    console.error(
      "[Server] Unhandled error on %s %s:",
      context.method,
      context.path,
      failure.stack,
    );
  }

  const body: { error: string; code?: string } = { error: message };
  if (errorKey !== "") body.code = errorKey;

  return { status: statusCode, body };
}

/**
 * Extracts diagnostic fields from a thrown error object.
 * 던져진 예외 객체에서 진단 필드를 추출한다.
 *
 * @param error - Thrown value. 발생한 예외 값.
 * @returns Parsed diagnostic fields or null. 파싱된 진단 필드 또는 null.
 */
export function parseDiagnosticError(
  error: unknown,
): DiagnosticErrorFields | null {
  const parsed = diagnosticErrorSchema.safeParse(error);
  return parsed.success ? parsed.data : null;
}

/**
 * Reads a diagnostic message from a thrown error value.
 * 던져진 예외 값에서 진단 메시지를 읽는다.
 *
 * @param error - Thrown value. 발생한 예외 값.
 * @returns Diagnostic message string. 진단 메시지 문자열.
 */
export function readDiagnosticErrorText(error: unknown): string {
  const message = parseDiagnosticError(error)?.message;
  if (message) return message;
  if (error instanceof Error && error.message) return error.message;
  return error ? describeBoundaryError(error) : "Unknown error";
}

/**
 * Formats diagnostic fields from a thrown error using a text sanitizer.
 * 텍스트 정제 함수를 사용해 던져진 오류의 진단 필드를 포맷한다.
 *
 * @param error - Thrown value. 발생한 예외 값.
 * @param sanitize - Credential redaction callback. 자격 증명 마스킹 콜백.
 * @returns Formatted diagnostic string. 포맷된 진단 문자열.
 */
export function formatErrorDiagnostic(
  error: unknown,
  sanitize: (value: string | number | null | undefined) => string,
): string {
  const parsed = parseDiagnosticError(error);
  if (!parsed) return "";
  const entries = [
    ["code", parsed.code],
    ["errno", parsed.errno],
    ["syscall", parsed.syscall],
    ["address", parsed.address],
    ["port", parsed.port],
  ] as const;
  const fields: string[] = [];
  for (const [key, value] of entries) {
    if (value !== undefined && value !== "") {
      fields.push(`${key}=${sanitize(value)}`);
    }
  }
  return fields.join(", ");
}

/**
 * Returns a startup hint matched against a thrown error's code or message.
 * 던져진 오류의 코드 또는 메시지에 일치하는 시작 힌트를 반환한다.
 *
 * @param error - Thrown value. 발생한 예외 값.
 * @param hints - Code-to-hint lookup table. 코드별 힌트 테이블.
 * @returns Hint text or empty string. 힌트 문자열 또는 빈 문자열.
 */
export function readStartupErrorHint(
  error: unknown,
  hints: Record<string, string>,
): string {
  const parsed = parseDiagnosticError(error);
  const code = typeof parsed?.code === "string" ? parsed.code : "";
  const message = (parsed?.message || "").toLowerCase();
  if (code === "RISUAI_STARTUP_TIMEOUT") {
    return "The active operation is shown in the last progress line. Check database reachability, locks, and server load, or raise HAEJEOK_STORAGE_STARTUP_TIMEOUT_MS.";
  }
  if (
    message.includes("connection timeout") ||
    message.includes("connection timed out")
  ) {
    return hints.ETIMEDOUT;
  }
  return hints[code] ?? "";
}

/** Startup diagnostic fields stamped onto thrown errors. 던져진 에러에 각인되는 시작 진단 필드. */
type StartupAnnotationTarget = Error & {
  startupOperation?: string;
  startupScope?: string;
};

/**
 * Stamps the active operation and scope onto a thrown error when unset.
 * 미설정 시 예외 객체에 활성 동작과 범위를 기록한다.
 *
 * @param error - Thrown value. 발생한 예외 값.
 * @param operation - Active operation label. 활성 동작 레이블.
 * @param scope - Active scope label. 활성 범위 레이블.
 */
export function annotateStartupError(
  error: unknown,
  operation: string,
  scope: string,
): void {
  if (!(error instanceof Error)) return;
  const annotated: StartupAnnotationTarget = error;
  annotated.startupOperation = annotated.startupOperation || operation;
  annotated.startupScope = annotated.startupScope || scope;
}

/**
 * Maps a caught provider route error onto a client failure descriptor.
 * 캐치된 라우트 오류를 클라이언트 실패 서술자로 바꾼다.
 *
 * @param error - Caught error. 캐치된 오류.
 * @returns Failure descriptor, or null to rethrow. 실패 서술자 또는 재발생용 null.
 */
export function providerRouteFailure(
  error: unknown,
): { message: string; status: 204 | 400 } | null {
  if (error instanceof TypeError || error instanceof RangeError) {
    return { message: error.message, status: 400 };
  }
  if (error instanceof Error && error.name === "AbortError") {
    return { message: "", status: 204 };
  }
  return null;
}

/**
 * Maps a caught illustration acceptance error to a client message.
 * 삽화 접수 오류를 클라이언트 메시지로 매핑한다.
 *
 * @param error - Caught error. 캐치된 오류.
 * @param isQueueFull - Predicate identifying queue-full errors. 큐 가득 참 오류 여부 판정 콜백.
 * @returns Safe message text. 안전한 메시지 문자열.
 */
export function illustrationErrorMessage(
  error: unknown,
  isQueueFull: boolean,
): string {
  if (error instanceof TypeError || isQueueFull) {
    return errorMessage(error);
  }
  return "Unable to start the illustration";
}

/**
 * Maps a caught illustration acceptance error to its HTTP status.
 * 삽화 접수 오류의 HTTP 상태 코드를 결정한다.
 *
 * @param error - Caught error. 캐치된 오류.
 * @param isQueueFull - Predicate identifying queue-full errors. 큐 가득 참 오류 여부 판정 콜백.
 * @returns HTTP status literal. HTTP 상태 리터럴.
 */
export function illustrationErrorStatus(
  error: unknown,
  isQueueFull: boolean,
): 400 | 429 | 500 {
  if (isQueueFull) return 429;
  if (error instanceof TypeError) return 400;
  return 500;
}

/** Structured error body returned by local-backup routes. 로컬 백업 라우트가 반환하는 구조화된 오류 본문. */
export interface LocalBackupErrorBody {
  error: string;
  code: string;
  expectedOffset?: number;
  currentRevision?: number;
}

/** Error response produced by a failed local-backup operation. 실패한 로컬 백업 작업의 오류 응답. */
export interface LocalBackupErrorMapping {
  status: number;
  body: LocalBackupErrorBody;
}

const JOB_NOT_FOUND_CODES = new Set(["job_not_found"]);
const UPLOAD_CONFLICT_CODES = new Set([
  "upload_offset_mismatch",
  "upload_incomplete",
  "upload_finalized",
]);
const STREAM_NOT_FOUND_CODES = new Set([
  "session_not_found",
  "session_expired",
]);
const STREAM_CONFLICT_CODES = new Set([
  "write_in_progress",
  "fragment_order_mismatch",
  "session_finalized",
]);

function jobErrorMapping(
  error: { code: string },
  serverError: ServerError,
): LocalBackupErrorMapping {
  return {
    status: JOB_NOT_FOUND_CODES.has(error.code) ? 404 : 409,
    body: { error: serverError.message, code: error.code },
  };
}

function uploadErrorMapping(
  error: BackupImportUploadError,
  serverError: ServerError,
): LocalBackupErrorMapping {
  const body: LocalBackupErrorBody = {
    error: serverError.message,
    code: error.code,
  };
  if (error.expectedOffset !== undefined) {
    body.expectedOffset = error.expectedOffset;
  }
  return {
    status: UPLOAD_CONFLICT_CODES.has(error.code) ? 409 : 400,
    body,
  };
}

function databaseStreamErrorMapping(
  error: LocalBackupDatabaseStreamError,
  serverError: ServerError,
): LocalBackupErrorMapping {
  let status = 400;
  if (STREAM_NOT_FOUND_CODES.has(error.code)) {
    status = 404;
  } else if (STREAM_CONFLICT_CODES.has(error.code)) {
    status = 409;
  }
  return { status, body: { error: serverError.message, code: error.code } };
}

function finalizeErrorMapping(
  error: { code: string },
  serverError: ServerError,
): LocalBackupErrorMapping {
  let status = 400;
  if (error.code === "finalize_in_progress") {
    status = 423;
  } else if (error.code === "target_changed") {
    status = 409;
  }
  return {
    status,
    body: { error: serverError.message, code: error.code },
  };
}

function revisionConflictMapping(
  serverError: ServerError,
): LocalBackupErrorMapping | null {
  const currentRevision =
    serverError.revision ?? serverError.currentRevision ?? Number.NaN;
  if (!Number.isSafeInteger(currentRevision) || currentRevision < 0) {
    return null;
  }
  return {
    status: 409,
    body: {
      error:
        serverError.message ||
        "Database changed before backup restore finalize",
      code: "target_changed",
      currentRevision,
    },
  };
}

/**
 * Checks whether an error is a finalize-gate error carrying a string `code`.
 * 오류가 문자열 `code`를 가진 finalize 게이트 오류인지 확인한다.
 */
function readFinalizeErrorCode(error: unknown): string | null {
  if (!(error instanceof Error) || error.name !== "StorageSyncFinalizeError") {
    return null;
  }
  const code = readErrorCode(error, "");
  return code || null;
}

/**
 * Maps a database-stream or finalize failure to a route error response.
 * 데이터베이스 스트림 또는 finalize 실패를 라우트 오류 응답으로 매핑한다.
 *
 * @param error - Caught error. 캐치된 오류.
 * @returns Mapped error response or null. 매핑된 오류 응답 또는 null.
 */
export function mapLocalBackupDatabaseStreamError(
  error: unknown,
): LocalBackupErrorMapping | null {
  const serverError = toServerError(error);
  if (error instanceof LocalBackupDatabaseStreamError) {
    return databaseStreamErrorMapping(error, serverError);
  }
  const finalizeCode = readFinalizeErrorCode(error);
  if (finalizeCode !== null) {
    return finalizeErrorMapping(
      { code: finalizeCode },
      serverError,
    );
  }
  return revisionConflictMapping(serverError);
}

/**
 * Maps a local-backup import failure to a route error response.
 * 로컬 백업 가져오기 실패를 라우트 오류 응답으로 매핑한다.
 *
 * @param error - Caught error. 캐치된 오류.
 * @returns Mapped error response or null. 매핑된 오류 응답 또는 null.
 */
export function mapLocalBackupImportError(
  error: unknown,
): LocalBackupErrorMapping | null {
  const serverError = toServerError(error);
  if (
    error instanceof LocalBackupExportJobError ||
    error instanceof LocalBackupImportJobError
  ) {
    return jobErrorMapping(error, serverError);
  }
  if (error instanceof BackupImportUploadError) {
    return uploadErrorMapping(error, serverError);
  }
  if (
    error instanceof BackupImportStagingError ||
    error instanceof BackupImportPlanError
  ) {
    return {
      status: 400,
      body: { error: serverError.message, code: error.code },
    };
  }
  return mapLocalBackupDatabaseStreamError(error);
}
