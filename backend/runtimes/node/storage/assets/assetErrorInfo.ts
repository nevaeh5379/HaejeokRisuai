import { objectProperty } from "../../../../../shared/protocol/objectProperty.ts";

/**
 * Converts one unknown thrown value into an Error instance.
 * 알 수 없는 캐치된 값을 Error 인스턴스로 변환합니다.
 */
export function asError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

/**
 * Reads the message of one unknown thrown value.
 * 알 수 없는 캐치된 값의 메시지를 읽습니다.
 */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Reads the name of one unknown thrown value.
 * 알 수 없는 캐치된 값의 이름을 읽습니다.
 */
export function errorName(err: unknown): string {
  return err instanceof Error ? err.name : String(err);
}

/**
 * Reads the HTTP status code carried by an AWS SDK service error, if any.
 * AWS SDK 서비스 오류가 가진 HTTP 상태 코드를 있는 경우 읽습니다.
 */
export function errorStatusCode(err: unknown): number | undefined {
  if (!err || typeof err !== "object") return undefined;
  const metadata = objectProperty(err, "$metadata");
  if (!metadata || typeof metadata !== "object") return undefined;
  const status = objectProperty(metadata, "httpStatusCode");
  return typeof status === "number" ? status : undefined;
}