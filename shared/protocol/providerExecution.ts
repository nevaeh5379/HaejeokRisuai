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

const providerContentPartSchema = z.looseObject({
  type: z.string().optional(),
  text: z.string().optional(),
  thinking: z.string().optional(),
  image_url: z
    .object({ url: z.string(), detail: z.string().optional() })
    .optional(),
});

const providerMessageSchema = z.looseObject({
  role: z.string().optional(),
  content: z
    .union([z.string(), z.array(providerContentPartSchema)])
    .optional(),
  memo: z.string().optional(),
  name: z.string().optional(),
  reasoning_content: z.string().optional(),
  tool_calls: z.array(z.looseObject({ type: z.string().optional() })).optional(),
});

const novelAIParametersSchema = z.looseObject({
  temperature: z.number().optional(),
  max_length: z.number().optional(),
  min_length: z.number().optional(),
  top_k: z.number().optional(),
  top_p: z.number().optional(),
  top_a: z.number().optional(),
  tail_free_sampling: z.number().optional(),
  repetition_penalty: z.number().optional(),
  repetition_penalty_range: z.number().optional(),
  repetition_penalty_slope: z.number().optional(),
  repetition_penalty_frequency: z.number().optional(),
  repetition_penalty_presence: z.number().optional(),
  generate_until_sentence: z.boolean().optional(),
  use_cache: z.boolean().optional(),
  use_string: z.boolean().optional(),
  return_full_text: z.boolean().optional(),
  prefix: z.string().optional(),
  order: z.array(z.number()).optional(),
  typical_p: z.number().optional(),
  repetition_penalty_whitelist: z.array(z.number()).optional(),
  stop_sequences: z.array(z.array(z.number())).optional(),
  bad_words_ids: z.array(z.array(z.number())).optional(),
  logit_bias_exp: z
    .array(
      z.looseObject({
        sequence: z.array(z.number()).optional(),
        bias: z.number().optional(),
        ensure_sequence_finish: z.boolean().optional(),
        generate_once: z.boolean().optional(),
      }),
    )
    .optional(),
  mirostat_lr: z.number().optional(),
  mirostat_tau: z.number().optional(),
  cfg_scale: z.number().optional(),
  cfg_uc: z.string().optional(),
});

const hordeParametersSchema = z.looseObject({
  n: z.number().optional(),
  max_context_length: z.number().optional(),
  max_length: z.number().optional(),
  singleline: z.boolean().optional(),
  temperature: z.number().optional(),
  top_k: z.number().optional(),
  top_p: z.number().optional(),
});

/**
 * Concrete provider request document shared by Node provider transports.
 * Node 제공자 전송이 공유하는 구체적인 제공자 요청 문서.
 */
