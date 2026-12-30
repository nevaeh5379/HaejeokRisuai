"use strict";

import { z } from "zod";

const diagnosticErrorSchema = z.strictObject({
  code: z.union([z.string(), z.number()]).optional(),
  errno: z.union([z.number(), z.string()]).optional(),
  syscall: z.string().optional(),
  address: z.string().optional(),
  port: z.union([z.number(), z.string()]).optional(),
  message: z.string().optional(),
});

const DEFAULT_STORAGE_STARTUP_TIMEOUT_MS = 180000;
const DEFAULT_STORAGE_CONNECT_TIMEOUT_MS = 30000;
const DEFAULT_STORAGE_HEARTBEAT_MS = 10000;

class StartupTimeoutError extends Error {
  code: string;
  scope: string | undefined;
  operation: string;
  timeoutMs: number | undefined;

  constructor(scope: string | undefined, operation: string, timeoutMs: number) {
    super(`${operation} did not finish within ${formatDuration(timeoutMs)}`);
    this.name = "StartupTimeoutError";
    this.code = "RISUAI_STARTUP_TIMEOUT";
    this.scope = scope;
    this.operation = operation;
    this.timeoutMs = timeoutMs;
  }
}

function readBoundedInteger(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const parsed = Number.parseInt(value ?? "", 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    return fallback;
  }

  return parsed;
}

/** Startup timings shared by relational storage drivers. 관계형 저장소 드라이버가 공유하는 시작 타이밍. */
type StorageStartupSettings = {
  startupTimeoutMs: number;
  connectTimeoutMs: number;
  heartbeatMs: number;
};

function readStorageStartupSettings(
  env: NodeJS.ProcessEnv = process.env,
): StorageStartupSettings {
  const startupTimeoutMs = readBoundedInteger(
    env.HAEJEOK_STORAGE_STARTUP_TIMEOUT_MS,
    DEFAULT_STORAGE_STARTUP_TIMEOUT_MS,
    1000,
    3600000,
  );
  const defaultConnectTimeoutMs = Math.min(
    DEFAULT_STORAGE_CONNECT_TIMEOUT_MS,
    startupTimeoutMs,
  );
  return {
    startupTimeoutMs,
    connectTimeoutMs: readBoundedInteger(
      env.HAEJEOK_STORAGE_CONNECT_TIMEOUT_MS,
      defaultConnectTimeoutMs,
      1000,
      startupTimeoutMs,
    ),
    heartbeatMs: readBoundedInteger(
      env.HAEJEOK_STORAGE_STARTUP_HEARTBEAT_MS,
      DEFAULT_STORAGE_HEARTBEAT_MS,
      1000,
      60000,
    ),
  };
}

function formatDuration(milliseconds: number): string {
  if (milliseconds < 1000) return `${Math.max(0, Math.round(milliseconds))}ms`;
  const seconds = milliseconds / 1000;
  if (seconds < 10) return `${seconds.toFixed(1)}s`;
  return `${Math.round(seconds)}s`;
}

