import { get, writable } from "svelte/store";
import { v4 as uuidv4 } from "uuid";
import type {
  ChatState as Chat,
  Message,
  groupChat,
} from "@risuai/protocol/domain/database.ts";
import type { Chat as LegacyChat } from "@risuai/protocol/domain/legacy/chat.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { appSettings } from "./settingsStorage.svelte";

type AnyChat = Chat | LegacyChat;
import type {
  CharacterFields,
  CharacterUpdate,
} from "@risuai/protocol/domain/character.ts";
import type { ChatFields, ChatUpdate } from "@risuai/protocol/domain/chat.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { getSqlStorage, hasSqlStorage } from "./sqlStorageFactory";
import { getInitialChatLoadPages } from "../../chatLoadPages";
import { isCapacitor } from "../../platform";
import { safeStructuredClone } from "../../polyfill";

/** Currently selected character index (-1 when none is selected). */
export const selectedCharID = writable(-1);

let selectedCharacterIndex = $state(-1);
selectedCharID.subscribe((value) => {
  selectedCharacterIndex = typeof value === "number" ? value : -1;
});

/**
 * Reactive list of character summaries (with lazy-loaded details only for
 * active characters). All persistence goes directly through {@link ISqlStorage}.
 */
export const charactersState = $state<{ list: (character | groupChat)[] }>({
  list: [],
});

const DETAIL_LOAD_KEYS: [keyof CharacterFields, ...(keyof CharacterFields)[]] = [
  "type",
  "name",
  "image",
  "firstMessage",
  "desc",
  "notes",
  "viewScreen",
  "bias",
  "emotionImages",
  "globalLore",
  "chaId",
  "sdData",
  "newGenData",
  "customscript",
  "triggerscript",
  "utilityBot",
  "exampleMessage",
  "removedQuotes",
  "creatorNotes",
  "systemPrompt",
  "postHistoryInstructions",
  "alternateGreetings",
  "tags",
  "creator",
  "characterVersion",
  "personality",
  "scenario",
  "firstMsgIndex",
  "loreSettings",
  "loreExt",
  "additionalData",
  "ttsMode",
  "ttsSpeech",
  "voicevoxConfig",
  "naittsConfig",
  "gptSoVitsConfig",
  "fishSpeechConfig",
  "supaMemory",
  "additionalAssets",
  "ttsReadOnlyQuoted",
  "replaceGlobalNote",
  "backgroundHTML",
  "reloadKeys",
  "backgroundCSS",
  "license",
  "private",
  "additionalText",
  "virtualscript",
  "largePortrait",
  "lorePlus",
  "inlayViewScreen",
  "hfTTS",
  "vits",
  "realmId",
  "imported",
  "trashTime",
  "nickname",
  "source",
  "group_only_greetings",
  "creation_date",
  "modification_date",
  "ccAssets",
  "defaultVariables",
  "lowLevelAccess",
  "hideChatIcon",
  "lastInteraction",
  "translatorNote",
  "doNotChangeSeperateModels",
  "escapeOutput",
  "prebuiltAssetCommand",
  "prebuiltAssetStyle",
  "prebuiltAssetExclude",
  "modules",
  "coldstorage",
  "depth_prompt",
  "illustration",
];

/** Canonical persisted chat field set, shared by hydration and export reads. */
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

const pendingCharTimers = new Map<string, ReturnType<typeof setTimeout>>();
const pendingChatTimers = new Map<string, ReturnType<typeof setTimeout>>();
const pendingWrites = new Set<Promise<unknown>>();
const detailLoadInFlight = new Map<string, Promise<void>>();
const messageLoadInFlight = new Map<string, Promise<void>>();
let inactiveDetailReleaseGen = 0;

function trackWrite<T>(p: Promise<T>): Promise<T> {
  pendingWrites.add(p);
  void p.finally(() => pendingWrites.delete(p));
  return p;
}

/**
 * Returns whether any direct SQL character/chat write is currently in flight
 * or debounced.
 */
export function hasPendingCharacterWrites(): boolean {
  return (
    pendingCharTimers.size > 0 ||
    pendingChatTimers.size > 0 ||
    pendingWrites.size > 0
  );
}

/**
 * Waits for all in-flight debounced character/chat writes to finish.
 */
