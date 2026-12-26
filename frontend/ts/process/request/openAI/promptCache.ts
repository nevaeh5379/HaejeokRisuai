const explicitCacheBreakpoint = {
  mode: "explicit",
} as const;

/**
 * Checks whether a model identifier belongs to the OpenAI GPT-5.6 family.
 * 모델 식별자가 OpenAI GPT-5.6 계열에 속하는지 확인합니다.
 *
 * @param model - Model identifier string. 모델 식별자 문자열.
 * @returns `true` if the model is GPT-5.6 or a GPT-5.6 variant. GPT-5.6 또는 변형 모델이면 `true`.
 */
export function isGPT56Model(model: string): boolean {
  return model === "gpt-5.6" || model.startsWith("gpt-5.6-");
}

/**
 * Attaches an explicit `prompt_cache_breakpoint` to the last cacheable content block.
 * 캐시 가능한 마지막 콘텐츠 블록에 명시적 `prompt_cache_breakpoint`를 추가합니다.
 *
 * @param content - Array of content blocks. 콘텐츠 블록 배열.
 * @param supportedTypes - Set of block `type` values eligible for caching. 캐시 가능한 블록 `type` 집합.
 * @returns A new array with the breakpoint attached, or the original array if none matched. 브레이크포인트가 적용된 새 배열 또는 일치 항목이 없으면 원본 배열.
 */
export function addPromptCacheBreakpoint<T extends { type?: string }>(
  content: T[],
  supportedTypes: ReadonlySet<string>,
): T[] {
  let breakpointIndex = -1;
  for (let index = content.length - 1; index >= 0; index--) {
    const type = content[index].type;
    if (type && supportedTypes.has(type)) {
      breakpointIndex = index;
      break;
    }
  }
  if (breakpointIndex === -1) {
    return content;
  }

  return content.map((block, index) =>
    index === breakpointIndex
      ? {
          ...block,
          prompt_cache_breakpoint: explicitCacheBreakpoint,
        }
      : block,
  );
}

const chatCacheableContentTypes = new Set([
  "text",
  "image_url",
  "input_audio",
  "file",
  "refusal",
]);

/**
 * Converts `cachePoint` flags on Chat Completions messages into explicit GPT-5.6 cache breakpoints
 * and strips the internal `cachePoint` property from all messages.
 * Chat Completions 메시지의 `cachePoint` 플래그를 GPT-5.6 명시적 캐시 브레이크포인트로 변환하고
 * 모든 메시지에서 내부 `cachePoint` 속성을 제거합니다.
 *
 * @param messages - Normalized provider messages. 정규화된 프로바이더 메시지 배열.
 * @param model - Target model identifier. 대상 모델 식별자.
 * @returns Messages ready for serialization without `cachePoint`. `cachePoint`가 제거된 직렬화용 메시지 배열.
 */
export function applyGPT56ChatCachePoints<
  T extends {
    cachePoint?: boolean;
    content?: string | { type?: string }[];
  },
>(messages: T[], model: string): Omit<T, "cachePoint">[] {
  return messages.map((message) => {
    const { cachePoint, ...requestMessage } = message;
    if (!isGPT56Model(model) || !cachePoint) {
      return requestMessage;
    }

    if (typeof requestMessage.content === "string") {
      return {
        ...requestMessage,
        content: [
          {
            type: "text",
            text: requestMessage.content,
            prompt_cache_breakpoint: explicitCacheBreakpoint,
          },
        ],
      };
    }
    if (Array.isArray(requestMessage.content)) {
      return {
        ...requestMessage,
        content: addPromptCacheBreakpoint(
          requestMessage.content,
          chatCacheableContentTypes,
        ),
      };
    }
    return requestMessage;
  });
}

export const responsesCacheableContentTypes = new Set([
  "input_text",
  "input_image",
  "input_file",
]);

/**
 * Checks whether any item in a Chat Completions or Responses API payload contains an explicit cache breakpoint.
 * Chat Completions 또는 Responses API 페이로드에 명시적 캐시 브레이크포인트가 포함되어 있는지 확인합니다.
 *
 * @param items - Request messages or response input items. 요청 메시지 또는 응답 입력 항목 배열.
 * @returns `true` if at least one content block has `prompt_cache_breakpoint`. 하나 이상의 블록에 `prompt_cache_breakpoint`가 있으면 `true`.
 */
export function hasPromptCacheBreakpoint(
  items: readonly object[],
): boolean {
  return items.some((item) => {
    if (!("content" in item)) return false;
    const content: unknown = item.content;
    return (
      Array.isArray(content) &&
      content.some((block) =>
        Boolean(
          block &&
            typeof block === "object" &&
            "prompt_cache_breakpoint" in block &&
            block.prompt_cache_breakpoint,
        ),
      )
    );
  });
}

/**
 * Computes the default `prompt_cache_key` from a chat session ID when GPT-5.6 explicit caching is active.
 * GPT-5.6 명시적 캐싱이 활성화된 경우 채팅 세션 ID로부터 기본 `prompt_cache_key`를 계산합니다.
 *
 * @param model - Target model identifier. 대상 모델 식별자.
 * @param items - Request messages or response input items. 요청 메시지 또는 응답 입력 항목 배열.
 * @param chatSessionId - Active chat session identifier. 활성 채팅 세션 식별자.
 * @returns A trimmed key truncated to 64 characters, or `undefined` when not applicable. 최대 64자로 자른 키 또는 해당 없음 시 `undefined`.
 */
export function getGPT56PromptCacheKey(
  model: string,
  items: readonly object[],
  chatSessionId?: string,
): string | undefined {
  const normalizedChatSessionId = chatSessionId?.trim();
  if (
    !normalizedChatSessionId ||
    !isGPT56Model(model) ||
    !hasPromptCacheBreakpoint(items)
  ) {
    return undefined;
  }
  return normalizedChatSessionId.slice(0, 64);
}
