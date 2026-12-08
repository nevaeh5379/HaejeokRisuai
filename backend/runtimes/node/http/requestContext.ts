import { AsyncLocalStorage } from "node:async_hooks";
import type { IncomingHttpHeaders } from "node:http";

/**
 * Per-request values the storage layer needs while serving one HTTP call.
 *
 * The storage RPC dispatches by method name, so a mutation cannot receive the
 * caller identity as an argument. Carrying it in async context keeps
 * `ISqlStorage` free of transport concerns.
 * HTTP 호출 하나를 처리하는 동안 저장소 계층이 필요로 하는 요청별 값입니다.
 * 저장소 RPC는 메서드 이름으로 분기하므로, 뮤테이션이 호출자 정보를 인자로 받을
 * 수 없습니다. 비동기 컨텍스트에 담아 두면 `ISqlStorage`에 전송 계층 관심사가
 * 섞이지 않습니다.
 */
export interface RequestContextValue {
  /** Client identifier reported so a client can skip its own writes. */
  sourceClientId: string | null;
}

const requestContext = new AsyncLocalStorage<RequestContextValue>();

/**
 * Reads the client identifier from a realtime client header.
 *
 * @param headers - Raw request headers. 원시 요청 헤더입니다.
 * @returns The normalized identifier, or null when absent. 정규화된 식별자이거나,
 *   없으면 null입니다.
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
 * Runs a request handler inside a storage-aware async context.
 *
 * @param value - Request-scoped values. 요청 범위 값입니다.
 * @param run - Handler to execute. 실행할 핸들러입니다.
 * @returns Whatever the handler resolves to. 핸들러가 반환한 값입니다.
 */
export function runWithRequestContext<T>(
  value: RequestContextValue,
  run: () => T,
): T {
  return requestContext.run(value, run);
}

/**
 * Reads the current request context.
 *
 * @returns The active context, or null outside a request. 진행 중인 컨텍스트이거나,
 *   요청 밖이면 null입니다.
 */
export function currentRequestContext(): RequestContextValue | null {
  return requestContext.getStore() ?? null;
}
