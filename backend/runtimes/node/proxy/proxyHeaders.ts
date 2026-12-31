import type { IncomingHttpHeaders } from "node:http";
import { copyAllowedHeaders } from "../http/headerValues.ts";

const REMOVED_REQUEST_HEADERS = new Set([
  "risu-auth",
  "risu-timeout-ms",
  "host",
  "connection",
  "content-length",
]);

export function normalizeForwardHeaders(
  input?: Record<string, string>,
): Record<string, string> {
  return copyAllowedHeaders(input, REMOVED_REQUEST_HEADERS);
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
