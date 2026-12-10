import type { Context } from "hono";
import type { HttpBindings } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import proxyAddr from "proxy-addr";

const rawTrustProxy = process.env.TRUST_PROXY;
let trust: ReturnType<typeof proxyAddr.compile> | null = null;
if (rawTrustProxy) {
  try {
    trust = proxyAddr.compile((Number(rawTrustProxy) || rawTrustProxy) as any);
  } catch {
    console.warn(
      `[Server] Invalid TRUST_PROXY value ${JSON.stringify(rawTrustProxy)}; proxy headers are ignored.`,
    );
  }
}

/**
 * Resolves the client address with the configured trust-proxy policy.
 * 설정된 trust-proxy 정책으로 클라이언트 주소를 해석합니다.
 *
 * @param c - Hono context. Hono 컨텍스트입니다.
 * @returns Client address, or an empty string when unavailable.
 *   클라이언트 주소, 없으면 빈 문자열입니다.
 */
export function getClientAddress(c: Context): string {
  const bindings = c.env as HttpBindings | undefined;
  const incoming = bindings?.incoming;
  if (trust && incoming) {
    try {
      return proxyAddr(incoming, trust);
    } catch {
      // Fall through to the raw socket address.
    }
  }
  if (incoming?.socket?.remoteAddress) return incoming.socket.remoteAddress;
  try {
    return getConnInfo(c).remote.address ?? "";
  } catch {
    return "";
  }
}

/**
 * Returns the raw socket peer address without applying trust-proxy rules.
 * trust-proxy 규칙을 적용하지 않은 원시 소켓 피어 주소를 반환합니다.
 *
 * @param c - Hono context. Hono 컨텍스트입니다.
 * @returns Socket peer address, or an empty string. 소켓 피어 주소 또는 빈
 *   문자열입니다.
 */
export function getRemoteAddress(c: Context): string {
  const bindings = c.env as HttpBindings | undefined;
  return bindings?.incoming?.socket?.remoteAddress ?? "";
}