function isAsciiLetter(char: string | undefined): boolean {
  const code = char?.charCodeAt(0) ?? 0;
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isUrlSchemeChar(char: string | undefined): boolean {
  const code = char?.charCodeAt(0) ?? 0;
  return (
    isAsciiLetter(char) ||
    (code >= 48 && code <= 57) ||
    char === "+" ||
    char === "." ||
    char === "-"
  );
}

function findSchemeEnd(value: string, from: number): number {
  return value.indexOf("://", from);
}

function skipSchemeCharsBackward(value: string, from: number): number {
  let index = from;
  while (index > 0 && isUrlSchemeChar(value[index - 1])) {
    index -= 1;
  }
  return index;
}

function findAuthorityEnd(value: string, from: number): number {
  let index = from;
  while (index < value.length && !"/?# \t\r\n".includes(value[index])) {
    index += 1;
  }
  return index;
}

function redactUrlCredentials(value: string): string {
  let result = "";
  let cursor = 0;
  let searchFrom = 0;

  while (searchFrom < value.length) {
    const schemeEnd = findSchemeEnd(value, searchFrom);
    if (schemeEnd < 0) break;

    const schemeStart = skipSchemeCharsBackward(value, schemeEnd);
    if (schemeStart !== schemeEnd && isAsciiLetter(value[schemeStart])) {
      const authorityStart = schemeEnd + 3;
      const authorityEnd = findAuthorityEnd(value, authorityStart);
      const atIndex = value.lastIndexOf("@", authorityEnd - 1);
      if (atIndex >= authorityStart) {
        result += value.slice(cursor, authorityStart) + "<redacted>@";
        cursor = atIndex + 1;
      }
      searchFrom = Math.max(authorityEnd, schemeEnd + 3);
      continue;
    }

    searchFrom = schemeEnd + 3;
  }

  return result + value.slice(cursor);
}

function sanitizeSensitiveText(
  value: string | number | null | undefined,
): string {
  if (value === null || value === undefined) return "";
  return redactUrlCredentials(String(value)).replace(
    /\b(password|passwd|pwd|secret|token|access[_-]?key|api[_-]?key)=([^\s&,;]+)/gi,
    "$1=<redacted>",
  );
}

function describePostgresTarget(connectionString: string | undefined): string {
  if (!connectionString) return "legacy file storage (PostgreSQL disabled)";
  try {
    const target = new URL(connectionString);
    const host = target.hostname.includes(":")
      ? `[${target.hostname}]`
      : target.hostname;
    const port = target.port || "5432";
    const database =
      decodeURIComponent(target.pathname.replace(/^\//, "")) ||
      "(default database)";
    const sslMode = target.searchParams.get("sslmode");
    return `${host || "(local socket)"}:${port}/${database}${sslMode ? ` (sslmode=${sslMode})` : ""}`;
  } catch {
    return "configured PostgreSQL target (connection URL is not parseable)";
  }
}

function describeOracleTarget(
  tnsAlias: string | undefined,
  walletPath: string = "",
): string {
  const alias =
    typeof tnsAlias === "string" && /^[A-Za-z0-9_.-]+$/.test(tnsAlias)
      ? tnsAlias
      : "configured TNS descriptor";
  return `${alias}${walletPath ? " (wallet configured)" : ""}`;
}

/** Vendor-agnostic connection fields exposed by a storage target. 저장소 대상이 노출하는 벤더 무관 연결 필드. */
type StorageTargetDescriptor = {
  enabled?: boolean;
  connectionString?: string;
  tnsAlias?: string;
  walletPath?: string;
  server?: string;
  port?: number;
  database?: string;
};

function describeStorageTarget(
  vendor: string | undefined,
  storage: StorageTargetDescriptor | undefined,
): string {
  if (!storage?.enabled) return `legacy file storage (${vendor} disabled)`;
  if (vendor === "postgres") {
    return describePostgresTarget(storage.connectionString);
  }
  if (vendor === "oracle") {
    return describeOracleTarget(storage.tnsAlias, storage.walletPath);
  }
  if (vendor === "azure") {
    return `${storage.server || "(missing server)"}:${storage.port || 1433}/${storage.database || "(missing database)"}`;
  }

  return `${vendor || "unknown"} storage`;
}

/**
 * Extracts diagnostic fields from an unknown thrown error object.
 * 알 수 없는 예외 객체에서 진단 필드를 추출한다.
 *
 * @param error - Unknown error value. 알 수 없는 예외 값.
 * @returns Parsed diagnostic fields, or null when not an object. 파싱된 진단 필드, 객체가 아니면 null.
 */
function parseDiagnosticError(error: unknown) {
  const parsed = diagnosticErrorSchema.safeParse(error);
  return parsed.success ? parsed.data : null;
}

function errorDiagnostic(error: unknown): string {
  const parsed = parseDiagnosticError(error);
  if (!parsed) return "";
  const entries = [
    ["code", parsed.code],
    ["errno", parsed.errno],
    ["syscall", parsed.syscall],
    ["address", parsed.address],
    ["port", parsed.port],
  ] as const;
  const fields: string[] = [];
  for (const [key, value] of entries) {
    if (value !== undefined && value !== "") {
      fields.push(`${key}=${sanitizeSensitiveText(value)}`);
    }
  }

  return fields.join(", ");
}

function readErrorText(error: unknown): string {
  const message = parseDiagnosticError(error)?.message;
  if (message) return message;
  if (error instanceof Error && error.message) return error.message;
  return error ? String(error) : "Unknown error";
}

const STARTUP_ERROR_HINTS: Record<string, string> = {
  ENOTFOUND: "Database hostname lookup failed. Check the hostname and Docker network/service name.",
  EAI_AGAIN: "Database hostname lookup failed. Check the hostname and Docker network/service name.",
  ECONNREFUSED: "The database endpoint rejected or reset the connection. Check that it is running, healthy, and listening on the configured port.",
  ECONNRESET: "The database endpoint rejected or reset the connection. Check that it is running, healthy, and listening on the configured port.",
  ETIMEDOUT: "The database connection timed out. Check routing, firewall rules, TLS settings, and database load.",
  ESOCKET: "The database connection timed out. Check routing, firewall rules, TLS settings, and database load.",
  "28P01": "Database authentication failed. Check the configured user and password.",
  "28000": "Database authentication failed. Check the configured user and password.",
  "ORA-01017": "Database authentication failed. Check the configured user and password.",
  ELOGIN: "Database authentication failed. Check the configured user and password.",
  "3D000": "The configured PostgreSQL database does not exist.",
};

function startupErrorHint(error: unknown): string {
  const parsed = parseDiagnosticError(error);
  const rawCode = parsed?.code;
  const code = typeof rawCode === "string" ? rawCode : "";
  const message = String(parsed?.message || "").toLowerCase();
  if (code === "RISUAI_STARTUP_TIMEOUT") {
    return "The active operation is shown in the last progress line. Check database reachability, locks, and server load, or raise HAEJEOK_STORAGE_STARTUP_TIMEOUT_MS.";
  }
  if (
    message.includes("connection timeout") ||
    message.includes("connection timed out")
  ) {
    return STARTUP_ERROR_HINTS.ETIMEDOUT;
  }
  return STARTUP_ERROR_HINTS[code] ?? "";
}

type StartupStageLogger = {
  log: (message: string) => void;
  warn: (message: string) => void;
  error: (message: string) => void;
};

type StartupStageOptions = {
  scope?: string;
  operation: string;
  detail?: string;
  timeoutMs?: number;
  heartbeatMs?: number;
  logger?: StartupStageLogger;
};

/** Startup diagnostic fields stamped onto thrown errors. 던져진 에러에 각인되는 시작 진단 필드. */
type StartupAnnotationTarget = Error & {
  startupOperation?: string;
  startupScope?: string;
};

/**
 * Stamps the active operation and scope onto a thrown error when unset.
 * 미설정 시 예외 객체에 활성 동작과 범위를 기록한다.
 */
function annotateStartupError(
  error: unknown,
  operation: string,
  scope: string,
): void {
  if (!(error instanceof Error)) return;
  const annotated: StartupAnnotationTarget = error;
  annotated.startupOperation =
    typeof annotated.startupOperation === "string" &&
    annotated.startupOperation
      ? annotated.startupOperation
      : operation;
  annotated.startupScope =
    typeof annotated.startupScope === "string" && annotated.startupScope
      ? annotated.startupScope
      : scope;
}

function logStartupFailure(
  logger: StartupStageLogger,
  stage: { scope: string; operation: string },
  elapsedMs: number,
  error: unknown,
): void {
  const message = sanitizeSensitiveText(readErrorText(error));
  logger.error(
    `[${stage.scope}] ${stage.operation} failed after ${formatDuration(elapsedMs)}: ${message}`,
  );
  const diagnostic = errorDiagnostic(error);
  if (diagnostic) logger.error(`[${stage.scope}] Diagnostic: ${diagnostic}`);
  const hint = startupErrorHint(error);
  if (hint) logger.error(`[${stage.scope}] Hint: ${hint}`);
}

type StartupTimeoutHandle = {
  promise: Promise<never>;
  clear: () => void;
};

function createStartupTimeout(
  scope: string,
  operation: string,
  timeoutMs: number,
): StartupTimeoutHandle {
  let timeout: NodeJS.Timeout | null = null;
  const promise = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(
      () => reject(new StartupTimeoutError(scope, operation, timeoutMs)),
      timeoutMs,
    );
  });
  return {
    promise,
    clear: () => {
      if (timeout) clearTimeout(timeout);
    },
  };
}

function createHeartbeat(
  logger: StartupStageLogger,
  stage: { scope: string; operation: string; startedAt: number },
  heartbeatMs: number,
): NodeJS.Timeout | null {
  if (heartbeatMs <= 0) return null;
  return setInterval(() => {
    logger.warn(
      `[${stage.scope}] ${stage.operation} is still running (${formatDuration(Date.now() - stage.startedAt)} elapsed).`,
    );
  }, heartbeatMs);
}

function formatStageStart(
  scope: string,
  operation: string,
  detail: string,
): string {
  return `[${scope}] ${operation} started${detail ? ` (${detail})` : ""}.`;
}

function maybeCreateStartupTimeout(
  scope: string,
  operation: string,
  timeoutMs: number,
): StartupTimeoutHandle | null {
  if (timeoutMs <= 0) return null;
  return createStartupTimeout(scope, operation, timeoutMs);
}

function raceStartupTimeout<T>(
  operationPromise: Promise<T>,
  timeoutHandle: StartupTimeoutHandle | null,
): Promise<T> {
  if (!timeoutHandle) return operationPromise;
  return Promise.race([operationPromise, timeoutHandle.promise]);
}

async function runStartupStage<T>(
  options: StartupStageOptions,
  task: () => Promise<T>,
): Promise<T> {
  const {
    scope = "Startup",
    operation,
    detail = "",
    timeoutMs = 0,
    heartbeatMs = DEFAULT_STORAGE_HEARTBEAT_MS,
    logger = console,
  } = options;
  if (!operation) {
    throw new TypeError("runStartupStage requires an operation and task");
  }

  const startedAt = Date.now();
  const safeDetail = sanitizeSensitiveText(detail);
  logger.log(formatStageStart(scope, operation, safeDetail));

  const heartbeat = createHeartbeat(logger, { scope, operation, startedAt }, heartbeatMs);
  const timeoutHandle = maybeCreateStartupTimeout(scope, operation, timeoutMs);
  const operationPromise = Promise.resolve().then(task);
  const guardedPromise = raceStartupTimeout(operationPromise, timeoutHandle);

  try {
    const result = await guardedPromise;
    logger.log(
      `[${scope}] ${operation} completed in ${formatDuration(Date.now() - startedAt)}.`,
    );
    return result;
  } catch (error) {
    annotateStartupError(error, operation, scope);
    logStartupFailure(logger, { scope, operation }, Date.now() - startedAt, error);
    throw error;
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    timeoutHandle?.clear();
  }
}

export {
  DEFAULT_STORAGE_STARTUP_TIMEOUT_MS,
  DEFAULT_STORAGE_CONNECT_TIMEOUT_MS,
  DEFAULT_STORAGE_HEARTBEAT_MS,
  StartupTimeoutError,
  describeOracleTarget,
  describePostgresTarget,
  describeStorageTarget,
  errorDiagnostic,
  formatDuration,
  readStorageStartupSettings,
  runStartupStage,
  sanitizeSensitiveText,
  startupErrorHint,
};