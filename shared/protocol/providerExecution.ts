import { z } from "zod";

import type { ProviderRoute } from "../chat/providerRouting.ts";
import {
  hydrateRequestToolArgsFromEnvelope,
  serializeProviderRequestBody,
} from "./boundaries/providerExecution.ts";
import { jsonSchemaNodeSchema } from "./domain/jsonSchema.ts";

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

const providerJsonSchemaSchema = jsonSchemaNodeSchema;

const providerImageUrlObjectSchema = z.object({
  url: z.string(),
  detail: z.string().optional(),
});

const providerCacheControlSchema = z.object({
  type: z.string(),
  ttl: z.string().optional(),
});

const providerImageSourceSchema = z.object({
  type: z.string(),
  media_type: z.string(),
  data: z.string(),
});

/**
 * Response annotation metadata returned by OpenAI Responses API models.
 * OpenAI Responses API 모델이 반환하는 응답 주석 메타데이터 스키마.
 */
export const providerAnnotationSchema = z.object({
  type: z.string(),
  url: z.string().optional(),
  title: z.string().optional(),
  file_id: z.string().optional(),
  filename: z.string().optional(),
  container_id: z.string().optional(),
  index: z.number().optional(),
  start_index: z.number().optional(),
  end_index: z.number().optional(),
});

/**
 * Structured reasoning summary item returned by reasoning-capable providers.
 * 추론 지원 제공자가 반환하는 구조화 추론 요약 항목 스키마.
 */
export const providerReasoningEntrySchema = z.object({
  type: z.string().optional(),
  text: z.string().optional(),
  summary_text: z.string().optional(),
  reasoning_text: z.string().optional(),
  reasoning: z.string().optional(),
});

/**
 * Flexible reasoning payload (plain string, single entry, or mixed list).
 * 유연한 추론 페이로드 스키마(단순 문자열, 단일 항목 또는 혼합 배열).
 */
export const providerReasoningValueSchema = z.union([
  z.string(),
  z.array(z.union([z.string(), providerReasoningEntrySchema])),
  providerReasoningEntrySchema,
]);

/**
 * Inline base64 media payload returned in Google Gemini content parts.
 * Google Gemini 콘텐츠 파트에 포함되는 인라인 base64 미디어 페이로드 스키마.
 */
export const providerInlineDataSchema = z.object({
  mimeType: z.string(),
  data: z.string(),
});

const providerFunctionCallSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
});
export type ProviderFunctionCall = z.infer<
  typeof providerFunctionCallSchema
> & {
  args?: object | null;
};

const providerFunctionResponseSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
});
export type ProviderFunctionResponse = z.infer<
  typeof providerFunctionResponseSchema
> & {
  response?: string | object | null;
};

const providerContentPartSchema = z.object({
  type: z.string().optional(),
  text: z.string().optional(),
  thinking: z.string().optional(),
  image_url: z.union([z.string(), providerImageUrlObjectSchema]).optional(),
  detail: z.string().optional(),
  file_data: z.string().optional(),
  filename: z.string().optional(),
  annotations: z.array(providerAnnotationSchema).optional(),
  refusal: z.string().optional(),
  cache_control: providerCacheControlSchema.optional(),
  source: providerImageSourceSchema.optional(),
  id: z.string().optional(),
  name: z.string().optional(),
  tool_use_id: z.string().optional(),
  get content() {
    return z.array(providerContentPartSchema).optional();
  },
  thought: z.boolean().optional(),
  thoughtSignature: z.string().optional(),
  inlineData: providerInlineDataSchema.optional(),
  functionCall: providerFunctionCallSchema.optional(),
  functionResponse: providerFunctionResponseSchema.optional(),
});
export type ProviderContentPart = Omit<
  z.infer<typeof providerContentPartSchema>,
  "content" | "functionCall" | "functionResponse"