export async function flushPendingCharacterWrites(): Promise<void> {
  const charIds = [...pendingCharTimers.keys()];
  for (const id of charIds) {
    clearTimeout(pendingCharTimers.get(id)!);
    pendingCharTimers.delete(id);
    void persistCharacterNow(id);
  }
  const chatIds = [...pendingChatTimers.keys()];
  for (const id of chatIds) {
    clearTimeout(pendingChatTimers.get(id)!);
    pendingChatTimers.delete(id);
    void persistChatNow(id);
  }
  if (pendingWrites.size > 0) {
    await Promise.allSettled([...pendingWrites]);
  }
}

/**
 * Installs initial lightweight character summaries at startup.
 */
export function installCharacterSummaries(
  summaries: (character | groupChat)[],
): void {
  charactersState.list = summaries;
}

/**
 * Returns the currently selected character, if any.
 */
export function getCurrentCharacter(): (character | groupChat) | undefined {
  const idx = selectedCharacterIndex;
  return idx >= 0 ? charactersState.list[idx] : undefined;
}

/**
 * Returns the currently active chat of the selected character, if any.
 */
export function getCurrentChat(): Chat | undefined {
  const char = getCurrentCharacter();
  if (!char) return undefined;
  return char.chats?.[char.chatPage ?? 0] as Chat | undefined;
}

/**
 * Returns the currently selected character index (`-1` when none is selected).
 */
export function getSelectedCharacterId(): number {
  return selectedCharacterIndex;
}

/**
 * Selects a character by its array index or stable `chaId`.
 *
 * @param target - Character index, `chaId`, or `null` to deselect.
 */
export function selectCharacterById(target: number | string | null): void {
  let nextIdx = -1;
  if (typeof target === "number") {
    nextIdx = target;
  } else if (typeof target === "string" && target.length > 0) {
    nextIdx = charactersState.list.findIndex((c) => c?.chaId === target);
  }
  selectedCharacterIndex = nextIdx;
  if (get(selectedCharID) !== nextIdx) {
    selectedCharID.set(nextIdx);
  }
}

/**
 * Looks up a character by `chaId`.
 */
export function getCharacterById(
  chaId: string,
): (character | groupChat) | undefined {
  return charactersState.list.find((c) => c?.chaId === chaId);
}

/**
 * Looks up a character by array index.
 */
export function getCharacterByIndex(
  index: number,
): (character | groupChat) | undefined {
  return charactersState.list[index];
}

/**
 * Replaces a character at a given index and persists it directly to SQL storage.
 */
export function setCharacterByIndex(
  index: number,
  char: character | groupChat,
): void {
  charactersState.list[index] = char;
  if (char?.chaId) scheduleCharacterSave(char.chaId);
}

/**
 * Replaces the currently selected character and persists it to SQL storage.
 */
export function setCurrentCharacter(char: character | groupChat): void {
  const idx = get(selectedCharID);
  if (idx < 0) return;
  charactersState.list[idx] = char;
  if (char?.chaId) scheduleCharacterSave(char.chaId);
}

/**
 * Replaces the currently active chat and persists it to SQL storage.
 */
export function setCurrentChat(chat: Chat): void {
  const char = getCurrentCharacter();
  if (!char) return;
  char.chats ??= [];
  char.chats[char.chatPage ?? 0] = chat;
  if (chat?.id) scheduleChatSave(chat.id);
}

function buildCharacterPatch(char: character | groupChat): CharacterUpdate {
  const snap = safeStructuredClone($state.snapshot(char)) as Record<
    string,
    unknown
  >;
  delete snap.chats;
  delete snap.chatPage;
  delete snap.detailsLoaded;
  delete snap.chaId;
  return snap as CharacterUpdate;
}

function buildChatPatch(chat: AnyChat): ChatUpdate {
  const snap = safeStructuredClone($state.snapshot(chat)) as Record<
    string,
    unknown
  >;
  delete snap.message;
  delete snap.messagesLoaded;
  delete snap.messagesFullyLoaded;
  delete snap.messageOffset;
  delete snap.messageTotal;
  return snap as ChatUpdate;
}

