import type { IncomingHttpHeaders } from "node:http";

/**
 * Reads the client identifier reported by a realtime client on its requests.
 * Used to skip echoes of the client's own writes.
 * 실시간 클라이언트가 요청에 실어 보내는 식별자를 읽는다.
 * 클라이언트가 자기 쓰기의 에코를 건너뛰는 데 사용한다.
 *
 * @param headers - Raw request headers. 원시 요청 헤더.
 * @returns Trimmed identifier, or null when absent or unusable. 정리된 식별자 (없거나 사용 불가 시 null).
 */
export function readSourceClientId(headers: IncomingHttpHeaders): string | null {
  const raw = headers["x-risu-client-id"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 128) return null;
  return trimmed;
}

/**
 * Normalizes a client identifier received from a header map value.
 * 헤더 맵 값으로 전달된 클라이언트 식별자를 정규화한다.
 *
 * @param value - Header value, or null when absent. 헤더 값 (없으면 null).
 * @returns Trimmed identifier, or null when absent or unusable. 정리된 식별자 (없거나 사용 불가 시 null).
 */
export function normalizeClientId(value: string | null): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 128) return null;
  return trimmed;
}