export const providerRequestBodySchema = z.looseObject({
  model: z.string().optional(),
  prompt: z.string().optional(),
  message: z.string().optional(),
  chat_history: z.array(providerMessageSchema).optional(),
  preamble: z.string().optional(),
  safety_mode: z.string().optional(),
  input: z
    .union([z.string(), z.array(providerMessageSchema)])
    .optional(),
  messages: z.array(providerMessageSchema).optional(),
  contents: z
    .array(z.looseObject({ role: z.string().optional(), parts: z.array(providerContentPartSchema).optional() }))
    .optional(),
  system: z
    .union([z.string(), z.array(providerContentPartSchema)])
    .optional(),
  text: z.string().optional(),
  parameters: novelAIParametersSchema.optional(),
  params: hordeParametersSchema.optional(),
  max_tokens: z.number().optional(),
  max_completion_tokens: z.number().optional(),
  max_output_tokens: z.number().optional(),
  service_tier: z.string().optional(),
  route: z.string().optional(),
  transforms: z.array(z.string()).optional(),
  provider: z
    .object({
      order: z.array(z.string()).optional(),
      only: z.array(z.string()).optional(),
      ignore: z.array(z.string()).optional(),
    })
    .optional(),
  prediction: z
    .object({
      type: z.string().optional(),
      content: z.string().optional(),
    })
    .optional(),
  n: z.number().optional(),
  temperature: z.number().optional(),
  top_p: z.number().optional(),
  top_k: z.number().optional(),
  top_a: z.number().optional(),
  frequency_penalty: z.number().optional(),
  presence_penalty: z.number().optional(),
  repetition_penalty: z.number().optional(),
  seed: z.number().optional(),
  stream: z.boolean().optional(),
  think: z.union([z.boolean(), z.string()]).optional(),
  stop: z.union([z.string(), z.array(z.string())]).optional(),
  safe_prompt: z.boolean().optional(),
  tools: z
    .array(
      z.looseObject({
        type: z.string().optional(),
        name: z.string().optional(),
        description: z.string().optional(),
        parameters: z
          .object({
            type: z.string().optional(),
            properties: z
              .record(
                z.string(),
                z.looseObject({
                  type: z.string().optional(),
                  description: z.string().optional(),
                }),
              )
              .optional(),
            required: z.array(z.string()).optional(),
          })
          .optional(),
        input_schema: z
          .object({
            type: z.string().optional(),
            properties: z
              .record(
                z.string(),
                z.looseObject({
                  type: z.string().optional(),
                  description: z.string().optional(),
                }),
              )
              .optional(),
            required: z.array(z.string()).optional(),
          })
          .optional(),
        strict: z.boolean().optional(),
      }),
    )
    .optional(),
  tool_choice: z
    .union([
      z.string(),
      z.looseObject({ type: z.string().optional(), name: z.string().optional() }),
    ])
    .optional(),
  response_format: z
    .object({
      type: z.string().optional(),
      json_schema: z
        .object({
          name: z.string().optional(),
          strict: z.boolean().optional(),
          schema: z
            .object({
              type: z.string().optional(),
              properties: z
                .record(
                  z.string(),
                  z.looseObject({
                    type: z.string().optional(),
                    description: z.string().optional(),
                  }),
                )
                .optional(),
              required: z.array(z.string()).optional(),
            })
            .optional(),
        })
        .nullable()
        .optional(),
    })
    .optional(),
  thinking: z
    .object({
      type: z.string().optional(),
      reasoning_effort: z.string().optional(),
      budget_tokens: z.number().nullable().optional(),
      display: z.string().optional(),
    })
    .optional(),
  length: z.number().optional(),
  rep_pen: z.number().optional(),
  rep_pen_slope: z.number().optional(),
  rep_pen_range: z.number().optional(),
  typical_p: z.number().optional(),
  badwords: z.string().optional(),
  stoptokens: z.string().optional(),
  logit_bias: z
    .union([z.string(), z.record(z.string(), z.number())])
    .optional(),
  logit_bias_values: z.string().optional(),
  trusted_workers: z.boolean().optional(),
  workerslow_workers: z.boolean().optional(),
  _blacklist: z.boolean().optional(),
  dry_run: z.boolean().optional(),
  models: z.array(z.string()).optional(),
  max_tokens_to_sample: z.number().optional(),
});
export type ProviderRequestBody = z.infer<typeof providerRequestBodySchema>;

export const nodeProviderExecutionPayloadSchema = z.strictObject({
  message: z.string().optional(),
  delayMs: z.number().optional(),
  body: providerRequestBodySchema.optional(),
  headers: providerHeadersSchema.optional(),
  apiKey: z.string().optional(),
  httpErrorPrefix: z.string().optional(),
});
export type NodeProviderExecutionPayload = z.infer<
  typeof nodeProviderExecutionPayloadSchema
>;

export const nodeProviderTransportPayloadSchema = z.strictObject({
  body: providerRequestBodySchema.optional(),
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

const providerFormatSchema = z
  .number()
  .int()
  .min(0)
  .max(1000);

export const nodeProviderExecutionRequestSchema = z.strictObject({
  format: providerFormatSchema,
  payload: nodeProviderExecutionPayloadSchema,
});
export type NodeProviderExecutionRequest = z.infer<
  typeof nodeProviderExecutionRequestSchema
>;
export type NodeProviderExecutionRequestInput = z.input<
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
  format: providerFormatSchema,
  payload: nodeProviderTransportPayloadSchema,
});
export type NodeProviderTransportRequest = z.infer<
  typeof nodeProviderTransportRequestSchema
>;
export type NodeProviderTransportRequestInput = z.input<
  typeof nodeProviderTransportRequestSchema
>;

const providerTransportTextSchema = z.union([
  z.string(),
  z.array(
    z.looseObject({
      type: z.string().optional(),
      text: z.string().optional(),
      thinking: z.string().optional(),
    }),
  ),
]);

const providerTransportMessageSchema = z.looseObject({
  role: z.string().optional(),
  content: providerTransportTextSchema.optional(),
  reasoning_content: providerTransportTextSchema.optional(),
  reasoning: providerTransportTextSchema.optional(),
  thinking: providerTransportTextSchema.optional(),
});

const providerTransportChoiceSchema = z.looseObject({
  index: z.number().optional(),
  text: providerTransportTextSchema.nullable().optional(),
  message: providerTransportMessageSchema.optional(),
  delta: providerTransportMessageSchema.optional(),
  finish_reason: z.string().nullable().optional(),
});