async function persistCharacterNow(chaId: string): Promise<void> {
  if (!hasSqlStorage()) return;
  const char = getCharacterById(chaId);
  if (!char) return;
  const sql = await getSqlStorage();
  await trackWrite(
    sql.character.update(chaId, buildCharacterPatch(char)).catch(async () => {
      // Character may not exist in SQL yet (newly created locally).
      const created = await sql.character.create(char.name || "New Character");
      if (created.id !== chaId) {
        const oldId = char.chaId;
        char.chaId = created.id;
        if (Array.isArray(appSettings.characterOrder)) {
          appSettings.characterOrder = appSettings.characterOrder.map((entry) => {
            if (entry === oldId) return created.id;
            if (entry && typeof entry === "object" && Array.isArray(entry.data)) {
              return {
                ...entry,
                data: entry.data.map((id) => (id === oldId ? created.id : id)),
              };
            }
            return entry;
          });
        }
      }
      await sql.character.update(char.chaId, buildCharacterPatch(char));
    }),
  );
}

async function persistChatNow(chatId: string): Promise<void> {
  if (!hasSqlStorage()) return;
  let ownerChar: (character | groupChat) | undefined;
  let chatIdx = -1;
  for (const c of charactersState.list) {
    const idx = c?.chats?.findIndex((ch) => ch?.id === chatId) ?? -1;
    if (idx >= 0) {
      ownerChar = c;
      chatIdx = idx;
      break;
    }
  }
  if (!ownerChar || chatIdx < 0) return;
  const chat = ownerChar.chats[chatIdx];
  const sql = await getSqlStorage();
  await trackWrite(
    sql.chat.update(chatId, buildChatPatch(chat)).catch(async () => {
      const created = await sql.chat.create(
        ownerChar!.chaId,
        chat.name || "New Chat",
        chatIdx,
      );
      chat.id = created.id;
      await sql.chat.update(chat.id, buildChatPatch(chat));
    }),
  );
}

/**
 * Schedules a debounced direct `storage.character.update` for a character.
 *
 * @param chaId - Character identifier.
 */
export function scheduleCharacterSave(chaId: string): void {
  if (!chaId) return;
  const existing = pendingCharTimers.get(chaId);
  if (existing) clearTimeout(existing);
  pendingCharTimers.set(
    chaId,
    setTimeout(() => {
      pendingCharTimers.delete(chaId);
      void persistCharacterNow(chaId);
    }, 150),
  );
}

/**
 * Schedules a debounced direct `storage.chat.update` for a chat.
 *
 * @param chatId - Chat identifier.
 */
export function scheduleChatSave(chatId: string): void {
  if (!chatId) return;
  const existing = pendingChatTimers.get(chatId);
  if (existing) clearTimeout(existing);
  pendingChatTimers.set(
    chatId,
    setTimeout(() => {
      pendingChatTimers.delete(chatId);
      void persistChatNow(chatId);
    }, 150),
  );
}

/**
 * Synchronizes a character's chat list (creates missing chats, deletes removed
 * chats, and updates chat positions) directly via {@link ISqlStorage.chat}.
 *
 * @param characterId - Owning character identifier.
 */
export async function syncChatManifestToStorage(
  characterId: string,
): Promise<void> {
  if (!hasSqlStorage()) return;
  const char = getCharacterById(characterId);
  if (!char) return;
  const sql = await getSqlStorage();
  await trackWrite(
    (async () => {
      const stored = await sql.chat.list(characterId, {
        offset: 0,
        limit: 1000,
      });
      const storedIds = new Set(stored.map((c) => c.id));
      const localChats = char.chats ?? [];
      const localIds = new Set<string>();

      for (let pos = 0; pos < localChats.length; pos++) {
        const chat = localChats[pos];
        if (!chat) continue;
        if (!chat.id || !storedIds.has(chat.id)) {
          const created = await sql.chat.create(
            characterId,
            chat.name || "New Chat",
            pos,
          );
          chat.id = created.id;
          await sql.chat.update(chat.id, buildChatPatch(chat));
        } else {
          await sql.chat.move(chat.id, pos);
        }
        localIds.add(chat.id);
      }

      for (const item of stored) {
        if (!localIds.has(item.id)) {
          await sql.chat.delete(item.id);
        }
      }
    })(),
  );
}

/**
 * Adds a new character to the UI list and persists it directly to SQL storage.
 *
 * @param char - New character or group chat.
 * @returns Index of the added character.
 */
export function addCharacter(char: character | groupChat): number {
  char.chaId ||= uuidv4();
  const index = charactersState.list.push(char) - 1;
  void persistCharacterNow(char.chaId).then(() =>
    syncChatManifestToStorage(char.chaId),
  );
  return index;
}

/**
 * Updates `lastInteraction` on a character and persists the change directly.
 *
 * @param chaId - Character identifier.
 * @param timestamp - Interaction timestamp in milliseconds.
 */
