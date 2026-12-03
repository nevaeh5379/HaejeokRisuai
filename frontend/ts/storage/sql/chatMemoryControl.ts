import type { ChatState as Chat } from "@risuai/protocol/domain/database.ts";
import { charactersState } from "./characterStorage.svelte";
import { appSettings } from "./settingsStorage.svelte";
import { getInitialChatLoadPages } from "../../chatLoadPages";
import { isCapacitor } from "../../platform";
import { isChatGenerationActive } from "../../process/chat/runtimeState";

let inactiveReleaseGeneration = 0;

/**
 * Cancels any idle eviction work scheduled during a previous character/chat transition.
 */
export function cancelInactiveChatMessageRelease(): void {
  inactiveReleaseGeneration += 1;
}

/**
 * Releases message arrays from inactive chats to keep memory usage bounded on
 * low-RAM devices (such as 4GB Android phones).
 *
 * @param getProtectedChatIds - Returns chat IDs that must remain resident.
 */
export function releaseInactiveChatMessages(
  getProtectedChatIds: () => Iterable<string>,
): void {
  const generation = ++inactiveReleaseGeneration;
  const run = () => {
    if (generation !== inactiveReleaseGeneration) return;
    const protectedIds = new Set(getProtectedChatIds());
    for (const char of charactersState.list) {
      for (const rawChat of char?.chats ?? []) {
        const chat = rawChat as Chat | undefined;
        if (!chat?.id || protectedIds.has(chat.id)) continue;
        if (isChatGenerationActive(chat.id)) continue;
        if (chat.messagesLoaded !== true || !Array.isArray(chat.message)) {
          continue;
        }
        if (chat.message.length === 0) continue;
        chat.message = [];
        chat.messagesLoaded = false;
        chat.messagesFullyLoaded = false;
        chat.messageOffset = undefined;
      }
    }
  };

  if (isCapacitor) {
    run();
  } else if (typeof requestIdleCallback === "function") {
    requestIdleCallback(run, { timeout: 2000 });
  } else {
    setTimeout(run, 100);
  }
}

/**
 * Trims a chat's resident message window down to the configured page window.
 *
 * @param chatId - Chat identifier to compact.
 */
export function compactChatMessages(chatId: string): void {
  if (!chatId) return;
  let chat = undefined;
  for (const char of charactersState.list) {
    const found = char?.chats?.find((c) => c?.id === chatId);
    if (found) {
      chat = found;
      break;
    }
  }
  if (!chat || !Array.isArray(chat.message)) return;
  const maxResident = Math.max(60, getInitialChatLoadPages(appSettings) * 30);
  if (chat.message.length <= maxResident) return;
  const trimCount = chat.message.length - maxResident;
  chat.message = chat.message.slice(trimCount);
  chat.messageOffset = (chat.messageOffset ?? 0) + trimCount;
  chat.messagesFullyLoaded = false;
}

/**
 * No-op placeholder for symmetry with {@link compactChatMessages}.
 */
export function cancelChatMessageCompaction(_chatId: string): void {}
