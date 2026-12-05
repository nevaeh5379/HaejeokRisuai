import {
  toLegacyCharacterSnapshot,
  toLegacyChatSnapshot,
} from "../../plugins/legacyObjects";
import type { ChatState as Chat } from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { charactersState } from "src/ts/storage/sql/characterStorage.svelte";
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
  selectedChar: number,
  selectedChat: number,
) {
  const chatTarget: ChatExecutionTarget = {
    characterId: charactersState.list[selectedChar].chaId,
    chatId: charactersState.list[selectedChar].chats[selectedChat].id!,
  };
  charactersState.list[selectedChar].chats[selectedChat] =
    runCurrentChatVariables(
      charactersState.list[selectedChar].chats[selectedChat],
      currentChar,
      chatTarget,
    );
  let currentChat = charactersState.list[selectedChar].chats[selectedChat];
  const triggerResult = await runTrigger(currentChar, "output", {
    chat: currentChat,
    target: chatTarget,
  });
  if (triggerResult?.chat) currentChat = triggerResult.chat;
  charactersState.list[selectedChar].chats[selectedChat] = currentChat;
  return {
    currentChat: charactersState.list[selectedChar].chats[selectedChat],
    resendChat: !!triggerResult?.sendAIprompt,
  };
}
