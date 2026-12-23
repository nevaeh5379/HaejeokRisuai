import type { IncomingHttpHeaders } from "node:http";

const REMOVED_REQUEST_HEADERS = [
  "risu-auth",
  "risu-timeout-ms",
  "host",
  "connection",
  "content-length",
] as const;

export function normalizeForwardHeaders(input: unknown): Record<string, string> {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === "string") normalized[key] = value;
  }
  for (const header of REMOVED_REQUEST_HEADERS) delete normalized[header];
  return normalized;
}

export function normalizeProxyResponseHeaders(
  headers: IncomingHttpHeaders,
): Record<string, string> {
  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    normalized[key.toLowerCase()] = Array.isArray(value)
      ? value.join(", ")
      : String(value);
  }
  return normalized;
}
