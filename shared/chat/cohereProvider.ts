import type { ChatModelResponse, OpenAIChat } from "./types.ts";
import { objectProperty } from "../protocol/objectProperty.ts";

export interface CohereChatHistoryItem {
  role: "CHATBOT" | "SYSTEM" | "USER";
  message: string;
}

export interface CohereConversationBody {
  message: string;
  chat_history: CohereChatHistoryItem[];
  safety_mode?: "NONE";
  preamble?: string;
}

export type CohereConversationPreparation =
  | { ok: true; body: CohereConversationBody }
  | { ok: false; error: string };

const DEFAULT_COHERE_CHAT_URL = "https://api.cohere.com/v1/chat";
const COHERE_USER_MESSAGE_ERROR =
  "Cohere requires a user message to generate a response";

const UNSAFE_SAFETY_MODE_EXEMPT_MODELS = [
  "cohere-command-r-03-2024",
  "cohere-command-r-plus-04-2024",
];

interface CohereFormattedMessage {
  role: OpenAIChat["role"];
  content: string;
}

function toHistoryItem(
  message: CohereFormattedMessage,
): CohereChatHistoryItem | null {
  if (message.role === "assistant") {
    return { role: "CHATBOT", message: message.content };
  }
  if (message.role === "system") {
    return { role: "SYSTEM", message: message.content };
  }
  if (message.role === "user") {
    return { role: "USER", message: message.content };
  }
  return null;
}

function collectChatHistory(
  messages: CohereFormattedMessage[],
): CohereChatHistoryItem[] {
  const history: CohereChatHistoryItem[] = [];
  for (const message of messages) {
    const item = toHistoryItem(message);
    if (item?.message) history.push(item);
  }
  return history;
}

function readTrailingUserPrompt(
  formatted: CohereFormattedMessage[],
): { prompt: string; ok: boolean } {
  let lastChatPrompt = "";
  let lastChat: CohereFormattedMessage | undefined;
  if (formatted.length > 0) lastChat = formatted[formatted.length - 1];

  if (lastChat?.role === "user") {
    formatted.pop();
    return { prompt: lastChat.content, ok: true };
  }

  while (lastChat?.role !== "user") {
    lastChat = formatted.pop();
    if (!lastChat) return { prompt: "", ok: false };

    lastChatPrompt =
      (lastChat.role === "user" ? "" : `${lastChat.role}: `) +
      "\n" +
      lastChat.content +
      lastChatPrompt;
  }
  return { prompt: lastChatPrompt, ok: true };
}

function prepareCohereConversation(
  messages: readonly OpenAIChat[],
  modelId: string,
): CohereConversationPreparation {
  const formatted: CohereFormattedMessage[] = messages.map((message) => ({
    role: message.role,
    content: message.content,
  }));

  const trailing = readTrailingUserPrompt(formatted);
  if (!trailing.ok) {
    return { ok: false, error: COHERE_USER_MESSAGE_ERROR };
  }

  let preamble = "";
  if (formatted.length > 0 && formatted[0].role === "system") {
    preamble = formatted[0].content;
    formatted.shift();
  }

  const body: CohereConversationBody = {
    message: trailing.prompt,
    chat_history: collectChatHistory(formatted),
  };

  if (!UNSAFE_SAFETY_MODE_EXEMPT_MODELS.includes(modelId)) {
    body.safety_mode = "NONE";
  }

  if (preamble) {
    if (body.chat_history.length > 0) body.preamble = preamble;
    else body.message = `system: ${preamble}`;
  }

  return { ok: true, body };
}

function readResponseText(data: unknown): string {
  if (!data || typeof data !== "object") return "";
  const text = objectProperty(data, "text");
  return typeof text === "string" ? text : "";
}

function decodeCohereResponse(
  ok: boolean,
  data: unknown,
): ChatModelResponse {
  if (!ok) return { type: "fail", result: JSON.stringify(data) };

  const result = readResponseText(data);
  if (!result) return { type: "fail", result: JSON.stringify(data) };

  return { type: "success", result };
}

export {
  DEFAULT_COHERE_CHAT_URL,
  COHERE_USER_MESSAGE_ERROR,
  prepareCohereConversation,
  decodeCohereResponse,
};