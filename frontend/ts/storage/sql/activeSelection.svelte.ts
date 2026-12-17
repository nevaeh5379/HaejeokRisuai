let activeCharId = $state<string | null>(null);
let activeChatId = $state<string | null>(null);

/**
 * Currently selected character and chat IDs.
 * 현재 선택된 캐릭터 및 채팅 ID입니다.
 */
export const activeSelection = {
  /** Selected character ID, or `null`. 선택된 캐릭터 ID이며 없으면 `null`입니다. */
  get chaId(): string | null {
    return activeCharId;
  },
  /** Selected chat ID, or `null`. 선택된 채팅 ID이며 없으면 `null`입니다. */
  get chatId(): string | null {
    return activeChatId;
  },
};

/**
 * Selects a character. Clears `chatId` when switching to a different character
 * unless `chatId` is explicitly given; keeps the current `chatId` when
 * re-selecting the same character without `chatId`.
 *
 * 캐릭터를 선택합니다. 다른 캐릭터로 전환할 때 `chatId`를 명시하지 않으면
 * `chatId`를 비우며, 같은 캐릭터를 `chatId` 없이 다시 선택하면 현재 `chatId`를 유지합니다.
 *
 * @param chaId - Character ID to select, or `null` to clear. 선택할 캐릭터 ID이며 해제 시 `null`입니다.
 * @param chatId - Optional chat ID to select alongside. 함께 선택할 채팅 ID입니다.
 */
export function selectCharacter(
  chaId: string | null,
  chatId?: string | null,
): void {
  const sameCharacter = chaId === activeCharId;
  if (sameCharacter && chatId === undefined) return;
  if (!sameCharacter) {
    activeCharId = chaId;
    activeChatId = chatId !== undefined ? chatId : null;
    return;
  }
  activeChatId = chatId !== undefined ? chatId : activeChatId;
}

/**
 * Selects a chat without touching the active character.
 * 활성 캐릭터는 건드리지 않고 채팅만 선택합니다.
 *
 * @param chatId - Chat to select, or `null` to clear. 선택할 채팅 ID이며 해제 시 `null`입니다.
 */
export function selectChat(chatId: string | null): void {
  activeChatId = chatId;
}

/**
 * Clears both the active character and active chat selection.
 * 활성 캐릭터와 활성 채팅 선택을 모두 해제합니다.
 */
export function clearActiveSelection(): void {
  activeCharId = null;
  activeChatId = null;
}