> & {
  input?: object | null;
  content?: ProviderContentPart[];
  functionCall?: ProviderFunctionCall;
  functionResponse?: ProviderFunctionResponse;
};

/**
 * Function call descriptor embedded inside an OpenAI-compatible tool call.
 * OpenAI 호환 도구 호출 내부에 포함되는 함수 호출 명세 스키마.
 */
export const providerToolCallFunctionSchema = z.object({
  name: z.string().optional(),
  arguments: z.string().optional(),
});

/**
 * OpenAI-compatible tool call entry returned in chat completion responses.
 * 채팅 완성 응답에 포함되는 OpenAI 호환 도구 호출 항목 스키마.
 */
export const providerToolCallSchema = z.object({
  id: z.string().optional(),
  type: z.string().optional(),
  function: providerToolCallFunctionSchema.optional(),
});

const providerFunctionSpecSchema = z.object({
  name: z.string(),
  description: z.string().optional(),
  parameters: providerJsonSchemaSchema.optional(),
  strict: z.boolean().optional(),
});

const providerMessageSchema = z.object({
  role: z.string().optional(),
  content: z
    .union([
      z.string(),
      z.array(providerContentPartSchema),
      providerReasoningValueSchema,
    ])
    .nullable()
    .optional(),
  message: z.string().optional(),
  memo: z.string().optional(),
  name: z.string().optional(),
  removable: z.boolean().optional(),
  attr: z.array(z.string()).optional(),
  prefix: z.boolean().optional(),
  reasoning_content: z.string().optional(),
  tool_call_id: z.string().optional(),
  tool_calls: z.array(providerToolCallSchema).optional(),
  function: providerFunctionSpecSchema.optional(),
  function_call: providerToolCallFunctionSchema.optional(),
  type: z.string().optional(),
  id: z.string().optional(),
  call_id: z.string().optional(),
  arguments: z.string().optional(),
  status: z.string().optional(),
  output: z.string().optional(),
  summary: providerReasoningValueSchema.nullable().optional(),
  text: z.string().optional(),
  summary_text: z.string().optional(),
  reasoning_text: z.string().optional(),
  reasoning: z.string().optional(),
});

export type ProviderMessage = Omit<z.infer<typeof providerMessageSchema>, "content" | "tool_calls"> & {
  content?: string | ProviderContentPart[] | z.infer<typeof providerReasoningValueSchema> | null;
  tool_calls?: { id?: string; type?: string; function?: { name?: string; arguments?: string | object } }[];
};

const novelAILogitBiasEntrySchema = z.object({
  sequence: z.array(z.number()).optional(),
  bias: z.number().optional(),
  ensure_sequence_finish: z.boolean().optional(),
  generate_once: z.boolean().optional(),
});

const novelAIParametersSchema = z.object({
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
  logit_bias_exp: z.array(novelAILogitBiasEntrySchema).optional(),
  mirostat_lr: z.number().optional(),
  mirostat_tau: z.number().optional(),
  cfg_scale: z.number().optional(),
  cfg_uc: z.string().optional(),
});

const hordeParametersSchema = z.object({
  n: z.number().optional(),
  max_context_length: z.number().optional(),
  max_length: z.number().optional(),
  singleline: z.boolean().optional(),
  temperature: z.number().optional(),
  top_k: z.number().optional(),
  top_p: z.number().optional(),
});

const providerContentEntrySchema = z.object({
  role: z.string().optional(),
  parts: z.array(providerContentPartSchema).optional(),
});

const providerToolSchema = z.object({
  type: z.string().optional(),
  name: z.string().optional(),
  description: z.string().optional(),
  parameters: providerJsonSchemaSchema.optional(),
  input_schema: providerJsonSchemaSchema.optional(),
  strict: z.boolean().optional(),
  function: providerFunctionSpecSchema.optional(),
});

