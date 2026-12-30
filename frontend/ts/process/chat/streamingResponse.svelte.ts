import type {
  groupChat,
  Message,
  MessageGenerationInfo,
  MessagePresetInfo,
  StreamingDisplayOptimizationMode,
} from "@risuai/protocol/domain/database.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import {
  isTruncatedFinishReason,
  type ChatModelResponse,
} from "@risuai/chat-core/types.ts";
import { addRerolls } from "./prereroll";
import {
  commitTriggeredMessages,
  snapshotTriggeredMessages,
} from "src/ts/storage/sql/messagePersistence";
import { runInlayScreen } from "../files/inlayScreen";
import { sayTTS } from "../tts/tts";
import {
  applyOutputTrigger,
  findMessageIndexByChatId,
  runChatOutputListeners,
} from "./responseShared.svelte";
import { consumeStreamingDisplay } from "./streamingDisplay.svelte";

type Chat = ChatFields & { message: Message[] };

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

function getMessages(options: StreamingOptions) {
  return options.currentChat.message;
}

async function prepareStreamingTarget(options: StreamingOptions) {
  const messages = getMessages(options);
  let msgIndex = messages.length;
  let prefix = "";
  if (options.continueGeneration) {
    msgIndex -= 1;
    prefix = messages[msgIndex]?.data ?? "";
    const existing = messages[msgIndex];
    if (existing) {
      existing.generationInfo = options.generationInfo;
      existing.promptInfo = options.promptInfo;
    }
  } else {
    const message: Message = {
      role: "char",
      data: "",
      saying: options.currentChar.chaId,
      time: Date.now(),
      generationInfo: options.generationInfo,
      promptInfo: options.promptInfo,
      chatId: options.generationId,
    };
    messages.push(message);
    const chatId = activeSelection.chatId ?? options.currentChat.id;
    if (chatId) {
      const sql = await getSqlStorage();
      await sql.message.save(chatId, { ...message, position: msgIndex });
    }
  }

  return { msgIndex, prefix, outputMessageId: messages[msgIndex]?.chatId };
}

function markStreamingActive(
  _options: StreamingOptions,
  performanceMode: StreamingDisplayOptimizationMode,
) {
  void (async () => {
    const chatId = activeSelection.chatId;
    if (!chatId) return;
    const sql = await getSqlStorage();
    await sql.chat.update(chatId, {
      isStreaming: true,
      activeStreamingDisplayOptimizationMode: performanceMode,
    });
  })();
}

function findOutputMessageIndex(
  messages: Message[],
  outputMessageId?: string,
): number {
  if (!outputMessageId) return -1;
  return messages.findIndex((m) => m.chatId === outputMessageId);
}

interface InlayPersistenceTarget {
  sql: Awaited<ReturnType<typeof getSqlStorage>>;
  chatId: string;
}

async function applyResolvedInlay(
  messages: Message[],
  outputMessageId: string | undefined,
  resolved: string,
  target?: InlayPersistenceTarget,
): Promise<void> {
  const asyncIndex = findOutputMessageIndex(messages, outputMessageId);
  if (asyncIndex === -1) return;
  messages[asyncIndex].data = resolved;
  if (target) {
    await target.sql.message.save(target.chatId, {
      ...messages[asyncIndex],
      position: asyncIndex,
    });
  }
}

async function applyStreamingInlay(
  options: StreamingOptions,
  currentChat: Chat,
  outputMessageId?: string,
) {
  const messages = currentChat.message;
  const messageIndex = findOutputMessageIndex(messages, outputMessageId);
  if (messageIndex === -1) return currentChat;
  const outputMessage = messages[messageIndex];
  const chatId = currentChat.id;

  const previousData = outputMessage.data;
  const inlay = runInlayScreen(options.currentChar, previousData);
  const changed = inlay.text !== previousData;
  outputMessage.data = inlay.text;
  if (!chatId) {
    if (inlay.promise) {
      await applyResolvedInlay(
        messages,
        outputMessageId,
        await inlay.promise,
      );
    }
    return currentChat;
  }
  const sql = await getSqlStorage();
  if (changed) {
    await sql.message.save(chatId, {
      ...outputMessage,
      position: messageIndex,
    });
  }
  if (!inlay.promise) return currentChat;
  await applyResolvedInlay(
    messages,
    outputMessageId,
    await inlay.promise,
    { sql, chatId },
  );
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
  const currentChat = await applyStreamingInlay(
    options,
    triggered.currentChat,
    outputMessageId,
  );
  const listenerChatId = currentChat.id;
  const messageSnapshot = snapshotTriggeredMessages(currentChat.message);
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
      currentChat.message,
    ).catch((error) => {
      console.error("[streaming] Failed to persist listener rewrites:", error);
    });
  }
  const sql = await getSqlStorage();
  const ttsAutoSpeech = (await sql.setting.get("ttsAutoSpeech")) ?? false;
  if (ttsAutoSpeech) {
    await sayTTS(options.currentChar, result);
  }

  return { currentChat, resendChat: triggered.resendChat };
}

async function streamResponseBody(options: StreamingOptions) {
  const target = await prepareStreamingTarget(options);
  const sql = await getSqlStorage();
  const performanceMode: StreamingDisplayOptimizationMode =
    (await sql.setting.get("streamingDisplayOptimizationMode")) ?? "off";
  markStreamingActive(options, performanceMode);
  const streamed = await consumeStreamingDisplay({
    reader: options.req.result.getReader(),
    abortSignal: options.abortSignal,
    selectedChar: options.selectedChar,
    selectedChat: options.selectedChat,
    nowChatroom: options.nowChatroom,
    characterId: activeSelection.chaId ?? options.nowChatroom.chaId,
    chatId: activeSelection.chatId ?? options.currentChat.id,
    messages: options.currentChat.message,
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

  const finishReason = streamed.lastResponseChunk["__finish_reason"];
  if (finishReason) {
    const truncated = isTruncatedFinishReason(finishReason);
    options.generationInfo.stopReason = finishReason;
    options.generationInfo.truncated = truncated;
    const outputIdx = findOutputMessageIndex(
      options.currentChat.message,
      target.outputMessageId,
    );
    const outputMsg =
      outputIdx !== -1 ? options.currentChat.message[outputIdx] : undefined;
    if (outputMsg) {
      outputMsg.generationInfo = {
        ...outputMsg.generationInfo,
        stopReason: finishReason,
        truncated,
      };
      const chatId = activeSelection.chatId ?? options.currentChat.id;
      if (chatId) {
        const sql = await getSqlStorage();
        await sql.message.save(chatId, { ...outputMsg, position: outputIdx });
      }
    }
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
