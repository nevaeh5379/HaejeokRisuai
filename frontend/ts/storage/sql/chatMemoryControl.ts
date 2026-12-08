import { activeCharacterState } from "./activeCharacter.svelte";
import { appSettings } from "./settingsStorage.svelte";
import { getInitialChatLoadPages } from "../../chatLoadPages";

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
 * Under the active-only architecture, unselected chats are never retained in
 * memory; this trims the active window if the active chat is not protected.
 *
 * @param getProtectedChatIds - Returns chat IDs that must remain resident.
 */
export function releaseInactiveChatMessages(
  getProtectedChatIds: () => Iterable<string>,
): void {
  const generation = ++inactiveReleaseGeneration;
  if (generation !== inactiveReleaseGeneration) return;
  const protectedIds = new Set(getProtectedChatIds());
  if (
    activeCharacterState.activeChatId &&
    !protectedIds.has(activeCharacterState.activeChatId)
  ) {
    compactChatMessages(activeCharacterState.activeChatId);
  }
}

/**
 * Trims the active chat's resident message window down to the configured page window.
 *
 * @param chatId - Chat identifier to compact.
 */
export function compactChatMessages(chatId: string): void {
  if (!chatId || activeCharacterState.activeChatId !== chatId) return;
  const maxResident = Math.max(60, getInitialChatLoadPages(appSettings) * 30);
  if (activeCharacterState.messages.length <= maxResident) return;
  const trimCount = activeCharacterState.messages.length - maxResident;
  activeCharacterState.messages =
    activeCharacterState.messages.slice(trimCount);
  activeCharacterState.messageOffset += trimCount;
  activeCharacterState.messagesFullyLoaded = false;
}

/**
 * No-op placeholder for symmetry with {@link compactChatMessages}.
 */
export function cancelChatMessageCompaction(_chatId: string): void {}
