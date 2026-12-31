import { z } from "zod";
import type { OpenAIToolCallLike } from "../openAIProvider.ts";
import type {
  ChatFailureResponse,
  ChatModelResponse,
  ChatSuccessResponse,
} from "../types.ts";

const cohereResponseSchema = z.strictObject({
  text: z.string(),
});

const mistralSuccessSchema = z.object({
  choices: z.array(
    z.object({
      message: z.object({
        content: z.string().nullish(),
      }),
    }),
  ),
});

const mistralErrorSchema = z.object({
  error: z.object({
    message: z.string(),
  }),
});

const openAIToolCallFnSchema = z.strictObject({
  name: z.string().optional(),
  arguments: z.string().optional(),
});

const openAIToolCallSchema = z.strictObject({
  id: z.string().optional(),
  type: z.string().optional(),
  function: openAIToolCallFnSchema.optional(),
});

const openAIToolCallsResponseSchema = z.strictObject({
  choices: z.array(
    z.strictObject({
      message: z
        .strictObject({
          tool_calls: z.array(openAIToolCallSchema).optional(),
        })
        .optional(),
    }),
  ),
});

const openAIReasoningContentPartSchema = z.object({
  type: z.string().optional(),
  text: z.string().optional(),
});

const openAIReasoningResponseSchema = z.object({
  choices: z
    .array(
      z
        .object({
          reasoning_content: z.string().nullish(),
          message: z
            .object({
              content: z
                .union([
                  z.string(),
                  z.array(openAIReasoningContentPartSchema),
                  z.null(),
                ])
                .optional(),
              reasoning_content: z.string().nullish(),
              reasoning: z.string().nullish(),
            })
            .optional(),
        })
        .optional(),
    )
    .optional(),
});

const THINK_CLOSE_TAG = "</think>";
const THINK_OPEN_TAG = "<think>";
const THOUGHTS_WRAPPER = "<Thoughts>";

function readCohereResponseText(data: unknown): string {
  const parsed = cohereResponseSchema.safeParse(data);
  return parsed.success ? parsed.data.text : "";
}

/**
 * Decodes a raw Cohere chat HTTP response payload into a normalized chat result.
 * 원시 Cohere 채팅 HTTP 응답 페이로드를 정규화된 채팅 결과로 디코딩함.
 *
 * @param ok - Whether the HTTP response succeeded. HTTP 응답 성공 여부.
 * @param data - Untrusted parsed response body. 신뢰할 수 없는 파싱된 응답 본문.
 * @returns Normalized chat response. 정규화된 채팅 응답.
 */
export function decodeCohereResponse(
  ok: boolean,
  data: unknown,
): ChatModelResponse {
  if (!ok) return { type: "fail", result: JSON.stringify(data) };

  const result = readCohereResponseText(data);
  if (!result) return { type: "fail", result: JSON.stringify(data) };

  return { type: "success", result };
}

function readMistralSuccessContent(data: unknown): string | null {
  const parsed = mistralSuccessSchema.safeParse(data);
  if (!parsed.success || parsed.data.choices.length === 0) return null;

  return parsed.data.choices[0].message.content ?? "";
}

function readMistralErrorMessage(data: unknown): string {
  const parsed = mistralErrorSchema.safeParse(data);
  if (parsed.success && parsed.data.error.message) {
    return parsed.data.error.message;
  }
  return JSON.stringify(data);
}

/**
 * Decodes a raw Mistral chat HTTP response payload into a normalized chat result.
 * 원시 Mistral 채팅 HTTP 응답 페이로드를 정규화된 채팅 결과로 디코딩함.
 *
 * @param ok - Whether the HTTP response succeeded. HTTP 응답 성공 여부.
 * @param data - Untrusted parsed response body. 신뢰할 수 없는 파싱된 응답 본문.
 * @param httpErrorPrefix - Optional prefix for failure messages. 실패 메시지에 붙일 선택적 접두사.
 * @returns Normalized chat success or failure response. 정규화된 채팅 성공 또는 실패 응답.
 */
export function decodeMistralResponse(
  ok: boolean,
  data: unknown,
  httpErrorPrefix = "",
): ChatSuccessResponse | ChatFailureResponse {
  if (ok) {
    const content = readMistralSuccessContent(data);
    if (content !== null) {
      return { type: "success", result: content };
    }
    return {
      type: "fail",
      result: `${httpErrorPrefix}${JSON.stringify(data)}`,
    };
  }

  return {
    type: "fail",
    result: `${httpErrorPrefix}${readMistralErrorMessage(data)}`,
  };
}

