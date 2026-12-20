import { displayController } from "../../../chatRender";
import {
  activeSelection,
  selectChat,
} from "../../../storage/sql/activeSelection.svelte";
import { getSqlStorage } from "../../../storage/sql/sqlStorageFactory";
import { releaseInactiveChatMessages } from "../../../storage/sql/chatMemoryControl";
import { getProtectedChatIds } from "../../../memory/chatWorkingSet";

export const chatFoldedState = $state<{
  data: null | {
    targetCharacterId: string;
    targetChatId: string;
    targetMessageId: string;
  };
}>({
  data: null,
});

//Since its exported, we cannot use $derived here
export const chatFoldedStateMessageIndex = $state({
  index: -1,
});

$effect.root(() => {
  $effect(() => {
    const folded = chatFoldedState.data;
    if (!folded) return;

    const chaId = activeSelection.chaId;
    const chatId = activeSelection.chatId;
    if (!chaId || !chatId) return;
    if (
      folded.targetCharacterId !== chaId ||
      folded.targetChatId !== chatId
    ) {
      chatFoldedState.data = null;
    }
  });

  $effect(() => {
    const folded = chatFoldedState.data;
    if (folded === null) {
      chatFoldedStateMessageIndex.index = -1;
      return;
    }
    const chatId = activeSelection.chatId;
    if (!chatId) return;

    let cancelled = false;
    void (async () => {
      try {
        const sql = await getSqlStorage();
        const messages = await sql.message.list(chatId);
        if (cancelled) return;
        const messageIndex = messages.findIndex((v) => {
          return folded.targetMessageId === v.chatId;
        });
        if (messageIndex === -1) {
          console.warn(
            "Target message for folding id" +
              folded.targetMessageId +
              " not found",
          );
          chatFoldedStateMessageIndex.index = -1;
          return;
        }
        chatFoldedStateMessageIndex.index = messageIndex;
      } catch {
        if (!cancelled) chatFoldedStateMessageIndex.index = -1;
      }
    })();

    return () => {
      cancelled = true;
    };
  });
});

export async function foldChatToMessage(
  targetMessageIdOrIndex: string | number,
) {
  const chaId = activeSelection.chaId;
  const chatId = activeSelection.chatId;
  if (!chaId || !chatId) return;
  let targetMessageId = "";
  if (typeof targetMessageIdOrIndex === "number") {
    const sql = await getSqlStorage();
    const messages = await sql.message.list(chatId);
    const message = messages[targetMessageIdOrIndex];
    targetMessageId = message?.chatId ?? "";
  } else targetMessageId = targetMessageIdOrIndex;

  chatFoldedState.data = {
    targetCharacterId: chaId,
    targetChatId: chatId,
    targetMessageId: targetMessageId,
  };
}

export async function changeChatTo(IdOrIndex: string | number) {
  const chaId = activeSelection.chaId;
  if (!chaId) return;
  const sql = await getSqlStorage();
  const chats = await sql.chat.list(chaId);
  let index = -1;
  if (typeof IdOrIndex === "number") index = IdOrIndex;

  if (typeof IdOrIndex === "string") {
    index = chats.findIndex((v) => v.id === IdOrIndex);
  }

  if (index === -1 || !chats[index]) return;

  const nextChat = chats[index];
  selectChat(nextChat.id);
  displayController.reload();
  releaseInactiveChatMessages(() => getProtectedChatIds([nextChat?.id]));
}

export async function createChatCopyName(
  originalName: string,
  type: "Copy" | "Branch" = "Copy",
  existingChats?: Array<{ name?: string }>,
): Promise<string> {
  let name = (originalName || "Chat")
    .replaceAll(/\(((Copy|Branch)( \d+)?)\)$/g, "")
    .trim();
  if (!name) name = "Chat";
  let copyIndex = 1;
  let newName = `${name} (${type})`;
  let chats = existingChats;
  if (!chats) {
    const chaId = activeSelection.chaId;
    const sql = await getSqlStorage();
    chats = chaId ? await sql.chat.list(chaId) : [];
  }
  while (chats.some((v) => v?.name === newName)) {
    copyIndex++;
    newName = `${name} (${type} ${copyIndex})`;
  }
  return newName;
}
