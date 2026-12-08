import type {
  groupChat,
  ChatState as Chat,
  MessageGenerationInfo,
  MessagePresetInfo,
  StreamingDisplayOptimizationMode,
} from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import {
  activeCharacterState,
  updateActiveChat,
} from "src/ts/storage/sql/activeCharacter.svelte";
import type { ChatModelResponse } from "@risuai/chat-core/types.ts";
import { appSettings } from "src/ts/storage/sql/settingsStorage.svelte";
import { addRerolls } from "../prereroll";
import {
  commitTriggeredMessages,
  snapshotTriggeredMessages,
} from "src/ts/storage/sql/messagePersistence";
import { runInlayScreen } from "../inlayScreen";
import { sayTTS } from "../tts";
import {
  applyOutputTrigger,
  findMessageIndexByChatId,
  runChatOutputListeners,
} from "./responseShared.svelte";
import { consumeStreamingDisplay } from "./streamingDisplay.svelte";

type StreamingRequest = Extract<ChatModelResponse, { type: "streaming" }>;

interface StreamingOptions {
  req: StreamingRequest;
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
}

function getMessages() {
  return activeCharacterState.messages;
}

function prepareStreamingTarget(options: StreamingOptions) {
  const messages = getMessages();
  let msgIndex = messages.length;
  let prefix = "";
  if (options.continueGeneration) {
    msgIndex -= 1;
    prefix = messages[msgIndex].data;
  } else {
    messages.push({
      role: "char",
      data: "",
      saying: options.currentChar.chaId,
      time: Date.now(),
      generationInfo: options.generationInfo,
      promptInfo: options.promptInfo,
      chatId: options.generationId,
    });
  }

  return { msgIndex, prefix, outputMessageId: messages[msgIndex]?.chatId };
}

function markStreamingActive(
  _options: StreamingOptions,
  performanceMode: StreamingDisplayOptimizationMode,
) {
  void updateActiveChat({
    isStreaming: true,
    activeStreamingDisplayOptimizationMode: performanceMode,
  });
  if (activeCharacterState.character) {
    activeCharacterState.character.reloadKeys += 1;
  }
}

async function applyStreamingInlay(
  options: StreamingOptions,
  currentChat: Chat,
  outputMessageId?: string,
) {
  const messages = activeCharacterState.messages;
  const messageIndex = outputMessageId
    ? messages.findIndex((m) => m.chatId === outputMessageId)
    : -1;
  const outputMessage = messages[messageIndex];
  if (!outputMessage) return currentChat;

  const inlay = runInlayScreen(options.currentChar, outputMessage.data);
  outputMessage.data = inlay.text;
  if (!inlay.promise) return currentChat;

  const resolved = await inlay.promise;
  const asyncIndex = outputMessageId
    ? messages.findIndex((m) => m.chatId === outputMessageId)
    : -1;
  if (asyncIndex !== -1) {
    messages[asyncIndex].data = resolved;
  }
  return currentChat;
}

async function finalizeStreamingOutput(
  options: StreamingOptions,
  result: string,
  outputMessageId?: string,
) {
  const triggered = await applyOutputTrigger(
    options.currentChar,
    options.selectedChar,
    options.selectedChat,
  );
  await applyStreamingInlay(options, triggered.currentChat, outputMessageId);
  const currentChat = {
    ...activeCharacterState.activeChat,
    message: activeCharacterState.messages,
  } as Chat;
  const listenerChatId = activeCharacterState.activeChatId;
  const messageSnapshot = snapshotTriggeredMessages(
    activeCharacterState.messages,
  );
  await runChatOutputListeners(
    options.currentChar,
    currentChat,
    options.selectedChar,
    options.selectedChat,
    findMessageIndexByChatId(currentChat, outputMessageId),
  );
  if (listenerChatId) {
    // Plugin output listeners rewrite messages in place; the generation only
    // commits its own last two messages afterwards.
    void commitTriggeredMessages(
      listenerChatId,
      messageSnapshot,
      activeCharacterState.messages,
    ).catch((error) => {
      console.error("[streaming] Failed to persist listener rewrites:", error);
    });
  }
  if (appSettings.ttsAutoSpeech) {
    await sayTTS(options.currentChar, result);
  }

  return { currentChat, resendChat: triggered.resendChat };
}

async function streamResponseBody(options: StreamingOptions) {
  const target = prepareStreamingTarget(options);
  const performanceMode: StreamingDisplayOptimizationMode =
    appSettings.streamingDisplayOptimizationMode ?? "off";
  markStreamingActive(options, performanceMode);
  const streamed = await consumeStreamingDisplay({
    reader: options.req.result.getReader(),
    abortSignal: options.abortSignal,
    selectedChar: options.selectedChar,
    selectedChat: options.selectedChat,
    nowChatroom: options.nowChatroom,
    msgIndex: target.msgIndex,
    prefix: target.prefix,
    reformatContent: options.reformatContent,
    performanceMode,
    generationId: options.generationId,
    onModelComplete: options.onModelComplete,
  });
  return { target, streamed };
}

export async function processStreamingResponse(options: StreamingOptions) {
  const { target, streamed } = await streamResponseBody(options);
  if (streamed.aborted) {
    return {
      ok: false as const,
      result: streamed.result,
      emoChanged: streamed.emoChanged,
      resendChat: false,
      currentChat: options.currentChat,
    };
  }

  addRerolls(options.generationId, streamed.rerolls);
  const finalized = await finalizeStreamingOutput(
    options,
    streamed.result,
    target.outputMessageId,
  );
  return {
    ok: true as const,
    result: streamed.result,
    emoChanged: streamed.emoChanged,
    resendChat: finalized.resendChat,
    currentChat: finalized.currentChat,
  };
}
