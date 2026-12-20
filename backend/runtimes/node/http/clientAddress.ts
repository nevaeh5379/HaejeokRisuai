import type { Context } from "hono";
import { IncomingMessage } from "node:http";
import { getConnInfo } from "@hono/node-server/conninfo";
import proxyAddr from "proxy-addr";

const rawTrustProxy = process.env.TRUST_PROXY;
let trust: ReturnType<typeof proxyAddr.compile> | null = null;
if (rawTrustProxy) {
  try {
    trust = proxyAddr.compile(rawTrustProxy);
  } catch {
    console.warn(
      `[Server] Invalid TRUST_PROXY value ${JSON.stringify(rawTrustProxy)}; proxy headers are ignored.`,
    );
  }
}

/** Extracts the raw HTTP/1 incoming request from the Hono env bindings.
 * Hono env 바인딩에서 원시 HTTP/1 수신 요청을 추출합니다. */
function incomingFromContext(c: Context): IncomingMessage | undefined {
  const env: unknown = c.env;
  if (typeof env !== "object" || env === null || !("incoming" in env)) {
    return undefined;
  }
  const incoming: unknown = env.incoming;
  return incoming instanceof IncomingMessage ? incoming : undefined;
}

/**
 * Resolves the client address with the configured trust-proxy policy.
 설정된 trust-proxy 정책으로 클라이언트 주소를 해석합니다.
 *
 * @param c - Hono context. Hono 컨텍스트입니다.
 * @returns Client address, or an empty string when unavailable.
 *   클라이언트 주소, 없으면 빈 문자열입니다.
 */
export function getClientAddress(c: Context): string {
  const incoming = incomingFromContext(c);
  if (trust && incoming) {
    try {
      return proxyAddr(incoming, trust);
    } catch {
      // Fall through to the raw socket address.
    }
  }
  const remoteAddress: string | undefined = incoming?.socket.remoteAddress;
  if (remoteAddress) return remoteAddress;
  try {
    return getConnInfo(c).remote.address ?? "";
  } catch {
    return "";
  }
}

/**
 * Returns the raw socket peer address without applying trust-proxy rules.
 trust-proxy 규칙을 적용하지 않은 원시 소켓 피어 주소를 반환합니다.
 *
 * @param c - Hono context. Hono 컨텍스트입니다.
 * @returns Socket peer address, or an empty string. 소켓 피어 주소 또는 빈
 *   문자열입니다.
 */
export function getRemoteAddress(c: Context): string {
  const remoteAddress: string | undefined =
    incomingFromContext(c)?.socket.remoteAddress;
  return remoteAddress ?? "";
}