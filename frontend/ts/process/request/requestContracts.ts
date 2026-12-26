import type { LLMModel } from "../../model/modellist";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type {
  ChatModelResponse,
  ChatStreamChunk,
  OpenAIChat,
} from "@risuai/chat-core/types.ts";
import type { MCPTool } from "../mcp/mcplib";
import type { ModelModeExtended } from "./shared";

export interface ChatExecutionTarget {
  characterId: string;
  chatId: string;
  /** Request-local author note input; never persisted on a chat. */
  authorNoteContent?: string;
  /** Request-local variable overlay used by isolated generations such as /btw. */
  globalVariables?: Record<string, string>;
}

export type ToolCall = {
  name: string;
  arguments: string;
};

export interface requestDataArgument {
  formated: OpenAIChat[];
  triggerTarget?: ChatExecutionTarget;
  bias: { [key: number]: number };
  biasString?: [string, number][];
  currentChar?: CharacterFields | character;
  temperature?: number;
  maxTokens?: number;
  PresensePenalty?: number;
  frequencyPenalty?: number;
  useStreaming?: boolean;
  forceStreaming?: boolean;
  isGroupChat?: boolean;
  useEmotion?: boolean;
  continue?: boolean;
  chatId?: string;
  chatSessionId?: string;
  noMultiGen?: boolean;
  schema?: string;
  extractJson?: string;
  imageResponse?: boolean;
  previewBody?: boolean;
  staticModel?: string;
  /** Host-side execution provenance; never a provider request field. */
  sourceModuleId?: string;
  /** Authoritative module owner selected by an isolated Lua sandbox. */
  moduleSandboxOwnerId?: string;
  /** Authoritative first-class sandbox group selected by the host runtime. */
  moduleSandboxGroupId?: string;
  escape?: boolean;
  tools?: MCPTool[];
  rememberToolUsage?: boolean;
  blockPlugins?: boolean;
}

export interface RequestDataArgumentExtended extends requestDataArgument {
  aiModel: string;
  maxTokens: number;
  multiGen?: boolean;
  abortSignal?: AbortSignal;
  modelInfo: LLMModel;
  customURL?: string;
  mode: ModelModeExtended;
  key?: string;
  additionalOutput?: string;
  saveSignatures?: boolean;
}

export type requestDataResponse = ChatModelResponse;
export type StreamResponseChunk = ChatStreamChunk;
