import { z } from "zod";
import { multiModalSchema } from "@risuai/protocol/domain/chatMessageSchemas.ts";
import {
  jsonSchemaNodeSchema,
  jsonSchemaPrimitiveSchema,
} from "@risuai/protocol/domain/jsonSchema.ts";
import {
  providerAnnotationSchema,
  providerReasoningEntrySchema,
  providerReasoningValueSchema,
} from "@risuai/protocol/providerExecution.ts";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import type { OpenAIChatExtra, ResponseItem, ToolCall } from "./types";

export const toolParameterSchema = z.strictObject({
  type: z.string().optional(),
  get properties() {
    return z.record(z.string(), toolParameterSchema).optional();
  },
  required: z.array(z.string()).optional(),
  get items() {
    return toolParameterSchema.optional();
  },
  enum: z.array(jsonSchemaPrimitiveSchema).optional(),
  format: z.string().optional(),
  nullable: z.boolean().optional(),
  maxLength: z.number().optional(),
  minLength: z.number().optional(),
  minProperties: z.number().optional(),
  maxProperties: z.number().optional(),
  description: z.string().optional(),
  get anyOf() {
    return z.array(toolParameterSchema).optional();
  },
});
export type ToolParameters = z.infer<typeof toolParameterSchema>;

const responseAnnotationSchema = providerAnnotationSchema;
export type ResponseAnnotation = z.infer<typeof responseAnnotationSchema>;

export type ResponseReasoningEntry = z.infer<
  typeof providerReasoningEntrySchema
>;

export const responseReasoningValueSchema = providerReasoningValueSchema;
export type ResponseReasoningValue = z.infer<
  typeof responseReasoningValueSchema
>;

export { jsonSchemaNodeSchema };
export type JsonSchemaNode = z.infer<typeof jsonSchemaNodeSchema>;

export const openAIResponseJsonSchemaResultSchema = z.strictObject({
  name: z.string(),
  strict: z.boolean(),
  schema: jsonSchemaNodeSchema,
});

const responseErrorSchema = z.union([
  z.string(),
  z.object({
    code: z.string().nullable().optional(),
    message: z.string().nullable().optional(),
    param: z.string().nullable().optional(),
    type: z.string().nullable().optional(),
  }),
]);

const textContentSchema = z.strictObject({
  type: z.literal("text"),
  text: z.string(),
});

const imageContentSchema = z.strictObject({
  type: z.enum(["image", "image_url"]),
  image_url: z.strictObject({
    url: z.string(),
    detail: z.string(),
  }),
});

const contentsSchema = z.union([textContentSchema, imageContentSchema]);

const toolCallSchema = z.strictObject({
  function: z.strictObject({
    name: z.string(),
    arguments: z.string(),
  }),
  id: z.string(),
  type: z.literal("function"),
});

const openAIChatExtraSchema = z.strictObject({
  role: z.enum([
    "system",
    "user",
    "assistant",
    "function",
    "developer",
    "tool",
  ]),
  content: z.union([z.string(), z.array(contentsSchema)]),
  memo: z.string().optional(),
  name: z.string().optional(),
  removable: z.boolean().optional(),
  attr: z.array(z.string()).optional(),
  multimodals: z.array(multiModalSchema).optional(),
  thoughts: z.array(z.string()).optional(),
  prefix: z.boolean().optional(),
  reasoning_content: z.string().optional(),
  cachePoint: z.boolean().optional(),
  function: z
    .strictObject({
      name: z.string(),
      description: z.string().optional(),
      parameters: toolParameterSchema,
      strict: z.boolean(),
    })
    .optional(),
  tool_call_id: z.string().optional(),
  tool_calls: z.array(toolCallSchema).optional(),
});

const openAIChatExtraListSchema = z.array(openAIChatExtraSchema);

/**
 * Normalizes formatted legacy chat messages into provider-ready typed messages
 * at the request boundary.
 * 요청 경계에서 형식화된 레거시 채팅 메시지를 제공자용 메시지로 정규화함.
 */
