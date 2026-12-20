import type { ChatFailureResponse, ChatSuccessResponse } from "./types.ts";
import { objectProperty } from "../protocol/objectProperty.ts";

export interface MistralMessage {
  role: string;
  content: unknown;
}

const DEFAULT_MISTRAL_API_URL = "https://api.mistral.ai/v1/chat/completions";

interface MistralFormattedMessage {
  role: string;
  content: unknown;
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

function readObjectProperty(value: unknown, key: string): unknown {
  if (!value || typeof value !== "object") return undefined;
  return objectProperty(value, key);
}

function readMistralSuccessContent(data: unknown): string | null {
  const choices = readObjectProperty(data, "choices");
  if (!Array.isArray(choices) || choices.length === 0) return null;

  const message = readObjectProperty(choices[0], "message");
  if (!message || typeof message !== "object") return null;
  const content = readObjectProperty(message, "content");
  if (content === undefined || content === null) return "";
  return typeof content === "string" ? content : String(content);
}

function readMistralErrorMessage(data: unknown): string {
  const error = readObjectProperty(data, "error");
  const message = readObjectProperty(error, "message");
  if (typeof message === "string" && message) return message;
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