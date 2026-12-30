import { z } from "zod";

import type { ProviderRoute } from "../chat/providerRouting.ts";

const providerRouteValues = [
  "openai",
  "openai-responses",
  "openai-legacy",
  "anthropic",
  "google",
  "novelai",
  "novellist",
  "cohere",
  "ooba-legacy",
  "ooba",
  "plugin",
  "kobold",
  "ollama",
  "horde",
  "webllm",
  "echo",
] as const satisfies readonly ProviderRoute[];

const providerRouteSchema = z.enum(providerRouteValues);

const providerHeadersSchema = z.record(z.string(), z.string());

export const nodeProviderExecutionPayloadSchema = z.strictObject({
  message: z.string().optional(),
  delayMs: z.number().optional(),
  body: z.unknown().optional(),
  headers: providerHeadersSchema.optional(),
  apiKey: z.string().optional(),
  httpErrorPrefix: z.string().optional(),
});
export type NodeProviderExecutionPayload = z.infer<
  typeof nodeProviderExecutionPayloadSchema
>;

export const nodeProviderTransportPayloadSchema = z.strictObject({
  body: z.unknown().optional(),
  headers: providerHeadersSchema.optional(),
  modelId: z.string().optional(),
  apiKey: z.string().optional(),
  variant: z.enum(["kayra", "clio"]).optional(),
  api: z
    .enum([
      "chat",
      "responses",
      "messages",
      "legacy",
      "native",
      "openai-chat",
      "anthropic",
    ])
    .optional(),
  subscription: z.boolean().optional(),
});
export type NodeProviderTransportPayload = z.infer<
  typeof nodeProviderTransportPayloadSchema
>;

export const nodeProviderExecutionRequestSchema = z.strictObject({
  format: z.number(),
  /** Provider-specific request document, forwarded as opaque JSON. */
  payload: nodeProviderExecutionPayloadSchema,
});
export type NodeProviderExecutionRequest = z.infer<
  typeof nodeProviderExecutionRequestSchema
>;

const chatResponseExtrasShape = {
  noRetry: z.boolean().optional(),
  special: z.strictObject({ emotion: z.string().optional() }).optional(),
  model: z.string().optional(),
};

export const nodeProviderSerializableResponseSchema = z.union([
  z.strictObject({
    type: z.literal("success"),
    result: z.string(),
    ...chatResponseExtrasShape,
  }),
  z.strictObject({
    type: z.literal("fail"),
    result: z.string(),
    failByServerError: z.boolean().optional(),
    ...chatResponseExtrasShape,
  }),
]);
export type NodeProviderSerializableResponse = z.infer<
  typeof nodeProviderSerializableResponseSchema
>;

export const nodeProviderExecutionResultSchema = z.union([
  z.strictObject({ handled: z.literal(false) }),
  z.strictObject({
    handled: z.literal(true),
    response: nodeProviderSerializableResponseSchema,
  }),
]);
export type NodeProviderExecutionResult = z.infer<
  typeof nodeProviderExecutionResultSchema
>;

export const nodeProviderCapabilitiesSchema = z.strictObject({
  formats: z.array(z.number()),
  routes: z.array(providerRouteSchema),
  transportFormats: z.array(z.number()).optional(),
});
export type NodeProviderCapabilities = z.infer<
  typeof nodeProviderCapabilitiesSchema
>;

export const nodeProviderTransportRequestSchema = z.strictObject({
  format: z.number(),
  /** Provider-specific request document, forwarded as opaque JSON. */
  payload: nodeProviderTransportPayloadSchema,
});
export type NodeProviderTransportRequest = z.infer<
  typeof nodeProviderTransportRequestSchema
>;

export const nodeProviderTransportResultSchema = z.union([
  z.strictObject({ handled: z.literal(false) }),
  z.strictObject({
    handled: z.literal(true),
    response: z.strictObject({
      ok: z.boolean(),
      status: z.number(),
      data: z.unknown(),
    }),
  }),
]);
export type NodeProviderTransportResult = z.infer<
  typeof nodeProviderTransportResultSchema
>;

type NormalizedNodeProviderRequest<TPayload> =
  | { value: { format: number; payload: TPayload }; error?: never }
  | { value?: never; error: string };

const rawProviderExecutionRequestSchema = z.strictObject({
  format: z.unknown().optional(),
  payload: z.unknown().optional(),
});

function parseFormat(value: unknown): number | null {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > 1000
  ) {
    return null;
  }
  return value;
}

function normalizeNodeProviderRequest<TPayload>(
  input: unknown,
  payloadSchema: z.ZodType<TPayload>,
): NormalizedNodeProviderRequest<TPayload> {
  if (Array.isArray(input)) {
    return { error: "Request body must be an object" };
  }
  const parsed = rawProviderExecutionRequestSchema.safeParse(input);
  if (!parsed.success) {
    return { error: "Request body must be an object" };
  }

  const format = parseFormat(parsed.data.format);
  if (format === null) {
    return { error: "format must be an integer from 0 to 1000" };
  }
  const payload = payloadSchema.safeParse(parsed.data.payload);
  if (!payload.success) return { error: "payload must be an object" };

  return { value: { format, payload: payload.data } };
}

function normalizeNodeProviderExecutionRequest(
  input?: unknown,
): NormalizedNodeProviderRequest<NodeProviderExecutionPayload> {
  return normalizeNodeProviderRequest(input, nodeProviderExecutionPayloadSchema);
}

function normalizeNodeProviderTransportRequest(
  input?: unknown,
): NormalizedNodeProviderRequest<NodeProviderTransportPayload> {
  return normalizeNodeProviderRequest(input, nodeProviderTransportPayloadSchema);
}

export {
  normalizeNodeProviderExecutionRequest,
  normalizeNodeProviderTransportRequest,
};