const providerTransportPartSchema = z.looseObject({
  text: z.string().optional(),
  thought: z.boolean().optional(),
  type: z.string().optional(),
  thinking: z.string().optional(),
  inlineData: z
    .object({ mimeType: z.string(), data: z.string() })
    .optional(),
  functionCall: z
    .object({
      id: z.string().optional(),
      name: z.string().optional(),
      args: z
        .record(
          z.string(),
          z.union([z.string(), z.number(), z.boolean(), z.null()]),
        )
        .nullable()
        .optional(),
    })
    .optional(),
});

const providerTransportOutputItemSchema = z.looseObject({
  type: z.string().optional(),
  text: z.string().optional(),
  content: z.array(providerTransportPartSchema).optional(),
  summary: providerTransportTextSchema.optional(),
});

const providerTransportErrorSchema = z.looseObject({
  message: z.string().optional(),
  type: z.string().optional(),
  code: z.union([z.string(), z.number()]).optional(),
  param: z.string().nullable().optional(),
});

const providerTransportResponseObjectSchema = z.looseObject({
  id: z.string().optional(),
  object: z.string().optional(),
  model: z.string().optional(),
  created: z.number().optional(),
  status: z.string().optional(),
  text: z.string().optional(),
  output: z
    .union([z.string(), z.array(providerTransportOutputItemSchema)])
    .optional(),
  output_text: providerTransportTextSchema.optional(),
  delta: providerTransportTextSchema.optional(),
  content: z
    .union([z.string(), z.array(providerTransportPartSchema)])
    .optional(),
  choices: z.array(providerTransportChoiceSchema).optional(),
  candidates: z
    .array(
      z.looseObject({
        content: z
          .object({
            parts: z.array(providerTransportPartSchema).optional(),
          })
          .optional(),
      }),
    )
    .optional(),
  message: providerTransportMessageSchema.optional(),
  data: z.array(z.string()).nullable().optional(),
  error: z.union([z.string(), providerTransportErrorSchema]).optional(),
  incomplete_details: z
    .object({ reason: z.string().optional() })
    .nullable()
    .optional(),
  response: z
    .object({
      output: z.array(providerTransportOutputItemSchema).optional(),
    })
    .optional(),
});

/**
 * Concrete provider transport response document payload.
 * 구체적인 제공자 전송 응답 문서 페이로드.
 */
export const providerTransportDataSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(providerTransportResponseObjectSchema),
  providerTransportResponseObjectSchema,
]);
export type ProviderTransportData = z.infer<
  typeof providerTransportDataSchema
>;

export const nodeProviderTransportResultSchema = z.union([
  z.strictObject({ handled: z.literal(false) }),
  z.strictObject({
    handled: z.literal(true),
    response: z.strictObject({
      ok: z.boolean(),
      status: z.number(),
      data: providerTransportDataSchema,
    }),
  }),
]);
export type NodeProviderTransportResult = z.infer<
  typeof nodeProviderTransportResultSchema
>;

type NormalizedNodeProviderRequest<TPayload> =
  | { value: { format: number; payload: TPayload }; error?: never }
  | { value?: never; error: string };

function providerRequestError(error: z.ZodError): string {
  const field = error.issues[0]?.path[0];
  if (field === "format") {
    return "format must be an integer from 0 to 1000";
  }
  if (field === "payload") return "payload must be an object";
  return "Request body must be an object";
}

/**
 * Validates and normalizes a provider execution request.
 * 제공자 실행 요청을 검증하고 정규화한다.
 *
 * @param input - Raw provider execution request. 원시 제공자 실행 요청.
 * @returns Normalized request or a validation error. 정규화된 요청 또는 검증 오류.
 */
function normalizeNodeProviderExecutionRequest(
  input: NodeProviderExecutionRequestInput | undefined,
): NormalizedNodeProviderRequest<NodeProviderExecutionPayload> {
  const parsed = nodeProviderExecutionRequestSchema.safeParse(input);
  if (!parsed.success) return { error: providerRequestError(parsed.error) };
  return { value: parsed.data };
}

/**
 * Validates and normalizes a provider transport request.
 * 제공자 전송 요청을 검증하고 정규화한다.
 *
 * @param input - Raw provider transport request. 원시 제공자 전송 요청.
 * @returns Normalized request or a validation error. 정규화된 요청 또는 검증 오류.
 */
function normalizeNodeProviderTransportRequest(
  input: NodeProviderTransportRequestInput | undefined,
): NormalizedNodeProviderRequest<NodeProviderTransportPayload> {
  const parsed = nodeProviderTransportRequestSchema.safeParse(input);
  if (!parsed.success) return { error: providerRequestError(parsed.error) };
  return { value: parsed.data };
}

export {
  normalizeNodeProviderExecutionRequest,
  normalizeNodeProviderTransportRequest,
};
