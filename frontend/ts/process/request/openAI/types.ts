import type { MultiModal, OpenAIChat } from "@risuai/chat-core/types.ts";
import type { JsonValue } from "@risuai/protocol/json.ts";

export type PromptCacheBreakpoint = {
  mode: "explicit";
};

export type ResponseInputItem = {
  content: (
    | {
        type: "input_text";
        text: string;
        prompt_cache_breakpoint?: PromptCacheBreakpoint;
      }
    | {
        detail: "high" | "low" | "auto";
        type: "input_image";
        image_url: string;
        prompt_cache_breakpoint?: PromptCacheBreakpoint;
      }
    | {
        type: "input_file";
        file_data: string;
        filename?: string;
        prompt_cache_breakpoint?: PromptCacheBreakpoint;
      }
  )[];
  role: "user" | "system" | "developer";
};

export type ResponseOutputContent =
  | {
      type: "output_text";
      text: string;
      annotations: JsonValue[];
    }
  | {
      type: "refusal";
      refusal: string;
    };

export type ResponseOutputItem = {
  content: ResponseOutputContent[];
  type: "message";
  status: "in_progress" | "completed" | "incomplete";
  role: "assistant";
};

export type ResponseFunctionCallItem = {
  type: "function_call";
  id?: string;
  call_id: string;
  name: string;
  arguments: string;
  status?: string;
};

export type ResponseFunctionCallOutputItem = {
  type: "function_call_output";
  call_id: string;
  output: string;
};

export type ResponseReasoningItem = {
  type: "reasoning";
  id?: string;
  status?: string;
  summary?: JsonValue;
  content?: JsonValue;
  text?: string;
  summary_text?: string;
  reasoning_text?: string;
  reasoning?: string;
};

export type ResponseItem =
  | ResponseInputItem
  | ResponseOutputItem
  | ResponseFunctionCallItem
  | ResponseFunctionCallOutputItem
  | ResponseReasoningItem;

type TextContents = {
  type: "text";
  text: string;
  prompt_cache_breakpoint?: PromptCacheBreakpoint;
};

type ImageContents = {
  type: "image" | "image_url";
  image_url: {
    url: string;
    detail: string;
  };
  prompt_cache_breakpoint?: PromptCacheBreakpoint;
};

export type Contents = TextContents | ImageContents;

export type ToolCall = {
  function: {
    name: string;
    arguments: string;
  };
  id: string;
  type: "function";
};

export type OpenAIChatFull = OpenAIChat & {
  function_call?: {
    name: string;
    arguments: string;
  };
  tool_calls?: ToolCall[];
};

export type OpenAIChatExtra = {
  role: "system" | "user" | "assistant" | "function" | "developer" | "tool";
  content: string | Contents[];
  memo?: string;
  name?: string;
  removable?: boolean;
  attr?: string[];
  multimodals?: MultiModal[];
  thoughts?: string[];
  prefix?: boolean;
  reasoning_content?: string;
  cachePoint?: boolean;
  function?: {
    name: string;
    description?: string;
    parameters: JsonValue;
    strict: boolean;
  };
  tool_call_id?: string;
  tool_calls?: ToolCall[];
};

export type OpenAIRequestBody = {
  model?: string;
  messages?: OpenAIChatExtra[];
  max_tokens?: number;
  max_completion_tokens?: number;
  logit_bias?: Record<number, number>;
  stream?: boolean;
  service_tier?: string;
  tools?: JsonValue;
  thinking?: JsonValue;
  reasoning_effort?: string;
  prompt_cache_key?: string;
  response_format?: JsonValue;
};