export function touchCharacterInteraction(
  chaIdOrIndex: string | number,
  timestamp = Date.now(),
): void {
  const char =
    typeof chaIdOrIndex === "number"
      ? charactersState.list[chaIdOrIndex]
      : getCharacterById(chaIdOrIndex);
  if (char?.chaId) {
    char.lastInteraction = timestamp;
    scheduleCharacterSave(char.chaId);
  }
}

/**
 * Persists character ordering metadata.
 */
export function scheduleCharacterOrderSave(): void {
  if (!hasSqlStorage()) return;
  void getSqlStorage().then(async (sql) => {
    const order = charactersState.list.map((c) => c.chaId).filter(Boolean);
    await sql.setting.set("characterOrder", order);
  });
}

/**
 * Lazy-loads full character fields and chat metadata directly from
 * {@link ISqlStorage.character} and {@link ISqlStorage.chat}.
 *
 * @param chaId - Character identifier.
 */
export async function ensureCharacterDetailsLoaded(
  chaId: string,
): Promise<void> {
  if (!chaId || !hasSqlStorage()) return;
  const char = getCharacterById(chaId);
  if (char && (char as { detailsLoaded?: boolean }).detailsLoaded === true) {
    return;
  }

  const inflight = detailLoadInFlight.get(chaId);
  if (inflight) return inflight;

  const task = (async () => {
    try {
      const sql = await getSqlStorage();
      const fields = await sql.character.read(chaId, ...DETAIL_LOAD_KEYS);
      const chatRefs = await sql.chat.list(chaId, { offset: 0, limit: 1000 });
      const chats: Chat[] = [];
      for (const ref of chatRefs) {
        try {
          const chatFields = await sql.chat.read(ref.id, ...CHAT_READ_KEYS);
          chats.push({
            ...(chatFields as unknown as Chat),
            message: [],
            messagesLoaded: false,
            messagesFullyLoaded: false,
          });
        } catch {
          // Skip chats deleted concurrently.
        }
      }

      const target = getCharacterById(chaId);
      if (target) {
        Object.assign(target, fields, {
          chats: chats.length > 0 ? chats : target.chats ?? [],
          detailsLoaded: true,
        });
      }
    } catch (error) {
      console.error(
        `[characterStorage] Failed to load details for ${chaId}:`,
        error,
      );
    } finally {
      detailLoadInFlight.delete(chaId);
    }
  })();

  detailLoadInFlight.set(chaId, task);
  return task;
}

/**
 * Loads messages for a chat directly from {@link ISqlStorage.message.page} or
 * {@link ISqlStorage.message.list}.
 *
 * @param chatId - Chat identifier.
 * @param options - Loading mode (`full` vs bounded initial page).
 */
export async function ensureChatMessagesLoaded(
  chatId: string,
  options?: { full?: boolean; mode?: "full" | "generation" },
): Promise<void> {
  if (!chatId || !hasSqlStorage()) return;
  let chat: Chat | undefined;
  for (const c of charactersState.list) {
    const found = c?.chats?.find((ch) => ch?.id === chatId);
    if (found) {
      chat = found as Chat;
      break;
    }
  }
  if (!chat) return;
  if (options?.full && chat.messagesFullyLoaded === true) return;
  if (!options?.full && chat.messagesLoaded === true) return;

  const inflight = messageLoadInFlight.get(chatId);
  if (inflight) return inflight;

  const task = (async () => {
    try {
      const sql = await getSqlStorage();
      if (options?.full) {
        const messages = await sql.message.list(chatId, {
          mode: options.mode ?? "full",
        });
        chat!.message = messages;
        chat!.messagesLoaded = true;
        chat!.messagesFullyLoaded = true;
        chat!.messageOffset = 0;
        chat!.messageTotal = messages.length;
      } else {
        const limit = Math.max(30, getInitialChatLoadPages(appSettings) * 30);
        const page = await sql.message.page(chatId, undefined, limit);
        chat!.message = page.messages;
        chat!.messagesLoaded = true;
        chat!.messagesFullyLoaded = !page.hasMore;
        chat!.messageOffset = page.offset;
        chat!.messageTotal = page.total;
      }
    } catch (error) {
      console.error(
        `[characterStorage] Failed to load messages for ${chatId}:`,
        error,
      );
    } finally {
      messageLoadInFlight.delete(chatId);
    }
  })();

  messageLoadInFlight.set(chatId, task);
  return task;
}