const googleToolsSchema = z.object({
  functionDeclarations: z.array(
    z.object({
      name: z.string(),
      description: z.string().optional(),
      parameters: providerJsonSchemaSchema.optional(),
    }),
  ),
});

const providerToolChoiceSchema = z.union([
  z.string(),
  z.object({
    type: z.string().optional(),
    name: z.string().optional(),
  }),
]);

const providerResponseFormatSchema = z.object({
  type: z.string().optional(),
  json_schema: z
    .object({
      name: z.string().optional(),
      strict: z.boolean().optional(),
      schema: providerJsonSchemaSchema.optional(),
    })
    .nullable()
    .optional(),
});

const providerResponsesTextSchema = z.object({
  format: z
    .object({
      type: z.string().optional(),
      name: z.string().optional(),
      description: z.string().optional(),
      schema: providerJsonSchemaSchema.optional(),
      strict: z.boolean().optional(),
    })
    .optional(),
  verbosity: z.string().optional(),
});

const googleGenerationConfigSchema = z.object({
  thinkingBudget: z.number().optional(),
  thinkingConfig: z
    .object({
      thinkingBudget: z.number().optional(),
      thinkingLevel: z.string().optional(),
      includeThoughts: z.boolean().optional(),
    })
    .optional(),
  responseModalities: z.array(z.string()).optional(),
  mediaResolution: z.string().optional(),
  maxOutputTokens: z.number().optional(),
  temperature: z.number().optional(),
  topP: z.number().optional(),
  topK: z.number().optional(),
  presencePenalty: z.number().optional(),
  frequencyPenalty: z.number().optional(),
  response_mime_type: z.string().optional(),
  response_schema: providerJsonSchemaSchema.optional(),
});

const googleSafetySettingSchema = z.object({
  category: z.string(),
  threshold: z.string(),
});

const googleSystemInstructionSchema = z.object({
  parts: z.array(z.object({ text: z.string() })),
});

/**
 * Per-modality token count entry in Google Gemini usage metadata.
 * Google Gemini 사용량 메타데이터의 모달리티별 토큰 수 항목 스키마.
 */
export const providerUsageTokenDetailSchema = z.object({
  modality: z.string().optional(),
  tokenCount: z.number().optional(),
});

/**
 * Usage metadata block returned by Google Gemini responses.
 * Google Gemini 응답이 반환하는 사용량 메타데이터 블록 스키마.
 */
export const googleUsageMetadataSchema = z.object({
  promptTokenCount: z.number().optional(),
  cachedContentTokenCount: z.number().optional(),
  candidatesTokenCount: z.number().optional(),
  toolUsePromptTokenCount: z.number().optional(),
  thoughtsTokenCount: z.number().optional(),
  totalTokenCount: z.number().optional(),
  trafficType: z.string().optional(),
  promptTokensDetails: z.array(providerUsageTokenDetailSchema).optional(),
  cacheTokensDetails: z.array(providerUsageTokenDetailSchema).optional(),
  candidatesTokensDetails: z.array(providerUsageTokenDetailSchema).optional(),
  toolUsePromptTokensDetails: z.array(providerUsageTokenDetailSchema).optional(),
});

/**
 * Model lifecycle status metadata returned by Google Gemini responses.
 * Google Gemini 응답이 반환하는 모델 수명 주기 상태 메타데이터 스키마.
 */
export const googleModelStatusSchema = z.object({
  modelStage: z.string().optional(),
  retirementTime: z.string().optional(),
  message: z.string().optional(),
});

/**
 * Safety rating entry returned in Google Gemini prompt feedback.
 * Google Gemini 프롬프트 피드백에 포함되는 안전 등급 항목 스키마.
 */
export const googleSafetyRatingSchema = z.object({
  category: z.string().optional(),
  probability: z.string().optional(),
  blocked: z.boolean().optional(),
  severity: z.string().optional(),
  probabilityScore: z.number().optional(),
  severityScore: z.number().optional(),
});

