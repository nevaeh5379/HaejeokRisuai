import { writable, get } from "svelte/store";
import type {
  CharacterFields,
  CharacterUpdate,
} from "@risuai/protocol/domain/character.ts";
import type {
  ChatFields,
  ChatUpdate,
  ExactChatUpdate,
} from "@risuai/protocol/domain/chat.ts";
import type { Message } from "@risuai/protocol/domain/database.ts";
import type {
  ISqlStorage,
  SqlCharacterListItem,
  SqlChatListItem,
} from "@risuai/storage-core/sqlStorage";
import { getSqlStorage, hasSqlStorage } from "../sqlStorageFactory";
import { onStorageChanged } from "../storageEvents.svelte";
import {
  CHARACTER_CHAT_VIEW_KEYS,
  CHARACTER_READ_KEYS,
  CHARACTER_SLICE_KEYS,
  CHAT_READ_KEYS,
  CHAT_SLICE_KEYS,
  CHAT_VIEW_KEYS,
  createDeferredCharacterDefaults,
  createDeferredChatDefaults,
  type CharacterSliceName,
  type ChatSliceName,
} from "./slices";

export {
  CHARACTER_CHAT_VIEW_KEYS,
  CHARACTER_READ_KEYS,
  CHARACTER_SLICE_KEYS,
  CHAT_READ_KEYS,
  CHAT_SLICE_KEYS,
  CHAT_VIEW_KEYS,
  type CharacterSliceName,
  type ChatSliceName,
};

/**
 * Lightweight chat summary kept in memory for the active character's chat list.
 * Never embeds message arrays.
 */
export type ActiveChatSummary = SqlChatListItem;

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
 * window. Heavy slices (`lore`, `profile`, `memory`) are loaded on demand and
 * discarded on character/chat switch to keep 4GB RAM usage minimal.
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
  /** Monotonically incremented on every DB read/slice hydration so UI auto-save effects ignore non-user updates. */
  hydrationVersion: number;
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
  hydrationVersion: 0,
});

// ── Selection & Slice Coordination State ────────────────────────────────────

let syncingSelectedCharId = false;
let characterLoadSeq = 0;
let chatLoadSeq = 0;

let inFlightCharacterLoad: {
  chaId: string;
  targetChatId?: string;
  targetChatIndex?: number;
  promise: Promise<CharacterFields | null>;
} | null = null;

let inFlightChatLoad: {
  chatId: string;
  promise: Promise<ChatFields | null>;
} | null = null;

const loadedCharacterSlices = new Set<CharacterSliceName>();
const inFlightCharacterSlices = new Map<CharacterSliceName, Promise<void>>();

const loadedChatSlices = new Set<ChatSliceName>();
const inFlightChatSlices = new Map<ChatSliceName, Promise<void>>();

const suppressedSelfWrites = {
  character: 0,
  chat: 0,
  message: 0,
};

const pendingWrites = new Set<Promise<unknown>>();

/**
 * Returns whether {@link selectedCharID} is currently being synchronized
 * internally by {@link selectCharacterById} or {@link refreshCharacterList}.
 *
 * Subscribers to `selectedCharID` check this flag to avoid re-entering
 * `selectCharacterById` and causing duplicate character/chat RPC loads.
 * `selectedCharID`가 내부적으로 동기화 중인지 여부를 반환합니다. 구독자는
 * 이 플래그를 확인해 `selectCharacterById` 재진입과 중복 RPC 로딩을 막습니다.
 */
export function isSyncingSelectedCharID(): boolean {
  return syncingSelectedCharId;
}

function setSelectedCharIdSilently(index: number): void {
  if (index === get(selectedCharID)) return;
  syncingSelectedCharId = true;
  try {
    selectedCharID.set(index);
  } finally {
    syncingSelectedCharId = false;
  }
}

function trackWrite<T>(promise: Promise<T>): Promise<T> {
  pendingWrites.add(promise);
  void promise.finally(() => pendingWrites.delete(promise));
  return promise;
}