/**
 * Loads an older page of messages directly from {@link ISqlStorage.message.page}.
 *
 * @param chatId - Chat identifier.
 * @param limit - Page size.
 * @returns Number of prepended messages.
 */
export async function loadOlderChatMessages(
  chatId: string,
  limit = 60,
): Promise<number> {
  if (!chatId || !hasSqlStorage()) return 0;
  let chat: Chat | undefined;
  for (const c of charactersState.list) {
    const found = c?.chats?.find((ch) => ch?.id === chatId);
    if (found) {
      chat = found as Chat;
      break;
    }
  }
  if (!chat || chat.messagesFullyLoaded === true) return 0;
  const before = chat.messageOffset ?? 0;
  if (before <= 0) {
    chat.messagesFullyLoaded = true;
    return 0;
  }
  const sql = await getSqlStorage();
  const page = await sql.message.page(chatId, before, limit);
  chat.message = [...page.messages, ...(chat.message ?? [])];
  chat.messageOffset = page.offset;
  chat.messageTotal = page.total;
  chat.messagesFullyLoaded = !page.hasMore;
  return page.messages.length;
}

/**
 * Refreshes a single chat's metadata and resident messages directly from SQL storage.
 *
 * @param chatId - Chat identifier.
 */
export async function refreshChatFromStorage(chatId: string): Promise<boolean> {
  if (!chatId || !hasSqlStorage()) return false;
  let chat: Chat | undefined;
  for (const c of charactersState.list) {
    const found = c?.chats?.find((ch) => ch?.id === chatId);
    if (found) {
      chat = found as Chat;
      break;
    }
  }
  if (!chat) return false;
  const sql = await getSqlStorage();
  const fields = await sql.chat.read(chatId, ...CHAT_READ_KEYS);
  Object.assign(chat, fields);
  const limit = Math.max(30, getInitialChatLoadPages(appSettings) * 30);
  const page = await sql.message.page(chatId, undefined, limit);
  chat.message = page.messages;
  chat.messagesLoaded = true;
  chat.messagesFullyLoaded = !page.hasMore;
  chat.messageOffset = page.offset;
  chat.messageTotal = page.total;
  return true;
}

/**
 * Refreshes character summaries and any already-loaded characters after remote sync.
 *
 * @param changedIds - Character IDs reported as changed by realtime sync.
 */
export async function refreshRemoteCharactersFromStorage(
  changedIds: readonly string[],
): Promise<void> {
  if (!hasSqlStorage()) return;
  const sql = await getSqlStorage();
  const existingById = new Map(
    charactersState.list.map((c) => [c.chaId, c]),
  );
  const nextList: (character | groupChat)[] = [];
  let offset = 0;
  const PAGE_SIZE = 200;
  while (true) {
    const page = await sql.character.list({ offset, limit: PAGE_SIZE });
    for (const item of page) {
      const existing = existingById.get(item.chaId);
      if (existing) {
        existing.name = item.name;
        existing.image = item.image ?? "";
        nextList.push(existing);
      } else {
        nextList.push({
          chaId: item.chaId,
          type: item.type,
          name: item.name,
          image: item.image ?? "",
          detailsLoaded: false,
          chats: [],
          chatPage: 0,
        } as unknown as character | groupChat);
      }
    }
    if (page.length < PAGE_SIZE) break;
    offset += page.length;
  }
  charactersState.list = nextList;

  const changedSet = new Set(changedIds);
  for (const char of nextList) {
    if (
      (char as { detailsLoaded?: boolean }).detailsLoaded === true &&
      (changedSet.size === 0 || changedSet.has(char.chaId))
    ) {
      (char as { detailsLoaded?: boolean }).detailsLoaded = false;
      await ensureCharacterDetailsLoaded(char.chaId);
    }
  }
}

/**
 * Cancels scheduled inactive character detail release.
 */
export function cancelInactiveCharacterDetailRelease(): void {
  inactiveDetailReleaseGen += 1;
}

/**
 * Releases heavy details from inactive characters to keep memory bounded on
 * low-RAM devices (4GB Android target).
 *
 * @param getProtectedCharacterIds - Character IDs that must remain hydrated.
 */
