import type { JsonValue } from "@risuai/protocol/json.ts";

export type AnthropicCacheControl = {
  type: "ephemeral";
  ttl?: "5m" | "1h";
};

export type AnthropicTextBlock = {
  type: "text";
  text: string;
  cache_control?: AnthropicCacheControl;
};

export type AnthropicImageBlock = {
  type: "image";
  source: {
    type: "base64";
    media_type: string;
    data: string;
  };
  cache_control?: AnthropicCacheControl;
};

export type AnthropicToolUseBlock = {
  type: "tool_use";
  id: string;
  name: string;
  input: JsonValue;
  cache_control?: AnthropicCacheControl;
};

export type AnthropicToolResponseBlock = {
  type: "tool_result";
  tool_use_id: string;
  content: AnthropicContentBlock[];
  cache_control?: AnthropicCacheControl;
};

export type AnthropicThinkingBlock = {
  type: "thinking";
  thinking: string;
};

export type AnthropicRedactedThinkingBlock = {
  type: "redacted_thinking";
};

export type AnthropicContentBlock =
  | AnthropicTextBlock
  | AnthropicImageBlock
  | AnthropicToolUseBlock
  | AnthropicToolResponseBlock
  | AnthropicThinkingBlock
  | AnthropicRedactedThinkingBlock;

export type AnthropicMessage = {
  role: "user" | "assistant";
  content: AnthropicContentBlock[] | string;
};

export type AnthropicRequestBody = {
  model?: string;
  messages: AnthropicMessage[];
  system?: string;
  max_tokens: number;
  stream?: boolean;
  thinking?: {
    type?: string;
    budget_tokens?: number | null;
    display?: string;
  };
  output_config?: {
    effort?: string;
  };
  tools?: {
    name: string;
    description: string;
    input_schema: JsonValue;
  }[];
  temperature?: number;
  top_k?: number;
  top_p?: number;
  anthropic_version?: string;
};
