"use strict";

function resolveListenHost(env: NodeJS.ProcessEnv = process.env): string | null {
  const value: string =
    typeof env.HAEJEOK_HOST === "string" ? env.HAEJEOK_HOST.trim() : "";
  return value || null;
}

function formatListenHost(host?: string | null): string {
  if (!host || host === "0.0.0.0" || host === "::") return "localhost";
  if (host.includes(":") && !host.startsWith("[")) return `[${host}]`;
  return host;
}

export { formatListenHost, resolveListenHost };