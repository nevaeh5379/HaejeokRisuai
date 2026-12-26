import type {
  groupChat,
  Message,
  MessageGenerationInfo,
  MessagePresetInfo,
} from "@risuai/protocol/domain/database.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import {
  isTruncatedFinishReason,
  type ChatModelResponse,
} from "@risuai/chat-core/types.ts";
import { processScriptFull } from "../scripts/scripts";
import { addRerolls } from "./prereroll";
import {
  commitTriggeredMessages,
  snapshotTriggeredMessages,
} from "src/ts/storage/sql/messagePersistence";
import { runInlayScreen } from "../files/inlayScreen";
import { sayTTS } from "../tts/tts";
import { trimUntilPunctuation } from "../../util/util";
import {
  applyOutputTrigger,
  findMessageIndexByChatId,
  runChatOutputListeners,
} from "./responseShared.svelte";

type Chat = ChatFields & { message: Message[] };

type NonStreamingRequest = Exclude<
  ChatModelResponse,
  { type: "streaming" } | { type: "fail" }
>;

type ResponseTuple = readonly [Message["role"], string];

interface NonStreamingSettings {
  removeIncompleteResponse: boolean;
  ttsAutoSpeech: boolean;
}

interface NonStreamingOptions {
  req: NonStreamingRequest;
  selectedChar: number;
  selectedChat: number;
  currentChar: character;
  nowChatroom: character | groupChat;
  currentChat: Chat;
  continueGeneration?: boolean;
  generationInfo: MessageGenerationInfo;
  promptInfo: MessagePresetInfo;
  generationId: string;
  reformatContent: (data: string) => string;
}

function getResponses(req: NonStreamingRequest): readonly ResponseTuple[] {
  if (req.type === "success") return [["char", req.result]];
  return req.result;
}

/**
 * Persists one generated response message directly through SQL storage.
 * 생성된 응답 메시지를 SQL 저장소에 직접 저장함.
 *
 * @param chatId - Owning chat identifier. 소유 채팅 ID.
 * @param message - Message payload to save. 저장할 메시지 데이터.
 * @param position - Zero-based message position. 0 기반 메시지 위치.
 */
async function persistResponseMessage(
  chatId: string,
  message: Message,
  position: number,
) {
  const sql = await getSqlStorage();
  await sql.message.save(chatId, { ...message, position });
}

interface ResponseContentInput {
  options: NonStreamingOptions;
  content: string;
  msgIndex: number;
  removeIncompleteResponse: boolean;
  previousContent: string;
}

async function processResponseContent(input: ResponseContentInput) {
  const { options } = input;
  const characterId = activeSelection.chaId ?? options.currentChar.chaId;
  const chatId = activeSelection.chatId ?? options.currentChat.id;
  const processed = await processScriptFull(
    options.nowChatroom,
    options.reformatContent(input.previousContent + input.content),
    "editoutput",
    input.msgIndex,
    {},
    {
      characterId,
      chatId,
    },
  );
  if (input.removeIncompleteResponse) {
    processed.data = trimUntilPunctuation(processed.data);
  }

  const inlay = runInlayScreen(options.currentChar, processed.data);
  return {
    result: inlay.text,
    emoChanged: processed.emoChanged,
    inlayPromise: inlay.promise,
  };
}

function createGeneratedMessage(
  options: NonStreamingOptions,
  role: Message["role"],
  data: string,
): Message {
  const finishReason =
    options.req.type === "success" ? options.req.finishReason : undefined;
  if (finishReason) {
    options.generationInfo.stopReason = finishReason;
    options.generationInfo.truncated = isTruncatedFinishReason(finishReason);
  }
  return {
    role,
    data,
    saying: options.currentChar.chaId,
    time: Date.now(),
    generationInfo: options.generationInfo,
    promptInfo: options.promptInfo,
    chatId: options.generationId,
  };
}