export function parseOpenAIChatExtras(
  messages: readonly OpenAIChat[],
): OpenAIChatExtra[] {
  const parsed = openAIChatExtraListSchema.safeParse(messages);
  if (!parsed.success) {
    return messages.map((message) => ({
      ...message,
      role: message.role,
      content: message.content,
      multimodals: message.multimodals,
    }));
  }
  return parsed.data;
}

/**
 * Parses one formatted chat message into the extended provider message shape.
 * 형식화된 채팅 메시지 하나를 확장된 제공자 메시지 형태로 파싱함.
 */
export function parseOpenAIChatExtra(message: OpenAIChat): OpenAIChatExtra {
  const parsed = openAIChatExtraSchema.safeParse(message);
  if (!parsed.success) {
    return {
      ...message,
      role: message.role,
      content: message.content,
    };
  }
  return parsed.data;
}

const openAIResponseToolCallSchema = z.object({
  index: z.number().optional(),
  id: z.string().nullable().optional(),
  type: z.string().optional(),
  function: z
    .object({
      name: z.string().nullable().optional(),
      arguments: z.string().nullable().optional(),
    })
    .optional(),
});

const openAIResponseMessageSchema = z.object({
  role: z.string().optional(),
  content: z.union([z.string(), z.array(contentsSchema)]).nullable().optional(),
  refusal: z.string().nullable().optional(),
  tool_calls: z.array(openAIResponseToolCallSchema).optional(),
  reasoning_content: z.string().nullable().optional(),
  reasoning: z.string().nullable().optional(),
  name: z.string().optional(),
});

const openAIResponseChoiceSchema = z.object({
  index: z.number().optional(),
  text: z.string().optional(),
  message: openAIResponseMessageSchema.optional(),
  finish_reason: z.string().nullable().optional(),
  reasoning_content: z.string().nullable().optional(),
});

export const openAIChatCompletionResponseSchema = z.object({
  id: z.string().optional(),
  object: z.string().optional(),
  created: z.number().optional(),
  model: z.string().optional(),
  choices: z.array(openAIResponseChoiceSchema).optional(),
  error: z
    .object({
      message: z.string().optional(),
    })
    .nullable()
    .optional(),
});

export const openAIErrorResponseSchema = z.object({
  error: z
    .object({
      message: z.string().optional(),
    })
    .optional(),
});

export type OpenAIChatCompletionResponse = z.infer<
  typeof openAIChatCompletionResponseSchema
>;
export type OpenAIResponseChoice = z.infer<typeof openAIResponseChoiceSchema>;
export type OpenAIResponseToolCall = z.infer<typeof openAIResponseToolCallSchema>;

export const openAICompletionResponseSchema = z.object({
  id: z.string().optional(),
  object: z.string().optional(),
  created: z.number().optional(),
  model: z.string().optional(),
  choices: z.array(z.object({ text: z.string() })).min(1),
});

const nullableOptionalString = z
  .string()
  .nullish()
  .transform((value) => value ?? undefined);

const openAIStreamToolCallDeltaSchema = z.object({
  index: z.number().optional(),
  id: nullableOptionalString,
  type: nullableOptionalString,
  function: z
    .object({
      name: nullableOptionalString,
      arguments: nullableOptionalString,
    })
    .optional(),
});

const openAIStreamChoiceSchema = z.object({
  index: z.number().optional(),
  text: nullableOptionalString,
  finish_reason: nullableOptionalString,
  delta: z
    .object({
      role: nullableOptionalString,
      content: nullableOptionalString,
      refusal: nullableOptionalString,
      tool_calls: z
        .array(openAIStreamToolCallDeltaSchema)
        .nullish()
        .transform((value) => value ?? undefined),
      reasoning_content: nullableOptionalString,
      reasoning: nullableOptionalString,
    })
    .optional(),
});

export const openAIStreamChunkSchema = z.object({
  id: z.string().optional(),
  object: z.string().optional(),
  created: z.number().optional(),
  model: z.string().optional(),
  choices: z.array(openAIStreamChoiceSchema).optional(),
});