/**
 * Prompt feedback block returned by Google Gemini responses.
 * Google Gemini 응답이 반환하는 프롬프트 피드백 블록 스키마.
 */
export const googlePromptFeedbackSchema = z.object({
  blockReason: z.string().optional(),
  blockReasonMessage: z.string().optional(),
  safetyRatings: z.array(googleSafetyRatingSchema).optional(),
});

/**
 * Concrete provider request document shared by Node provider transports.
 * Node 제공자 전송이 공유하는 구체적인 제공자 요청 문서.
 */
export const providerRequestBodySchema = z.object({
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
  contents: z.array(providerContentEntrySchema).optional(),
  system: z
    .union([z.string(), z.array(providerContentPartSchema)])
    .optional(),
  systemInstruction: googleSystemInstructionSchema.optional(),
  generation_config: googleGenerationConfigSchema.optional(),
  generationConfig: googleGenerationConfigSchema.optional(),
  toolConfig: z.object({
    functionCallingConfig: z.object({
      mode: z.string().optional(),
      allowedFunctionNames: z.array(z.string()).optional(),
    }).optional(),
  }).optional(),
  cachedContent: z.string().optional(),
  safetySettings: z.array(googleSafetySettingSchema).optional(),
  text: z.union([z.string(), providerResponsesTextSchema]).optional(),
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
  k: z.number().optional(),
  p: z.number().optional(),
  frequency_penalty: z.number().optional(),
  presence_penalty: z.number().optional(),
  repetition_penalty: z.number().optional(),
  repetition_penalty_range: z.number().optional(),
  seed: z.number().optional(),
  store: z.boolean().optional(),
  stream: z.boolean().optional(),
  stream_options: z.object({ include_usage: z.boolean().optional() }).optional(),
  parallel_tool_calls: z.boolean().optional(),
  reasoning_effort: z.string().optional(),
  verbosity: z.string().optional(),
  user: z.string().optional(),
  modalities: z.array(z.string()).optional(),
  instructions: z.string().optional(),
  previous_response_id: z.string().optional(),
  truncation: z.string().optional(),
  include: z.array(z.string()).optional(),
  background: z.boolean().optional(),
  prompt_cache_key: z.string().optional(),
  safety_identifier: z.string().optional(),
  metadata: z.record(z.string(), z.string()).optional(),
  think: z.union([z.boolean(), z.string()]).optional(),
  stop: z.union([z.string(), z.array(z.string())]).optional(),
  stop_sequences: z.array(z.string()).optional(),
  safe_prompt: z.boolean().optional(),
  anthropic_version: z.string().optional(),
  output_config: z.object({ effort: z.string().optional() }).optional(),
  reasoning: z.object({ effort: z.string().optional(), summary: z.string().optional() }).optional(),
  tools: z.union([z.array(providerToolSchema), googleToolsSchema]).optional(),
  tool_choice: providerToolChoiceSchema.optional(),
  response_format: providerResponseFormatSchema.optional(),
  thinking: z.object({
    type: z.string().optional(),
    reasoning_effort: z.string().optional(),
    budget_tokens: z.number().nullable().optional(),
    display: z.string().optional(),
  }).optional(),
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
  mode: z.string().optional(),
  turn_template: z.string().optional(),
  name1_instruct: z.string().optional(),
  name2_instruct: z.string().optional(),
  context_instruct: z.string().optional(),
  system_message: z.string().optional(),
  name1: z.string().optional(),
  name2: z.string().optional(),
  context: z.string().optional(),
  greeting: z.string().optional(),
  chat_instruct_command: z.string().optional(),
  preset: z.string().optional(),
  tokenizer: z.string().optional(),
  min_p: z.number().optional(),
  tfs: z.number().optional(),
  epsilon_cutoff: z.number().optional(),
  eta_cutoff: z.number().optional(),
  guidance_scale: z.number().optional(),
  negative_prompt: z.string().optional(),
  penalty_alpha: z.number().optional(),
  mirostat_mode: z.number().optional(),
  mirostat_tau: z.number().optional(),
  mirostat_eta: z.number().optional(),
  temperature_last: z.boolean().optional(),
  do_sample: z.boolean().optional(),
  encoder_repetition_penalty: z.number().optional(),
  no_repeat_ngram_size: z.number().optional(),
  min_length: z.number().optional(),
  num_beams: z.number().optional(),
  length_penalty: z.number().optional(),
  early_stopping: z.boolean().optional(),
  truncation_length: z.number().optional(),
  max_tokens_second: z.number().optional(),
  custom_token_bans: z.string().optional(),
  auto_max_new_tokens: z.boolean().optional(),
  ban_eos_token: z.boolean().optional(),
  add_bos_token: z.boolean().optional(),
  skip_special_tokens: z.boolean().optional(),
  grammar_string: z.string().optional(),
});
export type ProviderToolSpec = Omit<z.infer<typeof providerToolSchema>, "parameters" | "input_schema" | "function"> & {
  parameters?: object | null;
  input_schema?: object | null;
  function?: { name?: string; description?: string; parameters?: object | null; strict?: boolean };
};

