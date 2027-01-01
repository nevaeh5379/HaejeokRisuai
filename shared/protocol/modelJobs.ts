import { z } from "zod";

const MODEL_JOB_STATUSES: readonly ["running", "done", "failed", "aborted"] =
  Object.freeze(["running", "done", "failed", "aborted"]);
const MODEL_JOB_TERMINAL_STATUSES: readonly ["done", "failed", "aborted"] =
  Object.freeze(["done", "failed", "aborted"]);
const MODEL_JOB_FILTERS: readonly ["active", "unclaimed", "running"] =
  Object.freeze(["active", "unclaimed", "running"]);
const DEFAULT_MODEL_JOB_MAX_BODY_BYTES: number = 16 * 1024 * 1024;

export const modelJobStatusSchema = z.enum(MODEL_JOB_STATUSES);
export const terminalModelJobStatusSchema = z.enum(MODEL_JOB_TERMINAL_STATUSES);
export const modelJobFilterSchema = z.enum(MODEL_JOB_FILTERS);

export type ModelJobStatus = z.infer<typeof modelJobStatusSchema>;
export type TerminalModelJobStatus = z.infer<
  typeof terminalModelJobStatusSchema
>;
export type ModelJobFilter = z.infer<typeof modelJobFilterSchema>;

const MODEL_JOB_TEXT_LIMIT = 160;

const boundedOptionalTextSchema = (maxLength: number) =>
  z
    .string()
    .transform((value) => value.slice(0, maxLength))
    .optional();

export const createModelJobRequestSchema = z.object({
  targetUrl: z.url({ protocol: /^https?$/ }),
  method: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  body: z.string().optional(),
  chatId: z.string().min(1),
  generationId: z.string().optional(),
  protocol: z.string().optional(),
  model: boundedOptionalTextSchema(MODEL_JOB_TEXT_LIMIT),
  speakerId: boundedOptionalTextSchema(MODEL_JOB_TEXT_LIMIT),
  streaming: z.boolean().optional(),
  recoverable: z.boolean().optional(),
  timeoutMs: z.number().optional(),
});
export type CreateModelJobRequest = z.infer<
  typeof createModelJobRequestSchema
>;

export const normalizedCreateModelJobRequestSchema = z.strictObject({
  targetUrl: z.string(),
  targetOrigin: z.string(),
  method: z.literal("POST"),
  headers: z.record(z.string(), z.string()).optional(),
  body: z.string(),
  chatId: z.string().min(1),
  generationId: z.string().nullable(),
  protocol: z.string(),
  model: z.string().nullable(),
  speakerId: z.string().nullable(),
  streaming: z.boolean(),
  recoverable: z.boolean(),
  timeoutMs: z.number().optional(),
});
export type NormalizedCreateModelJobRequest = z.infer<
  typeof normalizedCreateModelJobRequestSchema
>;

export const durableModelJobRecordSchema = z.strictObject({
  id: z.string(),
  chatId: z.string(),
  generationId: z.string().nullable(),
  protocol: z.string(),
  model: z.string().nullable(),
  speakerId: z.string().nullable(),
  targetOrigin: z.string().optional(),
  streaming: z.boolean(),
  recoverable: z.boolean(),
  status: modelJobStatusSchema,
  upstreamStatus: z.number().nullable(),
  contentType: z.string().nullable().optional(),
  error: z.string().nullable(),
  createdAt: z.number(),
  endedAt: z.number().nullable().optional(),
  bytes: z.number().optional(),
  claimed: z.boolean().optional(),
  sourceClientId: z.string().nullable().optional(),
});
export type DurableModelJobRecord = z.infer<
  typeof durableModelJobRecordSchema
>;

export const createModelJobResponseSchema = z.strictObject({
  jobId: z.string(),
});
export type CreateModelJobResponse = z.infer<
  typeof createModelJobResponseSchema
>;

export const listModelJobsResponseSchema = z.strictObject({
  jobs: z.array(durableModelJobRecordSchema),
});
export type ListModelJobsResponse = z.infer<typeof listModelJobsResponseSchema>;

export type NormalizeModelJobCreateResult =
  | {
      value: NormalizedCreateModelJobRequest;
      error?: never;
      httpStatus?: never;
    }
  | { value?: never; error: string; httpStatus: number };

function normalizeError(error: z.ZodError): NormalizeModelJobCreateResult {
  const field = error.issues[0]?.path.at(0) ?? null;
  if (field === "targetUrl") {
    return { error: "Invalid target URL", httpStatus: 400 };
  }
  if (field === "method") {
    return { error: "Invalid method", httpStatus: 400 };
  }
  if (field === null || field === "chatId") {
    return { error: "chatId is required", httpStatus: 400 };
  }
  return { error: "Invalid request body", httpStatus: 400 };
}

function buildNormalizedRequest(
  request: CreateModelJobRequest,
  targetUrl: URL,
  body: string,
): NormalizedCreateModelJobRequest {
  return {
    targetUrl: targetUrl.toString(),
    targetOrigin: `${targetUrl.origin}${targetUrl.pathname}`,
    method: "POST",
    headers: request.headers,
    body,
    chatId: request.chatId,
    generationId: request.generationId ?? null,
    protocol: request.protocol ?? "unknown",
    model: request.model ?? null,
    speakerId: request.speakerId ?? null,
    streaming: request.streaming === true,
    recoverable: request.recoverable !== false,
    timeoutMs: request.timeoutMs,
  };
}

/**
 * Validates and normalizes a durable model-job creation request.
 * 내구성 모델 잡 생성 요청을 검증하고 정규화한다.
 *
 * @param arg - Raw model-job create request. 원시 모델 잡 생성 요청.
 * @param options - Body size limit overrides. 본문 크기 제한 재정의.
 * @returns Normalized request or a client error. 정규화된 요청 또는 클라이언트 오류.
 */
function normalizeModelJobCreateRequest(
  arg: CreateModelJobRequest | undefined,
  { maxBodyBytes = DEFAULT_MODEL_JOB_MAX_BODY_BYTES }: {
    maxBodyBytes?: number;
  } = {},
): NormalizeModelJobCreateResult {
  const parsed = createModelJobRequestSchema.safeParse(arg);
  if (!parsed.success) return normalizeError(parsed.error);
  const request = parsed.data;
  const requestBody = request.body ?? "";
  if (Buffer.byteLength(requestBody, "utf8") > maxBodyBytes) {
    return { error: "Request body too large", httpStatus: 413 };
  }
  const method = (request.method ?? "POST").toUpperCase();
  if (method !== "POST") return { error: "Invalid method", httpStatus: 400 };
  const targetUrl = new URL(request.targetUrl);
  return { value: buildNormalizedRequest(request, targetUrl, requestBody) };
}

export {
  MODEL_JOB_STATUSES,
  MODEL_JOB_TERMINAL_STATUSES,
  MODEL_JOB_FILTERS,
  DEFAULT_MODEL_JOB_MAX_BODY_BYTES,
  normalizeModelJobCreateRequest,
};
