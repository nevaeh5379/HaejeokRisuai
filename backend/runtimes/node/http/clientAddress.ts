import type { Context } from "hono";
import { getConnInfo } from "@hono/node-server/conninfo";
import proxyAddr from "proxy-addr";
import { readIncomingMessage } from "../boundaries/httpJson.ts";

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

export function getClientAddress(c: Context): string {
  const incoming = readIncomingMessage(c);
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
 * trust-proxy 규칙을 적용하지 않은 원시 소켓 피어 주소를 반환한다.
 *
 * @param c - Hono context. Hono 컨텍스트.
 * @returns Socket peer address, or an empty string. 소켓 피어 주소 (없으면 빈 문자열).
 */
export function getRemoteAddress(c: Context): string {
  const remoteAddress: string | undefined =
    readIncomingMessage(c)?.socket.remoteAddress;
  return remoteAddress ?? "";
}