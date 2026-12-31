import { z } from "zod";
import type { ServerError } from "../serverTypes.ts";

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
  const wrapped = new Error(
    typeof error === "string" ? error : "Unknown error",
  );
  return wrapped;
}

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

/** Picks the first integer status candidate, falling back to 500. 정수 상태 후보 중 첫 값을 고르며 없으면 500을 반환한다. */
function resolveStatusCode(
  status: number | undefined,
  fallbackStatus: number | undefined,
): number {
  if (Number.isInteger(status)) return Number(status);
  if (Number.isInteger(fallbackStatus)) return Number(fallbackStatus);
  return 500;
}

/** Finds the first friendly-error key among error name and vendor fields. 오류 이름과 벤더 필드에서 첫 친숙한 오류 키를 찾는다. */
function firstFriendlyErrorKey(values: (string | undefined)[]): string {
  for (const value of values) {
    if (typeof value === "string" && Object.hasOwn(FRIENDLY_ERROR_MESSAGES, value)) {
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
  const statusCode = resolveStatusCode(failure.status, failure.statusCode);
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

  // Omit `code` rather than setting it to undefined to match the wire shape.
  // 와이어 형식과 일치하도록 `code` 키는 undefined 대신 생략한다.
  const body: { error: string; code?: string } = { error: message };
  if (errorKey !== "") body.code = errorKey;

  return {
    status: statusCode,
    body,
  };
}