async function storeFirstResponse(
  options: NonStreamingOptions,
  response: ResponseTuple,
  result: string,
  inlayPromise?: Promise<string>,
) {
  const messages = options.currentChat.message;
  const chatId = options.currentChat.id;
  if (options.continueGeneration) {
    const index = messages.length - 1;
    const message = createGeneratedMessage(options, "char", result);
    messages[index] = message;
    if (inlayPromise) message.data = await inlayPromise;
    await persistResponseMessage(chatId, message, index);
    return message.chatId;
  }

  messages.push(createGeneratedMessage(options, response[0], result));
  const index = messages.length - 1;
  const message = messages[index];
  if (inlayPromise) message.data = await inlayPromise;
  await persistResponseMessage(chatId, message, index);
  return message.chatId;
}

async function processSingleResponse(
  options: NonStreamingOptions,
  response: ResponseTuple,
  index: number,
  removeIncompleteResponse: boolean,
) {
  const messages = options.currentChat.message;
  const isContinuation = index === 0 && !!options.continueGeneration;
  const msgIndex = isContinuation ? messages.length - 1 : messages.length;
  const previousContent = isContinuation ? messages[msgIndex].data : "";
  return processResponseContent({
    options,
    content: response[1],
    msgIndex,
    removeIncompleteResponse,
    previousContent,
  });
}

async function notifyOutputListener(
  options: NonStreamingOptions,
  currentChat: Chat,
  outputMessageId?: string,
) {
  if (!outputMessageId) return;
  await runChatOutputListeners(
    options.currentChar,
    currentChat,
    options.selectedChar,
    options.selectedChat,
    findMessageIndexByChatId(currentChat, outputMessageId),
  );
}

async function consumeNonStreamingResponses(
  options: NonStreamingOptions,
  responses: readonly ResponseTuple[],
  settings: NonStreamingSettings,
) {
  const rerolls: string[] = [];
  let result = "";
  let emoChanged = false;
  let outputMessageId: string | undefined;

  for (let index = 0; index < responses.length; index++) {
    const processed = await processSingleResponse(
      options,
      responses[index],
      index,
      settings.removeIncompleteResponse,
    );
    result = processed.result;
    emoChanged = processed.emoChanged;
    if (index === 0) {
      outputMessageId = await storeFirstResponse(
        options,
        responses[index],
        result,
        processed.inlayPromise,
      );
      if (!options.continueGeneration) rerolls.push(result);
    } else rerolls.push(result);

    if (settings.ttsAutoSpeech) {
      await sayTTS(options.currentChar, result);
    }
  }
  return { rerolls, result, emoChanged, outputMessageId };
}

export async function processNonStreamingResponse(
  options: NonStreamingOptions,
) {
  const sql = await getSqlStorage();
  const settingValues = await sql.setting.getMany([
    "removeIncompleteResponse",
    "ttsAutoSpeech",
  ]);
  const settings: NonStreamingSettings = {
    removeIncompleteResponse:
      settingValues.removeIncompleteResponse ?? false,
    ttsAutoSpeech: settingValues.ttsAutoSpeech ?? false,
  };
  const consumed = await consumeNonStreamingResponses(
    options,
    getResponses(options.req),
    settings,
  );
  if (consumed.rerolls.length > 1) {
    addRerolls(options.generationId, consumed.rerolls);
  }

  const triggered = await applyOutputTrigger(
    options.currentChar,
    options.selectedChar,
    options.selectedChat,
  );
  const listenerChatId = activeSelection.chatId ?? options.currentChat.id;
  const messageSnapshot = snapshotTriggeredMessages(
    options.currentChat.message,
  );
  await notifyOutputListener(
    options,
    triggered.currentChat,
    consumed.outputMessageId,
  );
  if (listenerChatId) {
    // Plugin output listeners rewrite messages in place; the generation only
    // commits its own last two messages afterwards.
    void commitTriggeredMessages(
      listenerChatId,
      messageSnapshot,
      triggered.currentChat.message,
    ).catch((error) => {
      console.error("[nonStreaming] Failed to persist listener rewrites:", error);
    });
  }
  return {
    ok: true as const,
    result: consumed.result,
    emoChanged: consumed.emoChanged,
    resendChat: triggered.resendChat,
    currentChat: triggered.currentChat,
  };
}
