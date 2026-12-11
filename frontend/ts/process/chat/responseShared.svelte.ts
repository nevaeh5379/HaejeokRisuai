import {
  toLegacyCharacterSnapshot,
  toLegacyChatSnapshot,
} from "../../plugins/legacyObjects";
import type { ChatState as Chat } from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import {
  activeCharacterState,
  updateActiveChat,
} from "src/ts/storage/sql/activeCharacter.svelte";
import {
  diffChatUpdate,
  snapshotChatFields,
} from "src/ts/storage/sql/character/chatPatchDiff";
import {
  commitTriggeredMessages,
  snapshotTriggeredMessages,
} from "src/ts/storage/sql/messagePersistence";
import { pluginV2 } from "../../plugins/plugins.svelte";
import { risuChatParser } from "../scripts";
import { runTrigger } from "../triggers";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";

export function findMessageIndexByChatId(chat: Chat, chatId?: string) {
  if (!chatId) return -1;
  return chat.message.findIndex((message) => message.chatId === chatId);
}

export async function runChatOutputListeners(
  char: character,
  chat: Chat,
  characterIndex: number,
  chatIndex: number,
  messageIndex: number,
) {
  if (pluginV2.chatOutput.size === 0) return;
  const charSnapshot = toLegacyCharacterSnapshot($state.snapshot(char));
  const chatSnapshot = toLegacyChatSnapshot($state.snapshot(chat));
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
  const chatTarget: ChatExecutionTarget = {
    characterId: activeCharacterState.id!,
    chatId: activeCharacterState.activeChatId!,
  };
  let currentChat = {
    ...activeCharacterState.activeChat,
    message: activeCharacterState.messages,
  } as Chat;
  const chatId = activeCharacterState.activeChatId!;
  const messageSnapshot = snapshotTriggeredMessages(
    activeCharacterState.messages,
  );
  const beforeChat = snapshotChatFields(currentChat);
  runCurrentChatVariables(currentChat, currentChar, chatTarget);
  const triggerResult = await runTrigger(currentChar, "output", {
    chat: currentChat,
    target: chatTarget,
  });
  if (triggerResult?.chat) {
    const replaced = triggerResult.chat;
    if (
      Array.isArray(replaced.message) &&
      replaced.message !== activeCharacterState.messages
    ) {
      activeCharacterState.messages = replaced.message;
    }
    const chatPatch = diffChatUpdate(beforeChat, replaced);
    if (chatPatch) {
      void updateActiveChat(chatPatch);
    }
    currentChat = replaced;
  }
  // Chat variables and output triggers rewrite message bodies in memory only;
  // persist the rewrites so a reload does not show the unsubstituted text.
  void commitTriggeredMessages(
    chatId,
    messageSnapshot,
    activeCharacterState.messages,
  ).catch((error) => {
    console.error("[applyOutputTrigger] Failed to persist rewrites:", error);
  });
  return {
    currentChat,
    resendChat: !!triggerResult?.sendAIprompt,
  };
}
