import * as net from "node:net";

const HUB_URL = "https://sv.risuai.xyz";

function parseIPv4Octets(hostname: string): number[] | null {
  const parts = hostname.split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map((part) => Number.parseInt(part, 10));
  const valid = octets.every(
    (octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255,
  );
  return valid ? octets : null;
}

function isPrivateIPv4Range(a: number, b: number): boolean {
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return a === 169 && b === 254;
}

function isPrivateIPv4Host(hostname: string): boolean {
  const octets = parseIPv4Octets(hostname);
  if (!octets) return false;
  return isPrivateIPv4Range(octets[0], octets[1]);
}

function isPrivateMappedIPv6(hostname: string): boolean {
  if (!hostname.startsWith("::ffff:")) return false;
  const mapped = hostname.substring(7);
  return net.isIP(mapped) === 4 && isPrivateIPv4Host(mapped);
}

function isPrivateIPv6(hostname: string): boolean {
  if (isPrivateMappedIPv6(hostname)) return true;
  if (hostname.startsWith("fc") || hostname.startsWith("fd")) return true;
  if (/^fe[89ab]/.test(hostname)) return true;
  return hostname === "::1";
}

function isLocalNetworkHost(hostname: string): boolean {
  if (typeof hostname !== "string" || hostname.trim() === "") return false;
  const normalizedHost = hostname
    .toLowerCase()
    .replace(/\.$/, "")
    .split("%")[0];
  if (
    normalizedHost === "localhost" ||
    normalizedHost === "::1" ||
    normalizedHost.endsWith(".local")
  ) {
    return true;
  }
  if (net.isIP(normalizedHost) === 4) return isPrivateIPv4Host(normalizedHost);
  if (net.isIP(normalizedHost) === 6) return isPrivateIPv6(normalizedHost);
  return false;
}

export function normalizeHubProxyTarget(
  raw: string | null | undefined,
  base = HUB_URL,
): string | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  try {
    const hub = new URL(HUB_URL);
    const target = new URL(raw, base);
    if (target.protocol !== "http:" && target.protocol !== "https:") return null;
    if (target.origin !== hub.origin) return null;
    if (target.username || target.password) return null;
    target.hash = "";
    return target.toString();
  } catch {
    return null;
  }
}

export function sanitizeTargetUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!isLocalNetworkHost(parsed.hostname)) return null;
    parsed.username = "";
    parsed.password = "";
    return parsed.toString();
  } catch {
    return null;
  }
}