export type ProviderRequestBody = Omit<z.infer<typeof providerRequestBodySchema>, "chat_history" | "input" | "messages" | "contents" | "system" | "tools"> & {
  chat_history?: ProviderMessage[];
  input?: string | ProviderMessage[];
  messages?: ProviderMessage[];
  contents?: { role?: string; parts?: ProviderContentPart[] }[];
  system?: string | ProviderContentPart[];
  tools?: ProviderToolSpec[] | { functionDeclarations: { name: string; description?: string; parameters?: object | null }[] };
};

export const nodeProviderExecutionPayloadSchema = z.strictObject({
  message: z.string().optional(),
  delayMs: z.number().optional(),
  body: providerRequestBodySchema.optional(),
  headers: providerHeadersSchema.optional(),
  apiKey: z.string().optional(),
  httpErrorPrefix: z.string().optional(),
});
export type NodeProviderExecutionPayload = Omit<
  z.infer<typeof nodeProviderExecutionPayloadSchema>,
  "body"
> & {
  body?: ProviderRequestBody;
};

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
export type NodeProviderTransportPayload = Omit<
  z.infer<typeof nodeProviderTransportPayloadSchema>,
  "body"
> & {
  body?: ProviderRequestBody;
};

const providerFormatSchema = z
  .number()
  .int()
  .min(0)
  .max(1000);

export const nodeProviderExecutionRequestSchema = z.strictObject({
  format: providerFormatSchema,
  payload: nodeProviderExecutionPayloadSchema,
});
export type NodeProviderExecutionRequest = {
  format: number;
  payload: NodeProviderExecutionPayload;
};
export type NodeProviderExecutionRequestInput = NodeProviderExecutionRequest;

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
export type NodeProviderTransportRequest = {
  format: number;
  payload: NodeProviderTransportPayload;
};
export type NodeProviderTransportRequestInput = NodeProviderTransportRequest;

const providerTransportTextSchema = z.union([
  z.string(),
  z.array(
    z.object({
      type: z.string().optional(),
      text: z.string().optional(),
      thinking: z.string().optional(),
    }),
  ),
]);

const providerTransportMessageSchema = z.object({
  role: z.string().optional(),
  name: z.string().optional(),
  content: providerTransportTextSchema.optional(),
  reasoning_content: providerTransportTextSchema.optional(),
  reasoning: providerTransportTextSchema.optional(),
  thinking: providerTransportTextSchema.optional(),
  tool_calls: z.array(providerToolCallSchema).optional(),
});

