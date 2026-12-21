import type { RPCToolCallContent } from "../../mcp/mcplib";
import type { AnthropicContentBlock } from "./types";
import type { AnthropicResponseContent as ResponseContent } from "./schemas";

type FormatState = {
  resText: string;
  thinking: boolean;
};

function appendAnthropicText(state: FormatState, text: string): void {
  if (state.thinking) {
    state.resText += "</Thoughts>\n\n";
    state.thinking = false;
  }
  state.resText += text;
}

function appendAnthropicThinking(state: FormatState, thinking: string): void {
  if (!state.thinking) {
    state.resText += "<Thoughts>\n";
    state.thinking = true;
  }
  state.resText += thinking;
}

function appendAnthropicRedactedThinking(state: FormatState): void {
  if (!state.thinking) {
    state.resText += "<Thoughts>\n";
    state.thinking = true;
  }
  state.resText += "\n{{redacted_thinking}}\n";
}

/**
 * Formats Anthropic response content blocks into RisuAI text with thought tags.
 * Anthropic 응답 콘텐츠 블록을 사고 태그가 포함된 RisuAI 텍스트로 변환합니다.
 */
export function formatAnthropicContentText(
  contents: { type: string; text?: string; thinking?: string }[],
): string {
  const state: FormatState = { resText: "", thinking: false };
  for (const content of contents) {
    if (content.type === "text") {
      appendAnthropicText(state, content.text ?? "");
    } else if (content.type === "thinking") {
      appendAnthropicThinking(state, content.thinking ?? "");
    } else if (content.type === "redacted_thinking") {
      appendAnthropicRedactedThinking(state);
    }
  }
  if (state.thinking) state.resText += "</Thoughts>\n\n";
  return state.resText;
}

/**
 * Maps an MCP tool result item into an Anthropic content block.
 * MCP 도구 결과 항목을 Anthropic 콘텐츠 블록으로 변환합니다.
 */
export function mapAnthropicToolResponseContent(
  item: RPCToolCallContent,
): AnthropicContentBlock {
  if (item.type === "text") return { type: "text", text: item.text };
  if (item.type === "image") {
    return {
      type: "image",
      source: {
        type: "base64",
        media_type: item.mimeType,
        data: item.data,
      },
    };
  }
  return {
    type: "text",
    text: `Unsupported tool response type: ${item.type}`,
  };
}

/**
 * Converts a provider response content block into a typed request block.
 * 제공자 응답 콘텐츠 블록을 타입이 지정된 요청 블록으로 변환합니다.
 */
function toAnthropicTextBlock(text: string | undefined): AnthropicContentBlock {
  return { type: "text", text: text ?? "" };
}

function toAnthropicToolUseBlock(
  content: ResponseContent,
): AnthropicContentBlock {
  return {
    type: "tool_use",
    id: content.id ?? "",
    name: content.name ?? "",
    input: content.input ?? null,
  };
}

export function toAnthropicRequestContentBlock(
  content: ResponseContent,
): AnthropicContentBlock {
  switch (content.type) {
    case "text":
      return toAnthropicTextBlock(content.text);
    case "tool_use":
      return toAnthropicToolUseBlock(content);
    case "thinking":
      return { type: "thinking", thinking: content.thinking ?? "" };
    case "redacted_thinking":
      return { type: "redacted_thinking" };
    default:
      return toAnthropicTextBlock(content.text);
  }
}

export type { ResponseContent as AnthropicResponseContent };
