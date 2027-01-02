import type { OpenAIProviderContentPart } from "./openAIProvider.ts";

export type MistralMessageContent = string | OpenAIProviderContentPart[];

export interface MistralMessage {
  role: string;
  content: MistralMessageContent;
}

const DEFAULT_MISTRAL_API_URL = "https://api.mistral.ai/v1/chat/completions";

interface MistralFormattedMessage {
  role: string;
  content: MistralMessageContent;
}

/**
 * Formats Mistral message content as plain text for string concatenation.
 * 문자열 결합을 위해 Mistral 메시지 내용을 평문 텍스트로 포맷한다.
 *
 * @param content - String or structured content parts. 문자열 또는 구조화된 콘텐츠 파트 배열.
 * @returns Text representation of the content. 콘텐츠의 문자열 표현.
 */
function mistralContentText(content: MistralMessageContent): string {
  return typeof content === "string" ? content : JSON.stringify(content);
}

function formatFirstMistralMessage(
  chat: MistralMessage,
): MistralFormattedMessage {
  if (chat.role === "user" || chat.role === "system") {
    return { role: chat.role, content: chat.content };
  }
  return {
    role: "system",
    content: `${chat.role}:${mistralContentText(chat.content)}`,
  };
}

function appendSystemMistralMessage(
  result: MistralFormattedMessage[],
  previous: MistralFormattedMessage,
  chat: MistralMessage,
): void {
  if (previous.role === "user") {
    previous.content = `${mistralContentText(previous.content)}\nSystem:${mistralContentText(chat.content)}`;
    return;
  }
  result.push({
    role: "user",
    content: `System:${mistralContentText(chat.content)}`,
  });
}

function formatMistralMessages(
  messages: readonly MistralMessage[],
): MistralFormattedMessage[] {
  const result: MistralFormattedMessage[] = [];
  for (const chat of messages) {
    if (result.length === 0) {
      result.push(formatFirstMistralMessage(chat));
      continue;
    }

    const previous = result[result.length - 1];
    if (previous.role === chat.role) {
      previous.content = `${mistralContentText(previous.content)}\n${mistralContentText(chat.content)}`;
      continue;
    }

    if (chat.role === "system") {
      appendSystemMistralMessage(result, previous, chat);
      continue;
    }

    if (chat.role === "function") {
      result.push({ role: "user", content: chat.content });
      continue;
    }

    result.push({ role: chat.role, content: chat.content });
  }
  return result;
}

import { decodeMistralResponse } from "./boundaries/providerResponses.ts";

export {
  DEFAULT_MISTRAL_API_URL,
  decodeMistralResponse,
  formatMistralMessages,
};