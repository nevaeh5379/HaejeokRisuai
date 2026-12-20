import type { JsonValue } from "../protocol/json.ts";
import type { MultiModal, OpenAIChat } from "./types.ts";

export interface Claude3CacheControl {
  type: "ephemeral";
  ttl?: "5m" | "1h";
}

export interface Claude3TextBlock {
  type: "text";
  text: string;
  cache_control?: Claude3CacheControl;
}

export interface Claude3ImageBlock {
  type: "image";
  source: {
    type: "base64";
    media_type: string;
    data: string;
  };
  cache_control?: Claude3CacheControl;
}

export interface Claude3ToolUseBlock {
  type: "tool_use";
  id: string;
  name: string;
  input: JsonValue;
  cache_control?: Claude3CacheControl;
}

export interface Claude3ToolResponseBlock {
  type: "tool_result";
  tool_use_id: string;
  content: Claude3ContentBlock[];
  cache_control?: Claude3CacheControl;
}

export type Claude3ContentBlock =
  | Claude3TextBlock
  | Claude3ImageBlock
  | Claude3ToolUseBlock
  | Claude3ToolResponseBlock;

export interface Claude3Chat {
  role: "user" | "assistant";
  content: Claude3ContentBlock[];
}

export interface Claude3ExtendedChat {
  role: "user" | "assistant";
  content: Claude3ContentBlock[] | string;
}

export type AnthropicConversationPreparation =
  | { ok: true; messages: Claude3Chat[]; systemPrompt: string }
  | { ok: false; error: string };

const DEFAULT_ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_NO_INPUT_ERROR = "No input";

interface ClaudeChatDraft {
  role: "user" | "assistant";
  content: string;
  cache: boolean;
}

function createCacheControl(oneHourCaching?: boolean): Claude3CacheControl {
  return oneHourCaching
    ? { type: "ephemeral", ttl: "1h" }
    : { type: "ephemeral" };
}

function parseImageDataUrl(dataurl: string): Claude3ImageBlock {
  const base64 = dataurl.split(",")[1];
  const mediaType = dataurl.split(";")[0].split(":")[1];
  return {
    type: "image",
    source: { type: "base64", media_type: mediaType, data: base64 },
  };
}

function collectImageBlocks(
  multimodals: MultiModal[] | undefined,
): Claude3ImageBlock[] {
  const blocks: Claude3ImageBlock[] = [];
  for (const modal of multimodals ?? []) {
    if (modal.type !== "image") continue;
    blocks.push(parseImageDataUrl(modal.base64));
  }
  return blocks;
}

function appendToLastClaudeChat(
  last: Claude3Chat,
  draft: ClaudeChatDraft,
  images: Claude3ImageBlock[],
  oneHourCaching: boolean,
): void {
  const content = last.content;
  const lastContent = content[content.length - 1];
  if (lastContent.type === "text") {
    lastContent.text += `\n\n${draft.content}`;
  } else {
    content.push({ type: "text", text: draft.content });
  }

  content.unshift(...images);

  if (draft.cache) {
    content[content.length - 1].cache_control = createCacheControl(
      oneHourCaching,
    );
  }
}

function pushNewClaudeChat(
  claudeChat: Claude3Chat[],
  draft: ClaudeChatDraft,
  images: Claude3ImageBlock[],
  oneHourCaching: boolean,
): void {
  const content: Claude3ContentBlock[] = [{ type: "text", text: draft.content }];
  content.unshift(...images);

  if (draft.cache) {
    content[0].cache_control = createCacheControl(oneHourCaching);
  }

  claudeChat.push({ role: draft.role, content });
}

function addClaudeChat(
  claudeChat: Claude3Chat[],
  draft: ClaudeChatDraft,
  multimodals: MultiModal[] | undefined,
  oneHourCaching: boolean,
): void {
  const images = collectImageBlocks(multimodals);
  if (claudeChat.length > 0) {
    const last = claudeChat[claudeChat.length - 1];
    if (last.role === draft.role) {
      appendToLastClaudeChat(last, draft, images, oneHourCaching);
      return;
    }
  }
  pushNewClaudeChat(claudeChat, draft, images, oneHourCaching);
}

function appendSystemPrompt(
  claudeChat: Claude3Chat[],
  chat: OpenAIChat,
  currentPrompt: string,
  oneHourCaching: boolean,
): string {
  if (claudeChat.length === 0) return `${currentPrompt}\n\n${chat.content}`;

  addClaudeChat(
    claudeChat,
    {
      role: "user",
      content: `System: ${chat.content}`,
      cache: Boolean(chat.cachePoint),
    },
    undefined,
    oneHourCaching,
  );
  return currentPrompt;
}

function prepareAnthropicConversation(
  messages: readonly OpenAIChat[],
  options?: { oneHourCaching?: boolean },
): AnthropicConversationPreparation {
  const claudeChat: Claude3Chat[] = [];
  let systemPrompt = "";
  const oneHourCaching = Boolean(options?.oneHourCaching);

  for (const chat of messages) {
    if (chat.role === "user" || chat.role === "assistant") {
      addClaudeChat(
        claudeChat,
        {
          role: chat.role,
          content: chat.content,
          cache: Boolean(chat.cachePoint),
        },
        chat.multimodals,
        oneHourCaching,
      );
    } else if (chat.role === "system") {
      systemPrompt = appendSystemPrompt(
        claudeChat,
        chat,
        systemPrompt,
        oneHourCaching,
      );
    }
  }

  if (claudeChat.length === 0) {
    if (systemPrompt === "") {
      return { ok: false, error: ANTHROPIC_NO_INPUT_ERROR };
    }
    claudeChat.push({ role: "user", content: [{ type: "text", text: "Start" }] });
    systemPrompt = "";
  }
  if (claudeChat[0].role !== "user") {
    claudeChat.unshift({
      role: "user",
      content: [{ type: "text", text: "Start" }],
    });
  }

  return { ok: true, messages: claudeChat, systemPrompt };
}

export {
  DEFAULT_ANTHROPIC_MESSAGES_URL,
  ANTHROPIC_NO_INPUT_ERROR,
  prepareAnthropicConversation,
};