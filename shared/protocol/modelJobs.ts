import type { JsonObject } from "./json.ts";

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
("use strict");

const MODEL_JOB_STATUSES: readonly ["running", "done", "failed", "aborted"] =
  Object.freeze(["running", "done", "failed", "aborted"]);
const MODEL_JOB_TERMINAL_STATUSES: readonly ["done", "failed", "aborted"] =
  Object.freeze(["done", "failed", "aborted"]);
const MODEL_JOB_FILTERS: readonly ["active", "unclaimed", "running"] =
  Object.freeze(["active", "unclaimed", "running"]);
const DEFAULT_MODEL_JOB_MAX_BODY_BYTES: number = 16 * 1024 * 1024;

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
  const body =
    arg && typeof arg === "object" && !Array.isArray(arg)
      ? (arg as JsonObject)
      : {};
  const chatId = typeof body.chatId === "string" ? body.chatId : "";
  if (!chatId) return { error: "chatId is required", httpStatus: 400 };

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(String(body.targetUrl || ""));
  } catch {
    return { error: "Invalid target URL", httpStatus: 400 };
  }
  if (!["http:", "https:"].includes(parsedUrl.protocol)) {
    return { error: "Invalid target URL", httpStatus: 400 };
  }

  const method =
    typeof body.method === "string" ? body.method.toUpperCase() : "POST";
  if (method !== "POST") return { error: "Invalid method", httpStatus: 400 };

  const requestBody = typeof body.body === "string" ? body.body : "";
  if (Buffer.byteLength(requestBody, "utf8") > maxBodyBytes) {
    return { error: "Request body too large", httpStatus: 413 };
  }

  const headers =
    body.headers &&
    typeof body.headers === "object" &&
    !Array.isArray(body.headers)
      ? (body.headers as Record<string, string>)
      : undefined;

  return {
    value: {
      targetUrl: parsedUrl.toString(),
      targetOrigin: `${parsedUrl.origin}${parsedUrl.pathname}`,
      method,
      headers,
      body: requestBody,
      chatId,
      generationId:
        typeof body.generationId === "string" ? body.generationId : null,
      protocol: typeof body.protocol === "string" ? body.protocol : "unknown",
      model: typeof body.model === "string" ? body.model.slice(0, 160) : null,
      speakerId:
        typeof body.speakerId === "string" ? body.speakerId.slice(0, 160) : null,
      streaming: body.streaming === true,
      recoverable: body.recoverable !== false,
      timeoutMs: typeof body.timeoutMs === "number" ? body.timeoutMs : undefined,
    },
  };
}

export {
  MODEL_JOB_STATUSES,
  MODEL_JOB_TERMINAL_STATUSES,
  MODEL_JOB_FILTERS,
  DEFAULT_MODEL_JOB_MAX_BODY_BYTES,
  normalizeModelJobCreateRequest,
};
