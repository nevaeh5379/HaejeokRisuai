import { onBoundaryError } from "@risuai/protocol/boundaries/error.ts";
import {
  toLegacyCharacterSnapshot,
  toLegacyChatSnapshot,
} from "../../plugins/legacyObjects";
import type { Message } from "@risuai/protocol/domain/database.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import {
  diffChatUpdate,
  snapshotChatFields,
} from "src/ts/storage/sql/character/chatPatchDiff";
import {
  commitTriggeredMessages,
  snapshotTriggeredMessages,
} from "src/ts/storage/sql/messagePersistence";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { loadChatMessages } from "src/ts/storage/sql/messagePersistence";
import { pluginV2 } from "../../plugins/plugins.svelte";
import { loadChatVarTarget } from "../../parser/chatVar.svelte";
import { risuChatParser } from "../scripts/scripts";
import { runTrigger } from "../scripts/triggers";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import { safeStructuredClone } from "../../util/polyfill";

type Chat = ChatFields & { message: Message[] };

const CHAT_READ_KEYS: [keyof ChatFields, ...(keyof ChatFields)[]] = [
  "id",
  "characterId",
  "position",
  "lastDate",
  "activeBranchId",
  "note",
  "globalAuthorNoteId",
  "name",
  "localLore",
  "sdData",
  "supaMemoryData",
  "hypaV2Data",
  "lastMemory",
  "suggestMessages",
  "isStreaming",
  "activeStreamingDisplayOptimizationMode",
  "scriptstate",
  "modules",
  "bindedPersona",
  "fmIndex",
  "hypaV3Data",
  "folderId",
  "bookmarks",
  "useLocallySetGlobalVariables",
  "GLGlobalVariables",
  "onboardingDone",
  "btwSessions",
  "activeBtwSessionId",
];

export function findMessageIndexByChatId(chat: Chat, chatId?: string) {
  if (!chatId) return -1;
  return chat.message.findIndex((message) => message.chatId === chatId);
}

export async function runChatOutputListeners(
  ...args: [
    char: character,
    chat: Chat,
    characterIndex: number,
    chatIndex: number,
    messageIndex: number,
  ]
) {
  const [char, chat, characterIndex, chatIndex, messageIndex] = args;
  if (pluginV2.chatOutput.size === 0) return;
  const charSnapshot = toLegacyCharacterSnapshot(safeStructuredClone(char));
  const chatSnapshot = toLegacyChatSnapshot(safeStructuredClone(chat));
  for (const listener of pluginV2.chatOutput) {
    try {
      await listener({
        char: charSnapshot,
        chat: chatSnapshot,
        characterIndex,
        chatIndex,
        messageIndex,
      });
    } catch (error) {
      console.error(error);
    }
  }
}

function runCurrentChatVariables(
  chat: Chat,
  currentChar: character,
  chatTarget: ChatExecutionTarget,
) {
  for (const message of chat.message) {
    message.data = risuChatParser(message.data, {
      chara: currentChar,
      runVar: true,
      chatTarget,
    });
  }

  return chat;
}

export async function applyOutputTrigger(
  currentChar: character,
  _selectedChar: number,
  _selectedChat: number,
) {
  void _selectedChar;
  void _selectedChat;
  const chatId = activeSelection.chatId;
  const characterId = activeSelection.chaId ?? currentChar.chaId;
  if (!chatId) {
    throw new Error("Output trigger requires an active chat");
  }
  const sql = await getSqlStorage();
  const chatTarget: ChatExecutionTarget = {
    characterId,
    chatId,
  };
  const [chatFields, messages] = await Promise.all([
    sql.chat.read(chatId, ...CHAT_READ_KEYS),
    loadChatMessages(sql, chatId),
  ]);
  let currentChat: Chat = {
    ...chatFields,
    id: chatFields.id,
    message: messages,
  };
  const enrichedChatTarget = await loadChatVarTarget(chatTarget, {
    character: currentChar,
    chat: currentChat,
  });
  const messageSnapshot = snapshotTriggeredMessages(messages);
  const beforeChat = snapshotChatFields(currentChat);
  runCurrentChatVariables(currentChat, currentChar, enrichedChatTarget);
  const triggerResult = await runTrigger(currentChar, "output", {
    chat: currentChat,
    target: enrichedChatTarget,
  });
  if (triggerResult?.chat) {
    const replaced = triggerResult.chat;
    const chatPatch = diffChatUpdate(beforeChat, replaced);
    if (chatPatch) {
      await sql.chat.update(chatId, chatPatch);
    }
    currentChat = replaced;
  }
  // Chat variables and output triggers rewrite message bodies in memory only;
  // persist the rewrites so a reload does not show the unsubstituted text.
  void commitTriggeredMessages(
    chatId,
    messageSnapshot,
    currentChat.message,
  ).catch(
    onBoundaryError((error) => {
      console.error("[applyOutputTrigger] Failed to persist rewrites:", error);
    }),
  );
  return {
    currentChat,
    resendChat: !!triggerResult?.sendAIprompt,
  };
}
