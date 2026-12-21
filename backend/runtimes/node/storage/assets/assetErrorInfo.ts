import { objectProperty } from "../../../../../shared/protocol/objectProperty.ts";

/** Converts a thrown value into an Error instance. 던져진 값을 Error 인스턴스로 변환한다. */
export function asError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

/** Reads the message of a thrown value. 던져진 값의 메시지를 읽는다. */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Reads the name of a thrown value. 던져진 값의 이름을 읽는다. */
export function errorName(err: unknown): string {
  return err instanceof Error ? err.name : String(err);
}

/** Reads the HTTP status code from an AWS SDK service error, if present. AWS SDK 서비스 오류의 HTTP 상태 코드를 읽는다. */
export function errorStatusCode(err: unknown): number | undefined {
  if (!err || typeof err !== "object") return undefined;
  const metadata = objectProperty(err, "$metadata");
  if (!metadata || typeof metadata !== "object") return undefined;
  const status = objectProperty(metadata, "httpStatusCode");
  return typeof status === "number" ? status : undefined;
}