import type {
  groupChat,
  Message,
  MessageGenerationInfo,
  MessagePresetInfo,
} from "@risuai/protocol/domain/database.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type { ChatModelResponse } from "@risuai/chat-core/types.ts";
import { processStreamingResponse } from "./streamingResponse.svelte";
import { processNonStreamingResponse } from "./nonStreamingResponse.svelte";

type Chat = ChatFields & { message: Message[] };

export interface ProcessChatResponseOptions {
  req: ChatModelResponse;
  abortSignal: AbortSignal;
  selectedChar: number;
  selectedChat: number;
  currentChar: character;
  nowChatroom: character | groupChat;
  currentChat: Chat;
  continueGeneration?: boolean;
  generationInfo: MessageGenerationInfo;
  promptInfo: MessagePresetInfo;
  generationId: string;
  onModelComplete: () => void;
  reformatContent: (data: string) => string;
  throwError: (error: string) => void;
}

export async function processChatResponse(options: ProcessChatResponseOptions) {
  if (options.req.type === "fail") {
    if (!options.abortSignal.aborted) {
      options.throwError(options.req.result);
    }
    return {
      ok: false as const,
      result: "",
      emoChanged: false,
      resendChat: false,
      currentChat: options.currentChat,
    };
  }
  if (options.req.type === "streaming") {
    return processStreamingResponse({ ...options, req: options.req });
  }

  options.onModelComplete();
  return processNonStreamingResponse({ ...options, req: options.req });
}