const providerTransportChoiceSchema = z.object({
  index: z.number().optional(),
  text: providerTransportTextSchema.nullable().optional(),
  message: providerTransportMessageSchema.optional(),
  delta: providerTransportMessageSchema.optional(),
  reasoning_content: z.string().nullable().optional(),
  finish_reason: z.string().nullable().optional(),
});

const providerTransportPartSchema = z.object({
  text: z.string().optional(),
  thought: z.boolean().optional(),
  thoughtSignature: z.string().optional(),
  type: z.string().optional(),
  thinking: z.string().optional(),
  id: z.string().optional(),
  name: z.string().optional(),
  refusal: z.string().optional(),
  annotations: z.array(providerAnnotationSchema).optional(),
  summary_text: providerReasoningValueSchema.nullable().optional(),
  reasoning_text: providerReasoningValueSchema.nullable().optional(),
  reasoning: providerReasoningValueSchema.nullable().optional(),
  summary: providerReasoningValueSchema.nullable().optional(),
  inlineData: providerInlineDataSchema.optional(),
  functionCall: providerFunctionCallSchema.optional(),
});
export type ProviderTransportPart = Omit<
  z.infer<typeof providerTransportPartSchema>,
  "functionCall"
> & {
  input?: object | null;
  functionCall?: ProviderFunctionCall;
};

const providerTransportOutputItemSchema = z.object({
  type: z.string().optional(),
  id: z.string().optional(),
  call_id: z.string().optional(),
  name: z.string().optional(),
  arguments: z.string().optional(),
  status: z.string().optional(),
  role: z.string().optional(),
  text: z.string().optional(),
  content: z.array(providerTransportPartSchema).optional(),
  summary: providerReasoningValueSchema.nullable().optional(),
  summary_text: z.string().optional(),
  reasoning_text: z.string().optional(),
  reasoning: z.string().optional(),
});
export type ProviderTransportOutputItem = Omit<
  z.infer<typeof providerTransportOutputItemSchema>,
  "content"
> & {
  content?: ProviderTransportPart[];
};

const providerTransportErrorSchema = z.object({
  message: z.string().optional(),
  type: z.string().optional(),
  code: z.union([z.string(), z.number()]).optional(),
  param: z.string().nullable().optional(),
});

const providerTransportResponseObjectSchema = z.object({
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
      z.object({
        content: z
          .object({
            parts: z.array(providerTransportPartSchema).optional(),
          })
          .optional(),
      }),
    )
    .optional(),
  usageMetadata: googleUsageMetadataSchema.optional(),
  modelStatus: googleModelStatusSchema.optional(),
  promptFeedback: googlePromptFeedbackSchema.optional(),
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

export type ProviderTransportResponseObject = Omit<
  z.infer<typeof providerTransportResponseObjectSchema>,
  "output" | "content" | "candidates" | "response"
> & {
  output?: string | ProviderTransportOutputItem[];
  content?: string | ProviderTransportPart[];
  candidates?: { content?: { parts?: ProviderTransportPart[] } }[];
  response?: { output?: ProviderTransportOutputItem[] };
};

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
export type ProviderTransportData =
  | string
  | number
  | boolean
  | null
  | ProviderTransportResponseObject[]
  | ProviderTransportResponseObject;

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
export type NodeProviderTransportResult =
  | { handled: false }
  | {
      handled: true;
      response: {
        ok: boolean;
        status: number;
        data: ProviderTransportData;
      };
    };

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
  const payload: NodeProviderExecutionPayload = parsed.data.payload;
  hydrateRequestToolArgsFromEnvelope(input, payload.body);
  return { value: { format: parsed.data.format, payload } };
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
  const payload: NodeProviderTransportPayload = parsed.data.payload;
  hydrateRequestToolArgsFromEnvelope(input, payload.body);
  return { value: { format: parsed.data.format, payload } };
}

export {
  normalizeNodeProviderExecutionRequest,
  normalizeNodeProviderTransportRequest,
  serializeProviderRequestBody,
};