/**
 * Runs a local optimistic write while suppressing the redundant
 * `onStorageChanged` self-echo that would otherwise trigger a full 6-RPC
 * reload 100ms later.
 * 낙관적 로컬 쓰기 실행 중 불필요한 `onStorageChanged` 자기 에코를 억제해
 * 100ms 뒤 전체 재로딩이 연쇄 발생하는 현상을 방지합니다.
 *
 * @param domain - Storage domain being written. 쓰기 대상 저장소 도메인입니다.
 * @param write - Promise performing the storage mutation. 저장소 변경을 수행하는 프로미스입니다.
 * @returns Result of the write promise. 쓰기 프로미스의 결과입니다.
 */
async function trackSelfWrite<T>(
  domain: keyof typeof suppressedSelfWrites,
  write: Promise<T>,
): Promise<T> {
  suppressedSelfWrites[domain] += 1;
  try {
    return await trackWrite(write);
  } finally {
    suppressedSelfWrites[domain] = Math.max(0, suppressedSelfWrites[domain] - 1);
  }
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

    // Keep numeric index aligned silently if the active character moved.
    if (activeCharacterState.id) {
      const idx = items.findIndex((i) => i.chaId === activeCharacterState.id);
      setSelectedCharIdSilently(idx);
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

function resetCharacterSliceCache(): void {
  loadedCharacterSlices.clear();
  inFlightCharacterSlices.clear();
}

function resetChatSliceCache(): void {
  loadedChatSlices.clear();
  inFlightChatSlices.clear();
}

/**
 * Clears the currently active character and chat from memory.
 */
export function clearActiveCharacter(): void {
  characterLoadSeq += 1;
  chatLoadSeq += 1;
  inFlightCharacterLoad = null;
  inFlightChatLoad = null;
  resetCharacterSliceCache();
  resetChatSliceCache();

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
 * Ensures a deferred heavy character slice (`"lore"` or `"profile"`) is loaded
 * into {@link activeCharacterState.character} in place.
 *
 * Concurrent callers for the same slice share one RPC request, and subsequent
 * calls are 0-RPC no-ops until the active character changes.
 * 지연된 대용량 캐릭터 슬라이스(`"lore"` 또는 `"profile"`)를
 * {@link activeCharacterState.character}에 제자리 병합합니다. 같은 슬라이스의
 * 동시 호출은 하나의 RPC를 공유하며, 캐릭터가 바뀌기 전까지 재호출은 RPC 없이
 * 즉시 반환됩니다.
 *
 * @param slice - Character slice to hydrate. 로드할 캐릭터 슬라이스입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 */
export async function ensureCharacterSlice(
  slice: CharacterSliceName,
  storage?: ISqlStorage,
): Promise<void> {
  const chaId = activeCharacterState.id;
  if (!chaId || !activeCharacterState.character) return;
  if (loadedCharacterSlices.has(slice)) return;

  const existing = inFlightCharacterSlices.get(slice);
  if (existing) return existing;

  const task = (async () => {
    const sql = storage ?? (hasSqlStorage() ? await getSqlStorage() : null);
    if (!sql) return;
    const keys = CHARACTER_SLICE_KEYS[slice];
    const partial = await sql.character.read(chaId, ...keys);
    if (activeCharacterState.id !== chaId || !activeCharacterState.character) {
      return;
    }
    Object.assign(activeCharacterState.character, partial);
    loadedCharacterSlices.add(slice);
    activeCharacterState.hydrationVersion += 1;
  })().finally(() => {
    inFlightCharacterSlices.delete(slice);
  });

  inFlightCharacterSlices.set(slice, task);
  return task;
}

/**
 * Ensures a deferred heavy chat slice (`"memory"` or `"lore"`) is loaded into
 * {@link activeCharacterState.activeChat} in place.
 * 지연된 대용량 채팅 슬라이스(`"memory"` 또는 `"lore"`)를
 * {@link activeCharacterState.activeChat}에 제자리 병합합니다.
 *
 * @param slice - Chat slice to hydrate. 로드할 채팅 슬라이스입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 */
export async function ensureChatSlice(
  slice: ChatSliceName,
  storage?: ISqlStorage,
): Promise<void> {
  const chatId = activeCharacterState.activeChatId;
  if (!chatId || !activeCharacterState.activeChat) return;
  if (loadedChatSlices.has(slice)) return;

  const existing = inFlightChatSlices.get(slice);
  if (existing) return existing;

  const task = (async () => {
    const sql = storage ?? (hasSqlStorage() ? await getSqlStorage() : null);
    if (!sql) return;
    const keys = CHAT_SLICE_KEYS[slice];
    const partial = await sql.chat.read(chatId, ...keys);
    if (
      activeCharacterState.activeChatId !== chatId ||
      !activeCharacterState.activeChat
    ) {
      return;
    }
    Object.assign(activeCharacterState.activeChat, partial);
    loadedChatSlices.add(slice);
    activeCharacterState.hydrationVersion += 1;
  })().finally(() => {
    inFlightChatSlices.delete(slice);
  });

  inFlightChatSlices.set(slice, task);
  return task;
}

/**
 * Ensures every deferred character and chat slice required for LLM prompt
 * construction and generation is hydrated in parallel.
 * LLM 프롬프트 구성과 생성에 필요한 모든 지연 캐릭터·채팅 슬라이스를 병렬로
 * 로드합니다.
 *
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 */
export async function ensureActiveGenerationSlices(
  storage?: ISqlStorage,
): Promise<void> {
  await Promise.all([
    ensureCharacterSlice("lore", storage),
    ensureCharacterSlice("profile", storage),
    ensureChatSlice("memory", storage),
    ensureChatSlice("lore", storage),
    (async () => {
      const [{ ensureModulesLoaded, moduleState }, { activePreset }] =
        await Promise.all([
          import("../moduleStorage.svelte"),
          import("../presetStorage.svelte"),
        ]);
      const presetRefs = activePreset.moduleIntergration
        ? activePreset.moduleIntergration
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
      const sandboxRefs = moduleState.sandboxGroups.flatMap((g) =>
        g.members.filter((m) => m.enabled !== false).map((m) => m.moduleId),
      );
      await ensureModulesLoaded(
        [
          ...moduleState.enabledModules,
          ...(activeCharacterState.activeChat?.modules ?? []),
          ...(activeCharacterState.character?.modules ?? []),
          ...presetRefs,
          ...sandboxRefs,
        ],
        storage,
      );
    })(),
  ]);
}

/**
 * Loads the active chat's lightweight view fields and most recent message
 * window from {@link ISqlStorage}.
 *
 * Deduplicates concurrent loads for the same chat and patches fields in place
 * when refreshing the currently open chat so Svelte 5 reactivity stays minimal.
 * {@link ISqlStorage}에서 활성 채팅의 경량 보기 필드와 최근 메시지 창을
 * 불러옵니다. 같은 채팅의 동시 요청을 병합하고, 이미 열린 채팅을 갱신할 때는
 * 제자리 패치로 Svelte 5 반응성 폭주를 줄입니다.
 *
 * @param chatId - Chat ID to load. 불러올 채팅 ID입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 * @param messageLimit - Minimum number of trailing messages to hydrate. 불러올 최근 메시지 수입니다.
 */
export async function refreshActiveChat(
  chatId?: string,
  storage?: ISqlStorage,
  messageLimit = DEFAULT_ACTIVE_MESSAGE_LIMIT,
): Promise<ChatFields | null> {
  const targetId = chatId ?? activeCharacterState.activeChatId;
  if (!targetId) {
    resetChatSliceCache();
    activeCharacterState.activeChat = null;
    activeCharacterState.messages = [];
    activeCharacterState.messageOffset = 0;
    activeCharacterState.messageTotal = 0;
    activeCharacterState.messagesFullyLoaded = true;
    return null;
  }

  if (inFlightChatLoad && inFlightChatLoad.chatId === targetId) {
    return inFlightChatLoad.promise;
  }

  const sql = storage ?? (hasSqlStorage() ? await getSqlStorage() : null);
  if (!sql) return activeCharacterState.activeChat;

  const seq = ++chatLoadSeq;
  const sameChat = targetId === activeCharacterState.activeChatId;
  const previousMessages = activeCharacterState.messages;
  const limit = Math.max(
    messageLimit,
    sameChat ? previousMessages.length : 0,
  );

  // When refreshing the same chat, re-read any slices that were already opened.
  const keysToRead: [keyof ChatFields, ...(keyof ChatFields)[]] = sameChat
    ? ([
        ...CHAT_VIEW_KEYS,
        ...(loadedChatSlices.has("memory") ? CHAT_SLICE_KEYS.memory : []),
        ...(loadedChatSlices.has("lore") ? CHAT_SLICE_KEYS.lore : []),
      ] as [keyof ChatFields, ...(keyof ChatFields)[]])
    : CHAT_VIEW_KEYS;

  const task = (async (): Promise<ChatFields | null> => {
    try {
      const [fields, page] = await Promise.all([
        sql.chat.read(targetId, ...keysToRead),
        sql.message.page(targetId, undefined, limit),
      ]);
      if (seq !== chatLoadSeq) return activeCharacterState.activeChat;

      if (!sameChat) {
        resetChatSliceCache();
      }

      const unsaved = sameChat
        ? trailingUnsavedMessages(previousMessages, page.messages)
        : [];
      activeCharacterState.activeChatId = targetId;
      if (sameChat && activeCharacterState.activeChat) {
        Object.assign(activeCharacterState.activeChat, fields);
      } else {
        activeCharacterState.activeChat = {
          ...createDeferredChatDefaults(),
          ...fields,
        } as ChatFields;
      }
      activeCharacterState.messages = unsaved.length
        ? [...page.messages, ...unsaved]
        : page.messages;
      activeCharacterState.messageOffset = page.offset;
      activeCharacterState.messageTotal = page.total + unsaved.length;
      activeCharacterState.messagesFullyLoaded = !page.hasMore;
      const idx = activeCharacterState.chats.findIndex((c) => c.id === targetId);
      if (idx >= 0) activeCharacterState.activeChatIndex = idx;
      activeCharacterState.hydrationVersion += 1;
      return activeCharacterState.activeChat;
    } catch {
      return activeCharacterState.activeChat;
    } finally {
      if (inFlightChatLoad?.chatId === targetId) {
        inFlightChatLoad = null;
      }
    }
  })();

  inFlightChatLoad = { chatId: targetId, promise: task };
  return task;
}

/**
 * Loads the currently active character's lightweight view fields, chat
 * summaries, and active chat window from {@link ISqlStorage}.
 *
 * Reads character fields and chat summaries in parallel, deduplicates
 * concurrent calls for the same character, and accepts an optional target chat
 * so opening a specific session never loads `chats[0]` first.
 * {@link ISqlStorage}에서 활성 캐릭터의 경량 보기 필드, 채팅 요약, 활성 채팅
 * 창을 불러옵니다. 캐릭터 필드와 채팅 요약을 병렬 조회하고, 같은 캐릭터의 동시
 * 호출을 병합하며, 대상 채팅을 직접 지정할 수 있어 불필요한 첫 채팅 로드를
 * 방지합니다.
 *
 * @param chaId - Optional character ID; defaults to {@link activeCharacterState.id}.
 * @param storage - Optional SQL storage instance.
 * @param options - Optional target chat ID or index to open directly.
 */
export async function refreshActiveCharacter(
  chaId?: string,
  storage?: ISqlStorage,
  options?: { chatId?: string; chatIndex?: number },
): Promise<CharacterFields | null> {
  const targetId = chaId ?? activeCharacterState.id;
  if (!targetId) {
    clearActiveCharacter();
    return null;
  }

  if (
    inFlightCharacterLoad &&
    inFlightCharacterLoad.chaId === targetId &&
    inFlightCharacterLoad.targetChatId === options?.chatId &&
    inFlightCharacterLoad.targetChatIndex === options?.chatIndex
  ) {
    return inFlightCharacterLoad.promise;
  }

  const sql = storage ?? (hasSqlStorage() ? await getSqlStorage() : null);
  if (!sql) return activeCharacterState.character;

  const seq = ++characterLoadSeq;
  const sameCharacter = targetId === activeCharacterState.id;
  const keysToRead: [keyof CharacterFields, ...(keyof CharacterFields)[]] =
    sameCharacter
      ? ([
          ...CHARACTER_CHAT_VIEW_KEYS,
          ...(loadedCharacterSlices.has("lore")
            ? CHARACTER_SLICE_KEYS.lore
            : []),
          ...(loadedCharacterSlices.has("profile")
            ? CHARACTER_SLICE_KEYS.profile
            : []),
        ] as [keyof CharacterFields, ...(keyof CharacterFields)[]])
      : CHARACTER_CHAT_VIEW_KEYS;

  const task = (async (): Promise<CharacterFields | null> => {
    activeCharacterState.loading = true;
    try {
      const [fields, summaries] = await Promise.all([
        sql.character.read(targetId, ...keysToRead),
        sql.chat.list(targetId),
      ]);
      if (seq !== characterLoadSeq) return activeCharacterState.character;

      if (!sameCharacter) {
        resetCharacterSliceCache();
        resetChatSliceCache();
      }

      activeCharacterState.id = targetId;
      if (sameCharacter && activeCharacterState.character) {
        Object.assign(activeCharacterState.character, fields);
      } else {
        activeCharacterState.character = {
          ...createDeferredCharacterDefaults(),
          ...fields,
        } as CharacterFields;
      }
      activeCharacterState.chats = summaries;
      activeCharacterState.hydrationVersion += 1;

      let currentChatId: string | null = null;
      if (
        options?.chatId &&
        summaries.some((c) => c.id === options.chatId)
      ) {
        currentChatId = options.chatId;
      } else if (
        options?.chatIndex !== undefined &&
        summaries[options.chatIndex]
      ) {
        currentChatId = summaries[options.chatIndex].id;
      } else if (
        sameCharacter &&
        activeCharacterState.activeChatId &&
        summaries.some((c) => c.id === activeCharacterState.activeChatId)
      ) {
        currentChatId = activeCharacterState.activeChatId;
      } else {
        currentChatId = summaries[0]?.id ?? null;
      }

      activeCharacterState.activeChatIndex = currentChatId
        ? Math.max(
            0,
            summaries.findIndex((c) => c.id === currentChatId),
          )
        : 0;

      if (currentChatId) {
        await refreshActiveChat(currentChatId, sql);
      } else {
        activeCharacterState.activeChatId = null;
        activeCharacterState.activeChat = null;
        activeCharacterState.messages = [];
        activeCharacterState.messageOffset = 0;
        activeCharacterState.messageTotal = 0;
        activeCharacterState.messagesFullyLoaded = true;
      }

      return activeCharacterState.character;
    } catch {
      return activeCharacterState.character;
    } finally {
      if (seq === characterLoadSeq) {
        activeCharacterState.loading = false;
      }
      if (inFlightCharacterLoad?.chaId === targetId) {
        inFlightCharacterLoad = null;
      }
    }
  })();

  inFlightCharacterLoad = {
    chaId: targetId,
    targetChatId: options?.chatId,
    targetChatIndex: options?.chatIndex,
    promise: task,
  };
  return task;
}

/**
 * Selects a character by numeric list index or canonical `chaId`, releasing
 * the previous character's details from memory and loading only the new one.
 *
 * Updates {@link selectedCharID} silently so subscribers do not re-enter and
 * trigger duplicate RPC loads.
 * 숫자 목록 인덱스 또는 정규 `chaId`로 캐릭터를 선택하고, 이전 캐릭터의 상세
 * 데이터를 메모리에서 해제합니다. 구독자 재진입에 의한 중복 RPC 로딩을 막기 위해
 * {@link selectedCharID}를 내부 동기화 플래그와 함께 갱신합니다.
 *
 * @param idOrIndex - Character list index (`-1` to deselect) or `chaId` string.
 * @param options - Optional target chat ID or index to open directly.
 */
export async function selectCharacterById(
  idOrIndex: number | string | null | undefined,
  options?: { chatId?: string; chatIndex?: number },
): Promise<void> {
  if (
    idOrIndex === null ||
    idOrIndex === undefined ||
    idOrIndex === -1 ||
    idOrIndex === ""
  ) {
    setSelectedCharIdSilently(-1);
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

  setSelectedCharIdSilently(index);

  if (!chaId) {
    clearActiveCharacter();
    return;
  }

  await refreshActiveCharacter(chaId, undefined, options);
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
 * Loads an earlier page of messages for the active chat and prepends them to
 * {@link activeCharacterState.messages}.
 *
 * @param limit - Number of older messages to prepend.
 * @returns Whether older messages were loaded.
 */
export async function loadOlderActiveMessages(
  limit = DEFAULT_ACTIVE_MESSAGE_LIMIT,
): Promise<boolean> {
  const chatId = activeCharacterState.activeChatId;
  if (!chatId || activeCharacterState.messagesFullyLoaded) return false;
  if (!hasSqlStorage()) return false;
  // Prepending shifts the absolute message index that the streaming and
  // non-streaming writers target, so older pages wait for the write to settle.
  if (
    activeCharacterState.activeChat?.isStreaming ||
    hasPendingCharacterWrites()
  ) {
    return false;
  }

  const sql = await getSqlStorage();
  const page = await sql.message.page(
    chatId,
    activeCharacterState.messageOffset,
    limit,
  );
  if (activeCharacterState.activeChatId !== chatId) return false;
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
 * Persists a partial update to the currently active character directly via
 * {@link ISqlStorage.character.update} and updates the reactive mirror in place
 * without triggering a full self-reload storm.
 *
 * @param patch - Partial character fields to persist.
 * @param chaIdOverride - Optional character ID when updating a non-active character.
 */
export async function updateActiveCharacter(
  patch: CharacterUpdate,
  chaIdOverride?: string,
): Promise<void> {
  const chaId = chaIdOverride ?? activeCharacterState.id;
  if (!chaId) return;
  if (activeCharacterState.id === chaId && activeCharacterState.character) {
    Object.assign(activeCharacterState.character, patch);
  }
  // Keep lightweight list row in sync for name/image/lastInteraction/trashTime.
  const listItem = characterListState.items.find((i) => i.chaId === chaId);
  if (listItem) {
    if (patch.name !== undefined) listItem.name = patch.name;
    if (patch.image !== undefined) listItem.image = patch.image ?? null;
    if (patch.lastInteraction !== undefined) {
      listItem.lastInteraction = patch.lastInteraction ?? null;
    }
    if (patch.trashTime !== undefined) {
      listItem.trashTime = patch.trashTime ?? null;
    }
  }
  const sql = await getSqlStorage();
  await trackSelfWrite("character", sql.character.update(chaId, patch));
}

/**
 * Persists a partial update to the currently active chat directly via
 * {@link ISqlStorage.chat.update} and updates the reactive mirror in place
 * without triggering a full self-reload storm.
 *
 * @param patch - Partial chat fields to persist.
 * @param chatIdOverride - Optional chat ID when updating a non-active chat.
 */
export async function updateActiveChat<T extends ExactChatUpdate<T>>(
  patch: T,
  chatIdOverride?: string,
): Promise<void> {
  const chatId = chatIdOverride ?? activeCharacterState.activeChatId;
  if (!chatId) return;
  if (
    activeCharacterState.activeChatId === chatId &&
    activeCharacterState.activeChat
  ) {
    Object.assign(activeCharacterState.activeChat, patch);
  }
  if (patch.name !== undefined) {
    const summary = activeCharacterState.chats.find((c) => c.id === chatId);
    if (summary) summary.name = patch.name;
  }
  const sql = await getSqlStorage();
  await trackSelfWrite("chat", sql.chat.update(chatId, patch));
}

/**
 * Persists one message in the active chat via {@link ISqlStorage.message.save}
 * while suppressing redundant self-write chat reloads.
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
  await trackSelfWrite("message", sql.message.save(chatId, { ...message, position }));
}

/**
 * Deletes one message in the active chat via {@link ISqlStorage.message.delete}.
 *
 * @param messageId - Message `chatId` identifier to remove.
 */
export async function deleteActiveMessage(messageId: string): Promise<void> {
  const chatId = activeCharacterState.activeChatId;
  if (!chatId || !hasSqlStorage()) return;
  const sql = await getSqlStorage();
  await trackSelfWrite("message", sql.message.delete(chatId, messageId));
}

/**
 * Quiet period used to merge external storage-change notifications into one reload.
 */
const STORAGE_EVENT_REFRESH_DELAY_MS = 100;

const dirtyRefreshes = { character: false, chat: false, message: false };
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let refreshLoop: Promise<void> | null = null;

/**
 * Coalesces external invalidation events (realtime sync, plugins, restore)
 * while ignoring local self-writes already applied optimistically.
 */
function invalidateActiveCharacter(
  domain: keyof typeof dirtyRefreshes,
): void {
  if (suppressedSelfWrites[domain] > 0) return;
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