export function releaseInactiveCharacterDetails(
  getProtectedIds: () => Iterable<string>,
): void {
  const gen = ++inactiveDetailReleaseGen;
  const run = () => {
    if (gen !== inactiveDetailReleaseGen) return;
    const protectedIds = new Set(getProtectedIds());
    const activeCharId = getCurrentCharacter()?.chaId;
    if (activeCharId) protectedIds.add(activeCharId);
    for (const char of charactersState.list) {
      if (!char?.chaId || protectedIds.has(char.chaId)) continue;
      if (char.chats?.some((chat) => chat?.id && protectedIds.has(chat.id))) {
        continue;
      }
      if ((char as { detailsLoaded?: boolean }).detailsLoaded !== true) continue;
      char.chats = [];
      (char as { detailsLoaded?: boolean }).detailsLoaded = false;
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

// ── Plugin V3 Snapshot Helpers (direct ISqlStorage) ─────────────────────────

type SnapshotTarget = number | string;

function resolveChaId(target: SnapshotTarget): string | null {
  if (typeof target === "string") return target;
  return charactersState.list[target]?.chaId ?? null;
}

/**
 * Loads a detached character snapshot (with chats and messages) for Plugin V3.
 */
export async function loadCharacterSnapshot(
  target: SnapshotTarget,
): Promise<(character | groupChat) | null> {
  const chaId = resolveChaId(target);
  if (!chaId) return null;
  await ensureCharacterDetailsLoaded(chaId);
  const char = getCharacterById(chaId);
  if (!char) return null;
  for (const chat of char.chats ?? []) {
    if (chat?.id) await ensureChatMessagesLoaded(chat.id, { full: true });
  }
  return safeStructuredClone($state.snapshot(char));
}

/**
 * Saves a detached character snapshot directly through {@link ISqlStorage}.
 */
export async function saveCharacterSnapshot(
  chaId: string,
  snapshot: character | groupChat,
): Promise<void> {
  const idx = charactersState.list.findIndex((c) => c?.chaId === chaId);
  if (idx >= 0) {
    charactersState.list[idx] = safeStructuredClone(snapshot);
  } else {
    charactersState.list.push(safeStructuredClone(snapshot));
  }
  await persistCharacterNow(chaId);
  await syncChatManifestToStorage(chaId);
  const sql = await getSqlStorage();
  for (const chat of snapshot.chats ?? []) {
    if (!chat?.id) continue;
    await sql.chat.update(chat.id, buildChatPatch(chat));
    const msgs = chat.message ?? [];
    for (let pos = 0; pos < msgs.length; pos++) {
      const m = msgs[pos];
      m.chatId ||= uuidv4();
      await sql.message.save(chat.id, { ...m, position: pos });
    }
  }
}

/**
 * Loads a detached chat snapshot for Plugin V3.
 */
export async function loadChatSnapshot(
  characterTarget: SnapshotTarget,
  chatTarget: SnapshotTarget,
): Promise<Chat | null> {
  const chaId = resolveChaId(characterTarget);
  if (!chaId) return null;
  await ensureCharacterDetailsLoaded(chaId);
  const char = getCharacterById(chaId);
  if (!char) return null;
  const chat =
    typeof chatTarget === "string"
      ? char.chats?.find((c) => c?.id === chatTarget)
      : char.chats?.[chatTarget];
  if (!chat) return null;
  if (chat.id) await ensureChatMessagesLoaded(chat.id, { full: true });
  return safeStructuredClone($state.snapshot(chat)) as Chat;
}

/**
 * Saves a detached chat snapshot directly through {@link ISqlStorage}.
 */
export async function saveChatSnapshot(
  chaId: string,
  chatId: string,
  snapshot: Chat,
): Promise<void> {
  const char = getCharacterById(chaId);
  if (char?.chats) {
    const idx = char.chats.findIndex((c) => c?.id === chatId);
    if (idx >= 0) char.chats[idx] = safeStructuredClone(snapshot);
  }
  const sql = await getSqlStorage();
  await sql.chat.update(chatId, buildChatPatch(snapshot));
  const msgs = snapshot.message ?? [];
  for (let pos = 0; pos < msgs.length; pos++) {
    const m = msgs[pos];
    m.chatId ||= uuidv4();
    await sql.message.save(chatId, { ...m, position: pos });
  }
}

/**
 * Saves an array of character snapshots for Plugin V3.
 */
export async function saveAllCharacterSnapshots(
  snapshots: (character | groupChat)[],
): Promise<void> {
  for (const snap of snapshots) {
    snap.chaId ||= uuidv4();
    await saveCharacterSnapshot(snap.chaId, snap);
  }
}
