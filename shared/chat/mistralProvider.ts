import { z } from "zod";
import type { ChatFailureResponse, ChatSuccessResponse } from "./types.ts";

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

function formatFirstMistralMessage(
  chat: MistralMessage,
): MistralFormattedMessage {
  if (chat.role === "user" || chat.role === "system") {
    return { role: chat.role, content: chat.content };
  }
  return { role: "system", content: `${chat.role}:${chat.content}` };
}

function appendSystemMistralMessage(
  result: MistralFormattedMessage[],
  previous: MistralFormattedMessage,
  chat: MistralMessage,
): void {
  if (previous.role === "user") {
    previous.content = `${previous.content}\nSystem:${chat.content}`;
    return;
  }
  result.push({ role: "user", content: `System:${chat.content}` });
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
      previous.content = `${previous.content}\n${chat.content}`;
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

const mistralSuccessSchema = z.looseObject({
  choices: z.array(
    z.looseObject({
      message: z.looseObject({
        content: z.string().nullish(),
      }),
    }),
  ),
});

const mistralErrorSchema = z.looseObject({
  error: z.looseObject({
    message: z.string(),
  }),
});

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

function decodeMistralResponse(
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

export {
  DEFAULT_MISTRAL_API_URL,
  decodeMistralResponse,
  formatMistralMessages,
};