export type OpenAIStreamChunk = z.infer<typeof openAIStreamChunkSchema>;
export type OpenAIStreamChoice = z.infer<typeof openAIStreamChoiceSchema>;

const storedToolCallSchema = z.object({
  id: z.string().nullable().optional(),
  type: z.string().optional(),
  function: z
    .object({
      name: z.string().nullable().optional(),
      arguments: z.string().nullable().optional(),
    })
    .optional(),
});

const storedToolCallsObjectSchema = z.record(
  z.string(),
  storedToolCallSchema.nullable(),
);

const storedToolCallsArraySchema = z.array(storedToolCallSchema.nullable());

export const storedToolCallsSchema = z.union([
  storedToolCallsArraySchema,
  storedToolCallsObjectSchema,
]);

export type StoredToolCalls = z.infer<typeof storedToolCallsSchema>;

/**
 * Normalizes stored streaming tool call values into typed function tool calls.
 * 저장된 스트리밍 도구 호출 값을 함수 도구 호출로 변환함.
 */
export function normalizeStoredToolCalls(
  parsed: StoredToolCalls | null,
): ToolCall[] {
  if (!parsed) return [];
  const items = Array.isArray(parsed) ? parsed : Object.values(parsed);
  const calls: ToolCall[] = [];
  for (const item of items) {
    if (!item) continue;
    calls.push({
      id: item.id ?? "",
      type: "function",
      function: {
        name: item.function?.name ?? "",
        arguments: item.function?.arguments ?? "",
      },
    });
  }
  return calls;
}

const responseContentItemSchema = z.object({
  type: z.string(),
  text: z.string().optional(),
  refusal: z.string().optional(),
  annotations: z.array(responseAnnotationSchema).optional(),
  summary_text: responseReasoningValueSchema.nullable().optional(),
  reasoning_text: responseReasoningValueSchema.nullable().optional(),
  reasoning: responseReasoningValueSchema.nullable().optional(),
  summary: responseReasoningValueSchema.nullable().optional(),
});

const responseOutputItemSchema = z.object({
  type: z.string(),
  id: z.string().optional(),
  call_id: z.string().optional(),
  name: z.string().optional(),
  arguments: z.string().optional(),
  status: z.string().optional(),
  role: z.string().optional(),
  content: z.array(responseContentItemSchema).optional(),
  summary: responseReasoningValueSchema.nullable().optional(),
  text: z.string().optional(),
  summary_text: z.string().optional(),
  reasoning_text: z.string().optional(),
  reasoning: z.string().optional(),
});

export const responsesApiResponseSchema = z.object({
  id: z.string().optional(),
  object: z.string().optional(),
  created_at: z.number().optional(),
  model: z.string().optional(),
  status: z.string().optional(),
  error: responseErrorSchema.nullable().optional(),
  incomplete_details: z
    .object({
      reason: z.string().optional(),
    })
    .nullable()
    .optional(),
  output_text: z.string().optional(),
  output: z.array(responseOutputItemSchema).optional(),
});

export type ResponsesApiResponse = z.infer<typeof responsesApiResponseSchema>;
export type ResponsesOutputItem = z.infer<typeof responseOutputItemSchema>;
export type ResponsesContentItem = z.infer<typeof responseContentItemSchema>;

const responsesStreamItemSchema = z.object({
  type: z.string().optional(),
  id: z.string().optional(),
  call_id: z.string().optional(),
  name: z.string().optional(),
  arguments: z.string().optional(),
  status: z.string().optional(),
});

export const responsesStreamEventSchema = z.object({
  type: z.string(),
  sequence_number: z.number().optional(),
  delta: z.string().optional(),
  text: z.string().optional(),
  call_id: z.string().optional(),
  item_id: z.string().optional(),
  output_index: z.number().optional(),
  content_index: z.number().optional(),
  item: responsesStreamItemSchema.optional(),
  error: responseErrorSchema.nullable().optional(),
  response: responsesApiResponseSchema.optional(),
});

export type ResponsesStreamEvent = z.infer<typeof responsesStreamEventSchema>;

const continuationContentItemSchema = z.object({
  type: z.string().optional(),
  text: z.string().optional(),
  annotations: z.array(responseAnnotationSchema).optional(),
  refusal: z.string().optional(),
});

