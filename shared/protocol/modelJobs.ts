export type ModelJobStatus = (typeof MODEL_JOB_STATUSES)[number];

export type TerminalModelJobStatus =
  (typeof MODEL_JOB_TERMINAL_STATUSES)[number];

export type ModelJobFilter = (typeof MODEL_JOB_FILTERS)[number];

export interface CreateModelJobRequest {
  targetUrl: string;
  method?: string;
  headers?: Record<string, string>;
  body: string;
  chatId: string;
  generationId?: string;
  protocol?: string;
  model?: string;
  speakerId?: string;
  streaming?: boolean;
  recoverable?: boolean;
  timeoutMs?: number;
}

export interface NormalizedCreateModelJobRequest {
  targetUrl: string;
  targetOrigin: string;
  method: "POST";
  headers?: Record<string, string>;
  body: string;
  chatId: string;
  generationId: string | null;
  protocol: string;
  model: string | null;
  speakerId: string | null;
  streaming: boolean;
  recoverable: boolean;
  timeoutMs?: number;
}

export interface DurableModelJobRecord {
  id: string;
  chatId: string;
  generationId: string | null;
  protocol: string;
  model: string | null;
  speakerId: string | null;
  targetOrigin?: string;
  streaming: boolean;
  recoverable: boolean;
  status: ModelJobStatus;
  upstreamStatus: number | null;
  contentType?: string | null;
  error: string | null;
  createdAt: number;
  endedAt?: number | null;
  bytes?: number;
  claimed?: boolean;
  sourceClientId?: string | null;
}

export interface CreateModelJobResponse {
  jobId: string;
}

export interface ListModelJobsResponse {
  jobs: DurableModelJobRecord[];
}

export type NormalizeModelJobCreateResult =
  | {
      value: NormalizedCreateModelJobRequest;
      error?: never;
      httpStatus?: never;
    }
  | { value?: never; error: string; httpStatus: number };

const MODEL_JOB_STATUSES: readonly ["running", "done", "failed", "aborted"] =
  Object.freeze(["running", "done", "failed", "aborted"]);
const MODEL_JOB_TERMINAL_STATUSES: readonly ["done", "failed", "aborted"] =
  Object.freeze(["done", "failed", "aborted"]);
const MODEL_JOB_FILTERS: readonly ["active", "unclaimed", "running"] =
  Object.freeze(["active", "unclaimed", "running"]);
const DEFAULT_MODEL_JOB_MAX_BODY_BYTES: number = 16 * 1024 * 1024;

function property(value: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function boundedString(value: unknown, maxLength: number): string | null {
  return typeof value === "string" ? value.slice(0, maxLength) : null;
}

function parseTargetUrl(value: unknown): URL | null {
  if (typeof value !== "string" || !value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

function parseHeaders(value: unknown): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== "string") return undefined;
    result[key] = item;
  }
  return result;
}

function normalizeValue(
  body: object,
  targetUrl: URL,
  maxBodyBytes: number,
): NormalizeModelJobCreateResult {
  const rawBody = property(body, "body");
  const requestBody = typeof rawBody === "string" ? rawBody : "";
  if (Buffer.byteLength(requestBody, "utf8") > maxBodyBytes) {
    return { error: "Request body too large", httpStatus: 413 };
  }
  const methodValue = property(body, "method");
  const method =
    typeof methodValue === "string" ? methodValue.toUpperCase() : "POST";
  if (method !== "POST") return { error: "Invalid method", httpStatus: 400 };

  const generationId = optionalString(property(body, "generationId"));
  const protocolValue = property(body, "protocol");
  const model = boundedString(property(body, "model"), 160);
  const speakerId = boundedString(property(body, "speakerId"), 160);
  const timeout = property(body, "timeoutMs");
  return {
    value: {
      targetUrl: targetUrl.toString(),
      targetOrigin: `${targetUrl.origin}${targetUrl.pathname}`,
      method: "POST",
      headers: parseHeaders(property(body, "headers")),
      body: requestBody,
      chatId: "",
      generationId,
      protocol: typeof protocolValue === "string" ? protocolValue : "unknown",
      model,
      speakerId,
      streaming: property(body, "streaming") === true,
      recoverable: property(body, "recoverable") !== false,
      timeoutMs: typeof timeout === "number" ? timeout : undefined,
    },
  };
}

function normalizeModelJobCreateRequest(
  arg: unknown,
  options?: { maxBodyBytes?: number },
): NormalizeModelJobCreateResult;
function normalizeModelJobCreateRequest(
  arg?: unknown,
  { maxBodyBytes = DEFAULT_MODEL_JOB_MAX_BODY_BYTES }: {
    maxBodyBytes?: number;
  } = {},
): NormalizeModelJobCreateResult {
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return { error: "chatId is required", httpStatus: 400 };
  }
  const chatId = property(arg, "chatId");
  if (typeof chatId !== "string" || !chatId) {
    return { error: "chatId is required", httpStatus: 400 };
  }
  const targetUrl = parseTargetUrl(property(arg, "targetUrl"));
  if (!targetUrl) return { error: "Invalid target URL", httpStatus: 400 };
  const result = normalizeValue(arg, targetUrl, maxBodyBytes);
  if ("error" in result) return result;
  return { value: { ...result.value, chatId } };
}

export {
  MODEL_JOB_STATUSES,
  MODEL_JOB_TERMINAL_STATUSES,
  MODEL_JOB_FILTERS,
  DEFAULT_MODEL_JOB_MAX_BODY_BYTES,
  normalizeModelJobCreateRequest,
};