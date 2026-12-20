import type { ServerError } from "../serverTypes.ts";

/**
 * Narrows a thrown value into the server error shape.
 *
 * `strict` makes catch-clause variables `unknown`, and this server reads vendor
 * fields (`code`, `status`, `revision`) that only exist on the driver's error
 * subclasses. The narrowing keeps those reads type-safe without losing the
 * fields the response layers report.
 * `strict` 때문에 catch 변수는 `unknown`이 되지만, 이 서버는 드라이버 오류
 * 하위 클래스에만 있는 벤더 필드(`code`, `status`, `revision`)를 읽습니다. 이
 * 좁히기를 통해 응답 계층이 보고하는 필드를 잃지 않으면서 타입 안전성을
 * 유지합니다.
 *
 * @param error - Thrown value of any type. 임의 타입의 발생 값입니다.
 * @returns The same error when it is an Error, otherwise a wrapping Error.
 *   Error이면 그대로, 아니면 감싼 Error입니다.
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
 * The status and JSON body one failed request maps to.
 * 하나의 실패한 요청이 매핑되는 상태와 JSON 본문입니다.
 */
export interface MappedServerError {
  status: number;
  body: { error: string; code?: string };
}

/**
 * Picks the first integer status candidate, falling back to 500.
 * 정수 상태 후보 중 첫 것을 고르고, 없으면 500으로 대체합니다.
 */
function resolveStatusCode(
  status: number | undefined,
  fallbackStatus: number | undefined,
): number {
  if (Number.isInteger(status)) return Number(status);
  if (Number.isInteger(fallbackStatus)) return Number(fallbackStatus);
  return 500;
}

/**
 * Finds the first friendly-error key among the error name and vendor fields.
 * 에러 이름과 벤더 필드 중 첫friendly 에러 키를 찾습니다.
 */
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
 * 발생 값을 루트 Hono 앱이 사용하는 에러 응답으로 매핑합니다.
 *
 * @param error - Thrown value of any type. 임의 타입의 발생 값입니다.
 * @param context - Method and path used for the server-side log line.
 *   서버 측 로그 줄에 쓰이는 메서드와 경로입니다.
 * @returns The status and body to send to the client. 클라이언트에 보낼 상태와
 *   본문입니다.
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

  // The code key is absent rather than undefined, so the mapped body matches
  // the serialized wire shape exactly.
  // code 키는 undefined가 아니라 부재 상태로, 매핑된 본문이 직렬화된 와이어
  // 형태와 정확히 일치하게 합니다.
  const body: { error: string; code?: string } = { error: message };
  if (errorKey !== "") body.code = errorKey;

  return {
    status: statusCode,
    body,
  };
}