function toOpenAIToolCallLike(
  toolCall: z.infer<typeof openAIToolCallSchema>,
): OpenAIToolCallLike {
  const like: OpenAIToolCallLike = {};
  if (toolCall.id !== undefined) like.id = toolCall.id;
  if (toolCall.type !== undefined) like.type = toolCall.type;
  if (toolCall.function !== undefined) {
    const fnResult: { name?: string | null; arguments?: string } = {};
    if (toolCall.function.name !== undefined) {
      fnResult.name = toolCall.function.name;
    }
    if (toolCall.function.arguments !== undefined) {
      fnResult.arguments = toolCall.function.arguments;
    }
    like.function = fnResult;
  }
  return like;
}

/**
 * Extracts validated OpenAI tool calls from an untrusted response payload.
 * 신뢰할 수 없는 응답 페이로드에서 검증된 OpenAI 도구 호출 목록을 추출함.
 *
 * @param data - Untrusted parsed OpenAI response body. 신뢰할 수 없는 파싱된 OpenAI 응답 본문.
 * @returns Collected tool calls. 수집된 도구 호출 목록.
 */
export function collectOpenAIToolCalls(data: unknown): OpenAIToolCallLike[] {
  const parsed = openAIToolCallsResponseSchema.safeParse(data);
  if (!parsed.success) return [];

  const collected: OpenAIToolCallLike[] = [];
  for (const choice of parsed.data.choices) {
    for (const toolCall of choice.message?.tool_calls ?? []) {
      collected.push(toOpenAIToolCallLike(toolCall));
    }
  }
  return collected;
}

function readFirstChoice(data: unknown) {
  const parsed = openAIReasoningResponseSchema.safeParse(data);
  if (!parsed.success) return undefined;
  return parsed.data.choices?.[0];
}

function wrapThoughts(text: string, result: string): string {
  return `${THOUGHTS_WRAPPER}\n${text}\n</Thoughts>\n${result}`;
}

function extractDeepSeekReasoning(result: string): {
  reasoning: string;
  rest: string;
} {
  const thinkCloseIndex = result.lastIndexOf(THINK_CLOSE_TAG);
  if (thinkCloseIndex === -1) return { reasoning: "", rest: result };

  return {
    reasoning: result.slice(0, thinkCloseIndex),
    rest: result.slice(thinkCloseIndex + THINK_CLOSE_TAG.length),
  };
}

/**
 * Extracts `<think>...</think>` reasoning blocks when DeepSeek thinking output is enabled.
 * DeepSeek 추론 출력이 활성화된 경우 `<think>...</think>` 추론 블록을 추출함.
 */
function applyDeepSeekReasoningOutput(
  result: string,
  enabled: boolean | undefined,
  reasoningContentField: string | null | undefined,
): string {
  if (!enabled || reasoningContentField) return result;
  const extracted = extractDeepSeekReasoning(result);
  if (!extracted.reasoning) return extracted.rest;
  const reasoning = extracted.reasoning.replace(
    new RegExp(THINK_OPEN_TAG, "gms"),
    "",
  );
  return wrapThoughts(reasoning, extracted.rest);
}

/**
 * Wraps the result with optional reasoning content and OpenRouter reasoning blocks.
 * 선택적인 추론 콘텐츠와 OpenRouter 추론 블록으로 결과를 감쌈.
 */
function wrapReasoningFields(
  result: string,
  reasoningContentField: string | null | undefined,
  openRouterReasoning: string | null | undefined,
): string {
  let next = result;
  if (reasoningContentField && !next.startsWith(THOUGHTS_WRAPPER)) {
    next = wrapThoughts(reasoningContentField, next);
  }
  if (openRouterReasoning) next = wrapThoughts(openRouterReasoning, next);
  return next;
}

/**
 * Formats reasoning and message text from an untrusted OpenAI-compatible response.
 * 신뢰할 수 없는 OpenAI 호환 응답에서 추론 내용과 메시지 텍스트를 포맷함.
 *
 * @param data - Untrusted parsed OpenAI response body. 신뢰할 수 없는 파싱된 OpenAI 응답 본문.
 * @param options - Formatting options. 포맷 옵션.
 * @returns Combined response text. 결합된 응답 텍스트.
 */
export function formatOpenAIReasoningText(
  data: unknown,
  options?: { deepSeekThinkingOutput?: boolean },
): string {
  const choice = readFirstChoice(data);
  const message = choice?.message;
  const initialContent =
    typeof message?.content === "string" ? message.content : "";
  const reasoningContentField =
    choice?.reasoning_content ?? message?.reasoning_content;

  const withDeepSeek = applyDeepSeekReasoningOutput(
    initialContent,
    options?.deepSeekThinkingOutput,
    reasoningContentField,
  );
  return wrapReasoningFields(
    withDeepSeek,
    reasoningContentField,
    message?.reasoning,
  );
}
