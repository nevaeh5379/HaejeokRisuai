import type { IncomingHttpHeaders } from "node:http";

/**
 * Reads the client identifier a realtime client reports on its requests.
 *
 * Clients use it to skip the echo of their own writes, so it only has to be
 * stable within one connection and never trusted beyond identity comparison.
 * 실시간 클라이언트가 요청에 실어 보내는 식별자를 읽습니다. 클라이언트는 이 값으로
 * 자기 쓰기의 에코를 건너뛰므로, 연결 하나 안에서 안정적이기만 하면 되고 신원 비교
 * 이상의 의미는 없습니다.
 *
 * @param headers - Raw request headers. 원시 요청 헤더입니다.
 * @returns The trimmed identifier, or null when absent or unusable.
 *   정리된 식별자이거나, 없거나 쓸 수 없으면 null입니다.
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
 * Normalizes a client identifier that arrived as a header map value.
 *
 * The Web Standard request the router sees carries headers as strings, so the
 * same sanitizing rule applies to both entry points.
 * 헤더 맵 값으로 도착한 클라이언트 식별자를 정규화합니다. 라우터가 보는 Web 표준
 * 요청은 헤더가 문자열이므로, 두 진입점에 같은 정리 규칙을 적용합니다.
 *
 * @param value - Header value, or null when absent. 헤더 값이거나, 없으면 null입니다.
 * @returns The trimmed identifier, or null when absent or unusable.
 *   정리된 식별자이거나, 없거나 쓸 수 없으면 null입니다.
 */
export function normalizeClientId(value: string | null): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 128) return null;
  return trimmed;
}
