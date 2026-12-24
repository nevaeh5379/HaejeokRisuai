import { z } from "zod";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import type { JsonValue } from "@risuai/protocol/json.ts";
import type { OpenAIChatExtra, ResponseItem, ToolCall } from "./types";

const multimodalSchema = z.object({
  type: z.enum(["image", "video", "audio", "signature"]),
  base64: z.string(),
  height: z.number().optional(),
  width: z.number().optional(),
});

const textContentSchema = z.object({
  type: z.literal("text"),
  text: z.string(),
});

const imageContentSchema = z.object({
  type: z.enum(["image", "image_url"]),
  image_url: z.object({
    url: z.string(),
    detail: z.string(),
  }),
});

const contentsSchema = z.union([textContentSchema, imageContentSchema]);

const toolCallSchema = z.object({
  function: z.object({
    name: z.string(),
    arguments: z.string(),
  }),
  id: z.string(),
  type: z.literal("function"),
});

const openAIChatExtraSchema = z.object({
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
  multimodals: z.array(multimodalSchema).optional(),
  thoughts: z.array(z.string()).optional(),
  prefix: z.boolean().optional(),
  reasoning_content: z.string().optional(),
  cachePoint: z.boolean().optional(),
  function: z
    .object({
      name: z.string(),
      description: z.string().optional(),
      parameters: z.json(),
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

const nullishString = () =>
  z
    .string()
    .nullish()
    .transform((v) => v ?? undefined);

const nullishNumber = () =>
  z
    .number()
    .nullish()
    .transform((v) => v ?? undefined);

const openAIResponseToolCallSchema = z.object({
  id: z.string().nullable().optional(),
  type: nullishString(),
  function: z
    .object({
      name: z.string().nullable().optional(),
      arguments: z.string().nullable().optional(),
    })
    .nullish()
    .transform((v) => v ?? undefined),
});

const openAIResponseMessageSchema = z.object({
  role: nullishString(),
  content: z.union([z.string(), z.array(contentsSchema)]).nullable().optional(),
  tool_calls: z
    .array(openAIResponseToolCallSchema)
    .nullish()
    .transform((v) => v ?? undefined),
  reasoning_content: z.string().nullable().optional(),
  reasoning: z.string().nullable().optional(),
  name: nullishString(),
});

const openAIResponseChoiceSchema = z.object({
  index: nullishNumber(),
  text: nullishString(),
  message: openAIResponseMessageSchema
    .nullish()
    .transform((v) => v ?? undefined),
  reasoning_content: z.string().nullable().optional(),
});

export const openAIChatCompletionResponseSchema = z.object({
  choices: z
    .array(openAIResponseChoiceSchema)
    .nullish()
    .transform((v) => v ?? undefined),
  error: z
    .object({
      message: nullishString(),
    })
    .nullish()
    .transform((v) => v ?? undefined),
});

export const openAIErrorResponseSchema = z.object({
  error: z
    .object({
      message: nullishString(),
    })
    .nullish()
    .transform((v) => v ?? undefined),
});

export type OpenAIChatCompletionResponse = z.infer<
  typeof openAIChatCompletionResponseSchema
>;
export type OpenAIResponseChoice = z.infer<typeof openAIResponseChoiceSchema>;
export type OpenAIResponseToolCall = z.infer<typeof openAIResponseToolCallSchema>;

export const openAICompletionResponseSchema = z.object({
  choices: z.array(z.object({ text: z.string() })).min(1),
});

const openAIStreamToolCallDeltaSchema = z.object({
  index: nullishNumber(),
  id: nullishString(),
  function: z
    .object({
      name: nullishString(),
      arguments: nullishString(),
    })
    .nullish()
    .transform((v) => v ?? undefined),
});

const openAIStreamChoiceSchema = z.object({
  index: nullishNumber(),
  text: nullishString(),
  delta: z
    .object({
      content: nullishString(),
      tool_calls: z
        .array(openAIStreamToolCallDeltaSchema)
        .nullish()
        .transform((v) => v ?? undefined),
      reasoning_content: nullishString(),
      reasoning: nullishString(),
    })
    .nullish()
    .transform((v) => v ?? undefined),
});

export const openAIStreamChunkSchema = z.object({
  choices: z
    .array(openAIStreamChoiceSchema)
    .nullish()
    .transform((v) => v ?? undefined),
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
  text: nullishString(),
  refusal: nullishString(),
  annotations: z
    .array(z.json())
    .nullish()
    .transform((v) => v ?? undefined),
  summary_text: z.json().optional(),
  reasoning_text: z.json().optional(),
  reasoning: z.json().optional(),
  summary: z.json().optional(),
});

const responseOutputItemSchema = z.object({
  type: z.string(),
  id: nullishString(),
  call_id: nullishString(),
  name: nullishString(),
  arguments: nullishString(),
  status: nullishString(),
  role: nullishString(),
  content: z
    .array(responseContentItemSchema)
    .nullish()
    .transform((v) => v ?? undefined),
  summary: z.json().optional(),
  text: nullishString(),
  summary_text: nullishString(),
  reasoning_text: nullishString(),
  reasoning: nullishString(),
});

export const responsesApiResponseSchema = z.object({
  id: nullishString(),
  status: nullishString(),
  error: z.json().optional(),
  incomplete_details: z
    .object({
      reason: nullishString(),
    })
    .nullable()
    .optional(),
  output_text: nullishString(),
  output: z
    .array(responseOutputItemSchema)
    .nullish()
    .transform((v) => v ?? undefined),
});

export type ResponsesApiResponse = z.infer<typeof responsesApiResponseSchema>;
export type ResponsesOutputItem = z.infer<typeof responseOutputItemSchema>;
export type ResponsesContentItem = z.infer<typeof responseContentItemSchema>;

const responsesStreamItemSchema = z.object({
  type: nullishString(),
  id: nullishString(),
  call_id: nullishString(),
  name: nullishString(),
  arguments: nullishString(),
  status: nullishString(),
});

export const responsesStreamEventSchema = z.object({
  type: z.string(),
  delta: nullishString(),
  text: nullishString(),
  call_id: nullishString(),
  item_id: nullishString(),
  output_index: nullishNumber(),
  item: responsesStreamItemSchema
    .nullish()
    .transform((v) => v ?? undefined),
  error: z.json().optional(),
  response: responsesApiResponseSchema
    .nullish()
    .transform((v) => v ?? undefined),
});

export type ResponsesStreamEvent = z.infer<typeof responsesStreamEventSchema>;

const continuationContentItemSchema = z.object({
  type: z.string().optional(),
  text: z.string().optional(),
  annotations: z.array(z.json()).optional(),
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

export const continuationObjectSchema = z.record(z.string(), z.json());

export type ContinuationMessageItem = z.infer<
  typeof continuationMessageItemSchema
>;
export type ContinuationFunctionCallItem = z.infer<
  typeof continuationFunctionCallItemSchema
>;

export const responseItemSchema: z.ZodType<ResponseItem> = z.union([
  z.object({
    type: z.literal("message"),
    role: z.literal("assistant"),
    status: z.enum(["in_progress", "completed", "incomplete"]),
    content: z.array(
      z.union([
        z.object({
          type: z.literal("output_text"),
          text: z.string(),
          annotations: z.array(z.json()),
        }),
        z.object({
          type: z.literal("refusal"),
          refusal: z.string(),
        }),
      ]),
    ),
  }),
  z.object({
    type: z.literal("function_call"),
    id: z.string().optional(),
    call_id: z.string(),
    name: z.string(),
    arguments: z.string(),
    status: z.string().optional(),
  }),
  z.object({
    type: z.literal("function_call_output"),
    call_id: z.string(),
    output: z.string(),
  }),
  z.object({
    type: z.literal("reasoning"),
    id: z.string().optional(),
    status: z.string().optional(),
    summary: z.json().optional(),
    content: z.json().optional(),
    text: z.string().optional(),
    summary_text: z.string().optional(),
    reasoning_text: z.string().optional(),
    reasoning: z.string().optional(),
  }),
  z.object({
    role: z.enum(["user", "system", "developer"]),
    content: z.array(
      z.union([
        z.object({ type: z.literal("input_text"), text: z.string() }),
        z.object({
          detail: z.enum(["high", "low", "auto"]),
          type: z.literal("input_image"),
          image_url: z.string(),
        }),
        z.object({
          type: z.literal("input_file"),
          file_data: z.string(),
          filename: z.string().optional(),
        }),
      ]),
    ),
  }),
]) satisfies z.ZodType<ResponseItem>;

const responseInputItemArraySchema = z.array(responseItemSchema);

/**
 * Validates and normalizes response input items before they are sent to the provider.
 * 제공자에게 전송하기 전에 응답 입력 항목을 검증하고 정규화함.
 */
export function parseResponseInputItems(value: JsonValue): ResponseItem[] {
  const parsed = responseInputItemArraySchema.safeParse(value);
  return parsed.success ? parsed.data : [];
}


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