export const continuationMessageItemSchema = z.object({
  type: z.literal("message"),
  role: z.string().optional(),
  status: z.string().optional(),
  content: z.array(continuationContentItemSchema).optional(),
});

export const continuationFunctionCallItemSchema = z.object({
  type: z.literal("function_call"),
  call_id: z.string().min(1),
  name: z.string().min(1),
  arguments: z.string().optional(),
  status: z.string().optional(),
});

export type ContinuationMessageItem = z.infer<
  typeof continuationMessageItemSchema
>;
export type ContinuationFunctionCallItem = z.infer<
  typeof continuationFunctionCallItemSchema
>;

export const responseItemSchema: z.ZodType<ResponseItem> = z.union([
  z.strictObject({
    type: z.literal("message"),
    role: z.literal("assistant"),
    status: z.enum(["in_progress", "completed", "incomplete"]),
    content: z.array(
      z.union([
        z.strictObject({
          type: z.literal("output_text"),
          text: z.string(),
          annotations: z.array(responseAnnotationSchema),
        }),
        z.strictObject({
          type: z.literal("refusal"),
          refusal: z.string(),
        }),
      ]),
    ),
  }),
  z.strictObject({
    type: z.literal("function_call"),
    id: z.string().optional(),
    call_id: z.string(),
    name: z.string(),
    arguments: z.string(),
    status: z.string().optional(),
  }),
  z.strictObject({
    type: z.literal("function_call_output"),
    call_id: z.string(),
    output: z.string(),
  }),
  z.strictObject({
    type: z.literal("reasoning"),
    id: z.string().optional(),
    status: z.string().optional(),
    summary: responseReasoningValueSchema.nullable().optional(),
    content: responseReasoningValueSchema.nullable().optional(),
    text: z.string().optional(),
    summary_text: z.string().optional(),
    reasoning_text: z.string().optional(),
    reasoning: z.string().optional(),
  }),
  z.strictObject({
    role: z.enum(["user", "system", "developer"]),
    content: z.array(
      z.union([
        z.strictObject({ type: z.literal("input_text"), text: z.string() }),
        z.strictObject({
          detail: z.enum(["high", "low", "auto"]),
          type: z.literal("input_image"),
          image_url: z.string(),
        }),
        z.strictObject({
          type: z.literal("input_file"),
          file_data: z.string(),
          filename: z.string().optional(),
        }),
      ]),
    ),
  }),
]) satisfies z.ZodType<ResponseItem>;

const responsesStoredCallSchema = z.object({
  id: z.string().optional(),
  type: z.string().optional(),
  call_id: z.string(),
  name: z.string(),
  arguments: z.string().optional(),
  status: z.string().optional(),
});

export const responsesStoredCallsSchema = z.union([
  z.array(responsesStoredCallSchema.nullable()),
  z.record(z.string(), responsesStoredCallSchema.nullable()),
]);

export type ResponsesStoredCalls = z.infer<typeof responsesStoredCallsSchema>;

/**
 * Normalizes stored Responses API tool calls into typed function call items.
 * 저장된 Responses API 도구 호출을 함수 호출 항목으로 정규화함.
 */
export function normalizeResponsesStoredCalls(
  parsed: ResponsesStoredCalls | null,
): {
  type: "function_call";
  call_id: string;
  name: string;
  arguments: string;
  status?: string;
}[] {
  if (!parsed) return [];
  const items = Array.isArray(parsed) ? parsed : Object.values(parsed);
  const calls: {
    type: "function_call";
    call_id: string;
    name: string;
    arguments: string;
    status?: string;
  }[] = [];
  for (const item of items) {
    if (!item) continue;
    const call: {
      type: "function_call";
      call_id: string;
      name: string;
      arguments: string;
      status?: string;
    } = {
      type: "function_call",
      call_id: item.call_id,
      name: item.name,
      arguments: item.arguments ?? "",
    };
    if (item.status !== undefined) call.status = item.status;
    calls.push(call);
  }
  return calls;
}
