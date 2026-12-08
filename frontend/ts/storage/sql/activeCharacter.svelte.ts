import { writable, get } from "svelte/store";
import {
  CHARACTER_KEYS,
  type CharacterFields,
  type CharacterUpdate,
} from "@risuai/protocol/domain/character.ts";
import type { ChatFields, ChatUpdate } from "@risuai/protocol/domain/chat.ts";
import type { Message } from "@risuai/protocol/domain/database.ts";
import type {
  ISqlStorage,
  SqlCharacterListItem,
} from "@risuai/storage-core/sqlStorage";
import { getSqlStorage, hasSqlStorage } from "./sqlStorageFactory";
import { onStorageChanged } from "./storageEvents.svelte";

/**
 * Exhaustive list of {@link ChatFields} keys for `ISqlStorage.chat.read`.
 */
export const CHAT_READ_KEYS: [keyof ChatFields, ...(keyof ChatFields)[]] = [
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

/**
 * Exhaustive list of {@link CharacterFields} keys for `ISqlStorage.character.read`.
 */
export const CHARACTER_READ_KEYS: [
  keyof CharacterFields,
  ...(keyof CharacterFields)[],
] = CHARACTER_KEYS as unknown as [
  keyof CharacterFields,
  ...(keyof CharacterFields)[],
];

/**
 * Lightweight chat summary kept in memory for the active character's chat list.
 * Never embeds message arrays.
 */
export interface ActiveChatSummary {
  id: string;
  position: number;
  name: string;
  folderId?: string;
  lastDate?: number;
}

/** Default number of recent messages loaded when opening a chat. */
export const DEFAULT_ACTIVE_MESSAGE_LIMIT = 50;

/**
 * Numeric index of the currently selected character in {@link characterListState.items}.
 * `-1` means no character is selected.
 */
export const selectedCharID = writable<number>(-1);

/**
 * Lightweight reactive list of stored characters (metadata rows only; no chats
 * or detailed fields are retained in memory).
 */
export const characterListState = $state<{
  items: SqlCharacterListItem[];
  total: number;
  loading: boolean;
}>({
  items: [],
  total: 0,
  loading: false,
});

/**
 * Lightweight reactive read mirror of ONLY the currently active character, its
 * chat summaries, the currently active chat fields, and the paginated message
 * window. Unselected characters and chats are never kept in memory.
 *
 * All mutations persist directly through {@link ISqlStorage}.
 */
export const activeCharacterState = $state<{
  id: string | null;
  character: CharacterFields | null;
  chats: ActiveChatSummary[];
  activeChatId: string | null;
  activeChatIndex: number;
  activeChat: ChatFields | null;
  messages: Message[];
  messageOffset: number;
  messageTotal: number;
  messagesFullyLoaded: boolean;
  loading: boolean;
}>({
  id: null,
  character: null,
  chats: [],
  activeChatId: null,
  activeChatIndex: 0,
  activeChat: null,
  messages: [],
  messageOffset: 0,
  messageTotal: 0,
  messagesFullyLoaded: true,
  loading: false,
});

const pendingWrites = new Set<Promise<unknown>>();

function trackWrite<T>(promise: Promise<T>): Promise<T> {
  pendingWrites.add(promise);
  void promise.finally(() => pendingWrites.delete(promise));
  return promise;
}

/**
 * Returns whether any character/chat/message writes are currently in flight.
 */
export function hasPendingCharacterWrites(): boolean {
  return pendingWrites.size > 0;
}

/**
 * Waits for all in-flight character/chat/message writes to settle.
 */
export async function flushPendingCharacterWrites(): Promise<void> {
  while (pendingWrites.size > 0) {
    await Promise.allSettled([...pendingWrites]);
  }
}

/**
 * Returns the numeric index of the currently selected character (`-1` if none).
 */
export function getSelectedCharacterId(): number {
  return get(selectedCharID);
}

/**
 * Returns the canonical string `chaId` of the currently selected character, or `null`.
 */
export function getSelectedCharacterChaId(): string | null {
  if (activeCharacterState.id) return activeCharacterState.id;
  const index = get(selectedCharID);
  if (index < 0 || index >= characterListState.items.length) return null;
  return characterListState.items[index]?.chaId ?? null;
}

/**
 * Resolves a character's lightweight list row by index.
 */
export function getCharacterListItemByIndex(
  index: number,
): SqlCharacterListItem | null {
  if (index < 0 || index >= characterListState.items.length) return null;
  return characterListState.items[index] ?? null;
}

/**
 * Resolves a character's lightweight list row by `chaId`.
 */
export function getCharacterListItemById(
  chaId: string | null | undefined,
): SqlCharacterListItem | null {
  if (!chaId) return null;
  return characterListState.items.find((item) => item.chaId === chaId) ?? null;
}

/**
 * Refreshes the lightweight character list from {@link ISqlStorage.character}.
 *
 * @param storage - Optional SQL storage instance; resolves singleton if omitted.
 */
export async function refreshCharacterList(
  storage?: ISqlStorage,
): Promise<SqlCharacterListItem[]> {
  const sql = storage ?? (hasSqlStorage() ? await getSqlStorage() : null);
  if (!sql) return characterListState.items;

  characterListState.loading = true;
  try {
    const total = await sql.character.count();
    const items =
      total > 0 ? await sql.character.list({ offset: 0, limit: total }) : [];
    characterListState.total = total;
    characterListState.items = items;

    // Keep numeric index aligned if the active character moved.
    if (activeCharacterState.id) {
      const idx = items.findIndex((i) => i.chaId === activeCharacterState.id);
      if (idx !== get(selectedCharID)) {
        selectedCharID.set(idx);
      }
    }
    return items;
  } catch {
    return characterListState.items;
  } finally {
    characterListState.loading = false;
  }
}

/**
 * Replaces the in-memory lightweight character list with pre-fetched summaries
 * (e.g., during startup hydration).
 */
export function installCharacterSummaries(
  items: SqlCharacterListItem[],
): void {
  characterListState.items = items;
  characterListState.total = items.length;
}

/**
 * Clears the currently active character and chat from memory.
 */
export function clearActiveCharacter(): void {
  activeCharacterState.id = null;
  activeCharacterState.character = null;
  activeCharacterState.chats = [];
  activeCharacterState.activeChatId = null;
  activeCharacterState.activeChatIndex = 0;
  activeCharacterState.activeChat = null;
  activeCharacterState.messages = [];
  activeCharacterState.messageOffset = 0;
  activeCharacterState.messageTotal = 0;
  activeCharacterState.messagesFullyLoaded = true;
  activeCharacterState.loading = false;
}

/**
 * Trailing messages that are shown but not in the freshly loaded SQL page yet
 * (the streaming placeholder and any message still being committed).
 *
 * shortcut: an externally emptied chat keeps showing its last in-memory tail
 * until the next chat switch, when no persisted id truncates the trailing run.
 */
function trailingUnsavedMessages(
  current: readonly Message[],
  persisted: readonly Message[],
): Message[] {
  if (current.length === 0) return [];
  const persistedIds = new Set(persisted.map((message) => message.chatId));
  let unsaved = 0;
  for (let index = current.length - 1; index >= 0; index--) {
    const id = current[index]?.chatId;
    if (id && !persistedIds.has(id)) unsaved += 1;
    else break;
  }
  return unsaved > 0 ? current.slice(current.length - unsaved) : [];
}

/**
 * Loads the active chat's fields and most recent message window from {@link ISqlStorage}.
 *
 * Reloading the chat the user is already viewing never shrinks the visible
 * window and never drops messages SQL has not persisted yet.
 *
 * @param chatId - Chat ID to load.
 * @param storage - Optional SQL storage instance.
 * @param messageLimit - Minimum number of trailing messages to hydrate.
 */
export async function refreshActiveChat(
  chatId?: string,
  storage?: ISqlStorage,
  messageLimit = DEFAULT_ACTIVE_MESSAGE_LIMIT,
): Promise<ChatFields | null> {
  const targetId = chatId ?? activeCharacterState.activeChatId;
  if (!targetId) {
    activeCharacterState.activeChat = null;
    activeCharacterState.messages = [];
    activeCharacterState.messageOffset = 0;
    activeCharacterState.messageTotal = 0;
    activeCharacterState.messagesFullyLoaded = true;
    return null;
  }

  const sql = storage ?? (hasSqlStorage() ? await getSqlStorage() : null);
  if (!sql) return activeCharacterState.activeChat;

  const sameChat = targetId === activeCharacterState.activeChatId;
  const previousMessages = activeCharacterState.messages;
  const limit = Math.max(
    messageLimit,
    sameChat ? previousMessages.length : 0,
  );

  try {
    const [fields, page] = await Promise.all([
      sql.chat.read(targetId, ...CHAT_READ_KEYS),
      sql.message.page(targetId, undefined, limit),
    ]);
    const unsaved = sameChat
      ? trailingUnsavedMessages(previousMessages, page.messages)
      : [];
    activeCharacterState.activeChatId = targetId;
    activeCharacterState.activeChat = fields;
    activeCharacterState.messages = unsaved.length
      ? [...page.messages, ...unsaved]
      : page.messages;
    activeCharacterState.messageOffset = page.offset;
    activeCharacterState.messageTotal = page.total + unsaved.length;
    activeCharacterState.messagesFullyLoaded = !page.hasMore;
    const idx = activeCharacterState.chats.findIndex((c) => c.id === targetId);
    if (idx >= 0) activeCharacterState.activeChatIndex = idx;
    return fields;
  } catch {
    return activeCharacterState.activeChat;
  }
}

/**
 * Loads the currently active character's domain fields, chat summaries, and
 * active chat window from {@link ISqlStorage}.
 *
 * @param chaId - Optional character ID; defaults to {@link activeCharacterState.id}.
 * @param storage - Optional SQL storage instance.
 */
export async function refreshActiveCharacter(
  chaId?: string,
  storage?: ISqlStorage,
): Promise<CharacterFields | null> {
  const targetId = chaId ?? activeCharacterState.id;
  if (!targetId) {
    clearActiveCharacter();
    return null;
  }

  const sql = storage ?? (hasSqlStorage() ? await getSqlStorage() : null);
  if (!sql) return activeCharacterState.character;

  activeCharacterState.loading = true;
  try {
    const fields = await sql.character.read(targetId, ...CHARACTER_READ_KEYS);
    const chatCount = await sql.chat.count(targetId);
    const chatRows =
      chatCount > 0
        ? await sql.chat.list(targetId, { offset: 0, limit: chatCount })
        : [];
    const summaries: ActiveChatSummary[] = await Promise.all(
      chatRows.map(async (row) => {
        try {
          const meta = await sql.chat.read(
            row.id,
            "name",
            "folderId",
            "lastDate",
          );
          return {
            id: row.id,
            position: row.position,
            name: meta.name ?? "",
            folderId: meta.folderId,
            lastDate: meta.lastDate,
          };
        } catch {
          return { id: row.id, position: row.position, name: "" };
        }
      }),
    );

    activeCharacterState.id = targetId;
    activeCharacterState.character = fields;
    activeCharacterState.chats = summaries;

    const currentChatId =
      activeCharacterState.activeChatId &&
      summaries.some((c) => c.id === activeCharacterState.activeChatId)
        ? activeCharacterState.activeChatId
        : (summaries[0]?.id ?? null);

    activeCharacterState.activeChatId = currentChatId;
    activeCharacterState.activeChatIndex = currentChatId
      ? Math.max(
          0,
          summaries.findIndex((c) => c.id === currentChatId),
        )
      : 0;

    if (currentChatId) {
      await refreshActiveChat(currentChatId, sql);
    } else {
      activeCharacterState.activeChat = null;
      activeCharacterState.messages = [];
      activeCharacterState.messageOffset = 0;
      activeCharacterState.messageTotal = 0;
      activeCharacterState.messagesFullyLoaded = true;
    }

    return fields;
  } catch {
    return activeCharacterState.character;
  } finally {
    activeCharacterState.loading = false;
  }
}

/**
 * Selects a character by numeric list index or canonical `chaId`, releasing
 * the previous character's details from memory and loading only the new one.
 *
 * @param idOrIndex - Character list index (`-1` to deselect) or `chaId` string.
 */
export async function selectCharacterById(
  idOrIndex: number | string | null | undefined,
): Promise<void> {
  if (idOrIndex === null || idOrIndex === undefined || idOrIndex === -1 || idOrIndex === "") {
    if (get(selectedCharID) !== -1) selectedCharID.set(-1);
    clearActiveCharacter();
    return;
  }

  let index = -1;
  let chaId: string | null = null;
  if (typeof idOrIndex === "number") {
    index = idOrIndex;
    chaId = characterListState.items[index]?.chaId ?? null;
  } else {
    chaId = idOrIndex;
    index = characterListState.items.findIndex((item) => item.chaId === chaId);
  }

  if (index !== get(selectedCharID)) {
    selectedCharID.set(index);
  }

  if (!chaId) {
    clearActiveCharacter();
    return;
  }

  if (activeCharacterState.id !== chaId) {
    activeCharacterState.activeChatId = null;
    activeCharacterState.activeChatIndex = 0;
  }
  await refreshActiveCharacter(chaId);
}

/**
 * Selects a chat within the currently active character by index.
 *
 * @param index - Zero-based chat index in {@link activeCharacterState.chats}.
 */
export async function selectChatByIndex(index: number): Promise<void> {
  const summary = activeCharacterState.chats[index];
  if (!summary) return;
  activeCharacterState.activeChatIndex = index;
  await refreshActiveChat(summary.id);
}

/**
 * Selects a chat within the currently active character by chat ID.
 *
 * @param chatId - Persistent chat identifier.
 */
export async function selectChatById(chatId: string): Promise<void> {
  const idx = activeCharacterState.chats.findIndex((c) => c.id === chatId);
  if (idx >= 0) activeCharacterState.activeChatIndex = idx;
  await refreshActiveChat(chatId);
}

/**
 * Loads an earlier page of messages for the active chat and prepends them.
 *
 * @param limit - Page size to fetch.
 * @returns `true` if older messages were loaded.
 */
export async function loadOlderActiveMessages(
  limit = DEFAULT_ACTIVE_MESSAGE_LIMIT,
): Promise<boolean> {
  const chatId = activeCharacterState.activeChatId;
  if (!chatId || activeCharacterState.messagesFullyLoaded) return false;
  if (!hasSqlStorage()) return false;

  const sql = await getSqlStorage();
  const page = await sql.message.page(
    chatId,
    activeCharacterState.messageOffset,
    limit,
  );
  if (page.messages.length === 0) {
    activeCharacterState.messagesFullyLoaded = true;
    return false;
  }

  activeCharacterState.messages = [
    ...page.messages,
    ...activeCharacterState.messages,
  ];
  activeCharacterState.messageOffset = page.offset;
  activeCharacterState.messageTotal = page.total;
  activeCharacterState.messagesFullyLoaded = !page.hasMore;
  return true;
}

/**
 * Persists a partial patch to the active character through {@link ISqlStorage.character.update}
 * and updates the reactive mirror.
 *
 * @param patch - Partial character fields to persist.
 */
export async function updateActiveCharacter(
  patch: CharacterUpdate,
): Promise<void> {
  const chaId = activeCharacterState.id;
  if (!chaId || !hasSqlStorage()) return;
  if (activeCharacterState.character) {
    Object.assign(activeCharacterState.character, patch);
  }
  const sql = await getSqlStorage();
  await trackWrite(sql.character.update(chaId, patch));
}

/**
 * Persists a partial patch to the active chat through {@link ISqlStorage.chat.update}
 * and updates the reactive mirror.
 *
 * @param patch - Partial chat fields to persist.
 */
export async function updateActiveChat(patch: ChatUpdate): Promise<void> {
  const chatId = activeCharacterState.activeChatId;
  if (!chatId || !hasSqlStorage()) return;
  if (activeCharacterState.activeChat) {
    Object.assign(activeCharacterState.activeChat, patch);
  }
  const sql = await getSqlStorage();
  await trackWrite(sql.chat.update(chatId, patch));
}

/**
 * Persists one message in the active chat through {@link ISqlStorage.message.save}.
 *
 * @param message - Message payload to save.
 * @param position - Absolute zero-based position in the chat.
 */
export async function saveActiveMessage(
  message: Message,
  position: number,
): Promise<void> {
  const chatId = activeCharacterState.activeChatId;
  if (!chatId || !hasSqlStorage()) return;
  const sql = await getSqlStorage();
  await trackWrite(sql.message.save(chatId, { ...message, position }));
}

/**
 * Deletes one message in the active chat through {@link ISqlStorage.message.delete}.
 *
 * @param messageId - Message `chatId` identifier to remove.
 */
export async function deleteActiveMessage(messageId: string): Promise<void> {
  const chatId = activeCharacterState.activeChatId;
  if (!chatId || !hasSqlStorage()) return;
  const sql = await getSqlStorage();
  await trackWrite(sql.message.delete(chatId, messageId));
}

/**
 * Quiet period used to merge the storage-change notifications a single user
 * action emits (message save + chat patch + character touch) into one reload.
 */
const STORAGE_EVENT_REFRESH_DELAY_MS = 100;

const dirtyRefreshes = { character: false, chat: false, message: false };
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let refreshLoop: Promise<void> | null = null;

/**
 * Coalesce invalidation storms: every write through the wrapped
 * {@link ISqlStorage} notifies its domain, and a naive per-notification reload
 * would re-read the whole active character once per write.
 */
function invalidateActiveCharacter(
  domain: keyof typeof dirtyRefreshes,
): void {
  dirtyRefreshes[domain] = true;
  refreshTimer ??= setTimeout(() => {
    refreshTimer = null;
    runDirtyRefreshes();
  }, STORAGE_EVENT_REFRESH_DELAY_MS);
}

/** Runs at most one reload loop; domains dirtied mid-reload reload again after. */
function runDirtyRefreshes(): void {
  refreshLoop ??= (async () => {
    try {
      while (
        dirtyRefreshes.character ||
        dirtyRefreshes.chat ||
        dirtyRefreshes.message
      ) {
        const character = dirtyRefreshes.character;
        const chat = dirtyRefreshes.chat;
        const message = dirtyRefreshes.message;
        dirtyRefreshes.character = false;
        dirtyRefreshes.chat = false;
        dirtyRefreshes.message = false;

        if (character) await refreshCharacterList();
        if (character || chat) {
          if (activeCharacterState.id) {
            await refreshActiveCharacter(activeCharacterState.id);
          }
        } else if (message && activeCharacterState.activeChatId) {
          await refreshActiveChat(activeCharacterState.activeChatId);
        }
      }
    } finally {
      refreshLoop = null;
    }
  })();
}

onStorageChanged("character", () => invalidateActiveCharacter("character"));
onStorageChanged("chat", () => invalidateActiveCharacter("chat"));
onStorageChanged("message", () => invalidateActiveCharacter("message"));
