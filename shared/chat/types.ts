export type MultiModal = {
  type: "image" | "video" | "audio" | "signature";
  base64: string;
  height?: number;
  width?: number;
}

export type OpenAIChat = {
  role: "system" | "user" | "assistant" | "function";
  content: string;
  memo?: string;
  name?: string;
  removable?: boolean;
  attr?: string[];
  multimodals?: MultiModal[];
  thoughts?: string[];
  cachePoint?: boolean;
}

export interface ChatStreamChunk {
  [key: string]: string;
}

export interface ChatSuccessResponse {
  type: "success";
  result: string;
  finishReason?: string;
  noRetry?: boolean;
  special?: { emotion?: string };
  model?: string;
}

/**
 * Checks whether a provider finish/stop reason indicates token-limit truncation.
 * 프로바이더의 종료 사유가 토큰 제한으로 인한 잘림을 나타내는지 확인합니다.
 *
 * @param reason - Raw finish or stop reason string. 원본 종료 사유 문자열.
 * @returns `true` if the generation was truncated due to max tokens. 최대 토큰 제한으로 잘렸으면 `true`.
 */
export function isTruncatedFinishReason(reason?: string): boolean {
  return (
    reason === "length" ||
    reason === "max_tokens" ||
    reason === "MAX_TOKENS"
  );
}

export interface ChatFailureResponse {
  type: "fail";
  result: string;
  noRetry?: boolean;
  special?: { emotion?: string };
  failByServerError?: boolean;
  model?: string;
}

export interface ChatStreamingResponse {
  type: "streaming";
  result: ReadableStream<ChatStreamChunk>;
  special?: { emotion?: string };
  model?: string;
}

export interface ChatMultilineResponse {
  type: "multiline";
  result: ["user" | "char", string][];
  special?: { emotion?: string };
  model?: string;
}

export type ChatModelResponse =
  | ChatSuccessResponse
  | ChatFailureResponse
  | ChatStreamingResponse
  | ChatMultilineResponse;

export interface ChatStageTimings {
  stage1Start: number;
  stage2Start: number;
  stage3Start: number;
  stage4Start: number;
  stage1Duration: number;
  stage2Duration: number;
  stage3Duration: number;
  stage4Duration: number;
}

export interface PromptSections {
  main: OpenAIChat[];
  jailbreak: OpenAIChat[];
  chats: OpenAIChat[];
  lorebook: OpenAIChat[];
  globalNote: OpenAIChat[];
  authorNote: OpenAIChat[];
  lastChat: OpenAIChat[];
  description: OpenAIChat[];
  postEverything: OpenAIChat[];
  personaPrompt: OpenAIChat[];
}
