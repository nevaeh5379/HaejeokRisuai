import type { character, groupChat, Chat } from "../../storage/database/schema";
import type { ISqlStorage } from "../../storage/sql/ISqlStorage";
import { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import { v4 as uuidv4 } from "uuid";
import {
  createEmptySqlCommit,
  hasSqlCommitChanges,
  type SqlCommit,
  sqlCharacterData,
  sqlChatData,
} from "../../storage/sql/sqlCommit";
import { settingsStore } from "./settingsStore.svelte";
import { globalAuthorNoteStore } from "./globalAuthorNoteStore";
import { getInitialChatLoadPages } from "../../chatLoadPages";
import { trackDeep, snapshotFingerprint } from "./reactiveUtils";
import { commitSqlChanges } from "../../storage/sql/sqlCommitCoordinator";
import { isCapacitor } from "../../platform";
import type { FlushableStore, InitializableStore } from "./storeContracts";

import { safeStructuredClone } from "../../polyfill";
import { selectedCharID } from "./characterSelection";
import { messageStore } from "./messageStore.svelte";
import { StoreCommitQueue } from "./storeCommitQueue";
import {
  appendChatSnapshotChanges,
  diffSnapshotIds,
  keepResidentWindow,
  snapshotEqual,
} from "./characterSnapshot";

const SNAPSHOT_READ_CACHE_TTL_MS = 5_000;

type SnapshotCharacter = character | groupChat;
type SnapshotTarget = number | string;

// Keep persisted history ordering, overlay newer in-memory fields, and retain
// stable-ID messages that have not reached storage yet.

const CHARACTER_RUNTIME_KEYS = new Set([
  "chats",
  "chaId",
  "detailsLoaded",
  // Persisted through the scalar-only character touch path. Tracking it here
  // would turn every selection/generation timestamp into a full character write.
  "lastInteraction",
]);
const CHAT_RUNTIME_KEYS = new Set([
  "message",
  "id",
  "messagesLoaded",
  "messageOffset",
  "messageTotal",
  "messagesFullyLoaded",
  "preventMessageCompaction",
  "detailsLoaded",
]);

function persistedFieldsFingerprint(
  value: Record<string, unknown>,
  excluded: Set<string>,
): string {
  const persisted: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    if (excluded.has(key)) continue;
    persisted[key] = value[key];
  }
  trackDeep(persisted);
  return snapshotFingerprint(persisted);
}

function mergeVariableRecord<T extends Record<string, unknown>>(
  loaded: T | undefined,
  current: T | undefined,
): T | undefined {
  if (loaded === undefined && current === undefined) return undefined;
  return { ...(loaded ?? {}), ...(current ?? {}) } as T;
}

type ChatVariableState = Pick<
  Chat,
  "scriptstate" | "GLGlobalVariables" | "useLocallySetGlobalVariables"
>;

function mergeLoadedChatVariables(
  target: Chat,
  loaded: ChatVariableState,
  current: ChatVariableState,
): void {
  const scriptstate = mergeVariableRecord(
    loaded.scriptstate,
    current.scriptstate,
  );
  const globalVariables = mergeVariableRecord(
    loaded.GLGlobalVariables,
    current.GLGlobalVariables,
  );

  if (scriptstate === undefined) delete target.scriptstate;
  else target.scriptstate = scriptstate;
  if (globalVariables === undefined) delete target.GLGlobalVariables;
  else target.GLGlobalVariables = globalVariables;
  const localGlobalVariableMode =
    current.useLocallySetGlobalVariables !== undefined
      ? current.useLocallySetGlobalVariables
      : loaded.useLocallySetGlobalVariables;
  if (localGlobalVariableMode === undefined) {
    delete target.useLocallySetGlobalVariables;
  } else {
    target.useLocallySetGlobalVariables = localGlobalVariableMode;
  }
}

function mergeLoadedChats(
  loaded: Chat[],
  current: Chat[],
  keepCurrentOrder = false,
): Chat[] {
  if (current.length === 0) return loaded;

  // Storage returns chats ORDER BY position, which is the saved list order.
  // A pending manifest means the in-memory order is newer than storage.
  // In-memory state (transient flags, variable writes) is overlaid either way.
  const loadedById = new Map(
    loaded.filter((chat) => chat.id).map((chat) => [chat.id!, chat]),
  );
  const currentById = new Map(
    current.filter((chat) => chat.id).map((chat) => [chat.id!, chat]),
  );
  const overlay = (loadedChat: Chat, inMemory: Chat) => {
    const loadedVariableState: ChatVariableState = {
      scriptstate: loadedChat.scriptstate,
      GLGlobalVariables: loadedChat.GLGlobalVariables,
      useLocallySetGlobalVariables: loadedChat.useLocallySetGlobalVariables,
    };
    Object.assign(loadedChat, inMemory);
    mergeLoadedChatVariables(loadedChat, loadedVariableState, inMemory);
    return loadedChat;
  };

  const [primary, secondary, primaryIds] = keepCurrentOrder
    ? [current, loaded, currentById]
    : [loaded, current, loadedById];
  const merged = primary.map((chat) => {
    if (!chat.id) return chat;
    const loadedChat = loadedById.get(chat.id);
    const inMemory = currentById.get(chat.id);
    return loadedChat && inMemory ? overlay(loadedChat, inMemory) : chat;
  });
  for (const chat of secondary) {
    if (!chat.id || !primaryIds.has(chat.id)) merged.push(chat);
  }
  return merged;
}

function mergeLoadedMessages(
  loaded: Chat["message"],
  current: Chat["message"],
): Chat["message"] {
  if (current.length === 0) return loaded;

  const currentById = new Map(
    current
      .filter((message) => message.chatId)
      .map((message) => [message.chatId!, message]),
  );
  const loadedIds = new Set<string>();
  const merged = loaded.map((message) => {
    if (!message.chatId) return message;
    loadedIds.add(message.chatId);
    const existing = currentById.get(message.chatId);
    return existing ? { ...message, ...existing } : message;
  });

  for (const message of current) {
    if (message.chatId && !loadedIds.has(message.chatId)) merged.push(message);
  }
  return merged;
}

function toChatSummary(chat: Chat): Chat {
  return {
    id: chat.id,
    name: chat.name ?? "",
    note: chat.note ?? "",
    folderId: chat.folderId ?? undefined,
    lastDate: chat.lastDate ?? undefined,
    onboardingDone: chat.onboardingDone,
    message: [],
    messagesLoaded: false,
    messagesFullyLoaded: false,
    detailsLoaded: false,
  } as Chat;
}

function toCharacterSummary(
  char: character | groupChat,
): character | groupChat {
  const chats = (char.chats ?? []).map(toChatSummary);
  const chatPage = Math.min(
    Math.max(char.chatPage ?? 0, 0),
    Math.max(chats.length - 1, 0),
  );
  const runtimeDates = char as unknown as {
    creationDate?: number;
    modificationDate?: number;
    creation_date?: number;
    modification_date?: number;
  };
  const creationDate = runtimeDates.creationDate ?? runtimeDates.creation_date;
  const modificationDate =
    runtimeDates.modificationDate ?? runtimeDates.modification_date;
  return {
    chaId: char.chaId,
    type: char.type ?? "character",
    name: char.name ?? "",
    image: char.image ?? "",
    trashTime: char.trashTime,
    creationDate,
    modificationDate,
    creation_date: creationDate,
    modification_date: modificationDate,
    lastInteraction: char.lastInteraction,
    coldstorage: char.coldstorage,
    coldStoragedChats: char.coldStoragedChats
      ? [...char.coldStoragedChats]
      : undefined,
    detailsLoaded: false,
    chats,
    chatPage,
  } as unknown as character | groupChat;
}

class CharacterStore
  implements
    InitializableStore<
      [characters: (character | groupChat)[], storage: ISqlStorage]
    >,
    FlushableStore
{
  private storage: ISqlStorage | null = null;
  private snapshotWrites = new StoreCommitQueue();
  private metadataWrites = new StoreCommitQueue();
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private touchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private touchIdleHandle: number | null = null;

  // Dirty sets — only IDs, no snapshots.  Serialised at flush time.
  private dirtyCharacters = new Set<string>();
  private dirtyCharacterDeletes = new Set<string>();
  private dirtyCharacterTouches = new Map<string, number>();
  private dirtyChats = new Set<string>();
  private dirtyChatDeletes = new Set<string>();
  private dirtyChatManifests = new Set<string>(); // character IDs whose chat list changed
  private dirtyCharacterIds = false; // character order changed

  // Effect lifecycles
  private arrayDispose: (() => void) | null = null;
  private activeDispose: (() => void) | null = null;
  private charIdsSnapshot = "";

  private characterDetailPromises = new Map<string, Promise<void>>();
  private chatDetailPromises = new Map<string, Promise<void>>();
  private olderChatPromises = new Map<string, Promise<number>>();
  private snapshotReadCache: {
    storage: ISqlStorage;
    id: string;
    activeChatOnly: boolean;
    revision: number;
    snapshot: SnapshotCharacter;
    timer: ReturnType<typeof setTimeout> | null;
  } | null = null;
  private snapshotReadInFlight = new Map<
    string,
    {
      storage: ISqlStorage;
      revision: number;
      promise: Promise<SnapshotCharacter>;
    }
  >();
  private snapshotChatReadCache: {
    storage: ISqlStorage;
    characterId: string;
    chatKey: string;
    revision: number;
    chat: Chat | null;
    timer: ReturnType<typeof setTimeout> | null;
  } | null = null;
  private snapshotChatReadInFlight = new Map<
    string,
    {
      storage: ISqlStorage;
      revision: number;
      promise: Promise<Chat | null>;
    }
  >();
  // Full history can be loaded without expensive historical generation/prompt metadata.
  private generationOnlyMetadataChats = new Set<string>();
  private hydratedCharacterLru: string[] = [];
  private inactiveDetailReleaseGeneration = 0;

  characters = $state<(character | groupChat)[]>([]);
  selectedId = $state<number>(-1);

  get currentCharacter(): (character | groupChat) | undefined {
    return this.characters[this.selectedId];
  }

  get currentChat(): Chat | undefined {
    const char = this.currentCharacter;
    if (!char || !char.chats) return undefined;
    return char.chats[char.chatPage ?? 0];
  }

  private touchHydratedCharacter(chaId: string): void {
    const index = this.hydratedCharacterLru.indexOf(chaId);
    if (index >= 0) this.hydratedCharacterLru.splice(index, 1);
    this.hydratedCharacterLru.push(chaId);
  }

  init(characters: (character | groupChat)[], storage: ISqlStorage): void {
    this.storage = storage;
    this.clearSnapshotReadCache();
    this.cancelScheduledTouchCommit();
    this.disposeCharacterObservers();
    this.dirtyCharacters.clear();
    this.dirtyCharacterDeletes.clear();
    this.dirtyCharacterTouches.clear();
    this.dirtyChats.clear();
    this.dirtyChatDeletes.clear();
    this.dirtyChatManifests.clear();
    this.generationOnlyMetadataChats.clear();
    this.hydratedCharacterLru = [];
    this.inactiveDetailReleaseGeneration += 1;
    this.dirtyCharacterIds = false;

    for (const char of characters) {
      char.chaId ||= uuidv4();
      if (char.detailsLoaded !== false) this.touchHydratedCharacter(char.chaId);
      for (const chat of char.chats ?? []) {
        chat.id ||= uuidv4();
      }
    }
    this.charIdsSnapshot = characters.map((c) => c.chaId).join(",");
    this.characters = characters;
    this.selectedId = -1;
    this.observeArray();
    this.observeActive();
  }

  // ── Character array tracking (order & additions) ─────────────────

  private observeArray(): void {
    this.arrayDispose?.();
    this.arrayDispose = null;

    const knownCharIds = new Set<string>(
      this.characters.map((c) => c.chaId).filter(Boolean),
    );
    let previousCharIds = new Set(knownCharIds);

    this.arrayDispose = $effect.root(() => {
      $effect(() => {
        const chars = this.characters;
        let orderChanged = false;
        for (const c of chars) {
          if (!c.chaId) c.chaId = uuidv4();
          if (!knownCharIds.has(c.chaId)) {
            knownCharIds.add(c.chaId);
            this.dirtyCharacters.add(c.chaId);
            orderChanged = true;
          }
        }
        const currentCharIds = new Set(chars.map((c) => c.chaId));
        for (const id of previousCharIds) {
          if (!currentCharIds.has(id)) this.dirtyCharacterDeletes.add(id);
        }
        for (const id of currentCharIds) this.dirtyCharacterDeletes.delete(id);
        previousCharIds = currentCharIds;
        const currentIds = chars.map((c) => c.chaId).join(",");
        if (currentIds !== this.charIdsSnapshot || orderChanged) {
          this.charIdsSnapshot = currentIds;
          this.dirtyCharacterIds = true;
          this.scheduleCommit();
        }
      });
    });
  }

  // ── Active character + active chat tracking ──────────────────────

  private observeActive(): void {
    this.activeDispose?.();
    this.activeDispose = null;

    const char = this.characters[this.selectedId];
    if (!char) return;

    // Preserve the legacy invariant: every chat must have a stable id
    // (the old observe loop assigned these during traversal).
    for (const c of char.chats ?? []) {
      if (c && !c.id) c.id = uuidv4();
    }

    // Track only data that is actually persisted. Message bodies live in the
    // message store and must not cause character/chat metadata commits while
    // streaming. Fingerprints also suppress broad Svelte proxy invalidations
    // when the persisted metadata itself did not change.
    let lastCharFingerprint = persistedFieldsFingerprint(
      char as unknown as Record<string, unknown>,
      CHARACTER_RUNTIME_KEYS,
    );
    const activeChatAtObserve = char.chats?.[char.chatPage ?? 0];
    let lastChatId = activeChatAtObserve?.id;
    let lastChatFingerprint = activeChatAtObserve
      ? persistedFieldsFingerprint(
          activeChatAtObserve as unknown as Record<string, unknown>,
          CHAT_RUNTIME_KEYS,
        )
      : "";
    let lastManifestKey = (char.chats ?? [])
      .map((c) => c?.id)
      .filter(Boolean)
      .join(",");
    const knownChatIds = new Set<string>(
      (char.chats ?? []).map((c) => c?.id).filter(Boolean) as string[],
    );
    let previousChatIds = new Set(knownChatIds);

    this.activeDispose = $effect.root(() => {
      $effect(() => {
        const fingerprint = persistedFieldsFingerprint(
          char as unknown as Record<string, unknown>,
          CHARACTER_RUNTIME_KEYS,
        );
        if (fingerprint === lastCharFingerprint) return;
        lastCharFingerprint = fingerprint;
        this.dirtyCharacterTouches.delete(char.chaId);
        this.dirtyCharacters.add(char.chaId);
        this.scheduleCommit();
      });

      // Chat switches should not persist a chat row by themselves. The new
      // active chat becomes the comparison baseline; only later metadata
      // changes to that same chat are committed.
      $effect(() => {
        const page = char.chatPage ?? 0;
        const chat = char.chats?.[page];
        if (!chat) {
          lastChatId = undefined;
          lastChatFingerprint = "";
          return;
        }
        const fingerprint = persistedFieldsFingerprint(
          chat as unknown as Record<string, unknown>,
          CHAT_RUNTIME_KEYS,
        );
        if (chat.id !== lastChatId) {
          lastChatId = chat.id;
          lastChatFingerprint = fingerprint;
          return;
        }
        // A lazy summary is not authoritative for omitted metadata. In
        // particular, reading a variable must never turn an absent scriptstate
        // into a deletion that races the pending storage hydration.
        if (chat.detailsLoaded === false) {
          lastChatFingerprint = fingerprint;
          return;
        }
        if (fingerprint === lastChatFingerprint) return;
        lastChatFingerprint = fingerprint;
        if (chat.id) {
          this.dirtyChats.add(chat.id);
          this.scheduleCommit();
        }
      });

      // Track chat list structure only. Broad proxy invalidations from message
      // mutations may rerun this effect, but an unchanged manifest is a no-op.
      $effect(() => {
        const chats = char.chats ?? [];
        let added = false;
        for (const c of chats) {
          if (!c) continue;
          if (!c.id) c.id = uuidv4();
          if (!knownChatIds.has(c.id)) {
            knownChatIds.add(c.id);
            this.dirtyChats.add(c.id);
            added = true;
          }
        }
        const manifestKey = chats
          .map((c) => c?.id)
          .filter(Boolean)
          .join(",");
        const currentChatIds = new Set(
          chats.map((c) => c?.id).filter(Boolean) as string[],
        );
        for (const id of previousChatIds) {
          if (!currentChatIds.has(id)) this.dirtyChatDeletes.add(id);
        }
        for (const id of currentChatIds) this.dirtyChatDeletes.delete(id);
        previousChatIds = currentChatIds;
        if (manifestKey === lastManifestKey && !added) return;
        lastManifestKey = manifestKey;
        this.dirtyChatManifests.add(char.chaId);
        this.scheduleCommit();
      });
    });
  }

  // ── Explicit dirty marking for non-active characters/chats ───────

  markCharacterDirty(chaId: string): void {
    this.dirtyCharacterTouches.delete(chaId);
    this.dirtyCharacters.add(chaId);
    this.scheduleCommit();
  }

  touchCharacterInteraction(index: number, timestamp = Date.now()): void {
    const char = this.characters[index];
    if (!char?.chaId) return;
    char.lastInteraction = timestamp;
    if (!this.dirtyCharacters.has(char.chaId)) {
      this.dirtyCharacterTouches.set(char.chaId, timestamp);
    }
    this.scheduleTouchCommit();
  }

  markChatDirty(chatId: string): void {
    this.dirtyChats.add(chatId);
    this.scheduleCommit();
  }

  markChatManifestDirty(chaId: string): void {
    this.dirtyChatManifests.add(chaId);
    this.scheduleCommit();
  }

  markCharacterOrderDirty(): void {
    this.dirtyCharacterIds = true;
    this.charIdsSnapshot = this.characters.map((c) => c.chaId || "").join(",");
    this.scheduleCommit();
  }

  // ── Commit pipeline ───────────────────────────────────────────────

  private cancelScheduledTouchCommit(): void {
    if (this.touchDebounceTimer) {
      clearTimeout(this.touchDebounceTimer);
      this.touchDebounceTimer = null;
    }
    if (this.touchIdleHandle !== null) {
      if ("cancelIdleCallback" in globalThis) {
        globalThis.cancelIdleCallback(this.touchIdleHandle);
      }
      this.touchIdleHandle = null;
    }
  }

  private scheduleTouchCommit(): void {
    this.cancelScheduledTouchCommit();
    this.touchDebounceTimer = setTimeout(() => {
      this.touchDebounceTimer = null;
      const flushTouches = () => {
        this.touchIdleHandle = null;
        void this.flush();
      };
      if ("requestIdleCallback" in globalThis) {
        this.touchIdleHandle = globalThis.requestIdleCallback(flushTouches, {
          timeout: 3000,
        });
      } else {
        this.touchDebounceTimer = setTimeout(flushTouches, 0);
      }
    }, 750);
  }

  private scheduleCommit(): void {
    this.cancelScheduledTouchCommit();
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      void this.flush();
    }, 300);
  }

  flush(): Promise<void> {
    return this.metadataWrites.enqueue(() => this.flushChanges());
  }

  private async flushChanges(): Promise<void> {
    this.cancelScheduledTouchCommit();
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (
      this.dirtyCharacters.size === 0 &&
      this.dirtyCharacterDeletes.size === 0 &&
      this.dirtyCharacterTouches.size === 0 &&
      this.dirtyChats.size === 0 &&
      this.dirtyChatDeletes.size === 0 &&
      this.dirtyChatManifests.size === 0 &&
      !this.dirtyCharacterIds
    ) {
      return;
    }

    const storage = this.storage || (await getSqlStorage());

    // Serialise dirty characters
    const characters: { id: string; position: number; data: unknown }[] = [];
    for (const chaId of this.dirtyCharacters) {
      const idx = this.characters.findIndex((c) => c.chaId === chaId);
      if (idx >= 0) {
        characters.push({
          id: chaId,
          position: idx,
          data: sqlCharacterData($state.snapshot(this.characters[idx])),
        });
      }
    }

    const characterTouches = Array.from(
      this.dirtyCharacterTouches,
      ([id, lastInteraction]) => ({ id, lastInteraction }),
    ).filter((touch) => !this.dirtyCharacters.has(touch.id));

    const characterDeletes = Array.from(this.dirtyCharacterDeletes).filter(
      (id) => !this.characters.some((character) => character.chaId === id),
    );

    // Serialise dirty chats
    const chats: {
      id: string;
      characterId: string;
      position: number;
      data: unknown;
    }[] = [];
    for (const chatId of this.dirtyChats) {
      for (const char of this.characters) {
        const chatIdx = char.chats?.findIndex((c) => c?.id === chatId);
        if (chatIdx !== undefined && chatIdx >= 0) {
          const chat = char.chats[chatIdx];
          if (
            chat.globalAuthorNoteId !== undefined &&
            !(await globalAuthorNoteStore.get(chat.globalAuthorNoteId))
          )
            chat.globalAuthorNoteId = "__none__";
          chats.push({
            id: chatId,
            characterId: char.chaId,
            position: chatIdx,
            data: sqlChatData($state.snapshot(char.chats[chatIdx])),
          });
          break;
        }
      }
    }

    const chatDeletes = Array.from(this.dirtyChatDeletes).filter(
      (id) =>
        !this.characters.some((character) =>
          character.chats?.some((chat) => chat?.id === id),
        ),
    );

    // Chat manifests (chat list order per character)
    const chatManifests: { characterId: string; ids: string[] }[] = [];
    for (const chaId of this.dirtyChatManifests) {
      const char = this.characters.find((c) => c?.chaId === chaId);
      if (char?.chats) {
        chatManifests.push({
          characterId: chaId,
          ids: char.chats.map((c) => c?.id).filter(Boolean) as string[],
        });
      }
    }

    // Character order
    const characterIds = this.dirtyCharacterIds
      ? this.characters.map((c) => c.chaId)
      : undefined;

    let action = "character";
    if (characters.length > 0) {
      action = "character";
    } else if (chats.length > 0 || chatManifests.length > 0) {
      action = "chat";
    } else if (characterTouches.length > 0) {
      action = "character-touch";
    } else if (characterIds !== undefined) {
      action = "order";
    }

    const committedCharacterIds = new Set(this.dirtyCharacters);
    const committedCharacterDeletes = new Set(characterDeletes);
    const committedTouches = new Map(this.dirtyCharacterTouches);
    const committedChatIds = new Set(this.dirtyChats);
    const committedChatDeletes = new Set(chatDeletes);
    const committedManifestIds = new Set(this.dirtyChatManifests);
    const committedCharacterOrder = this.dirtyCharacterIds;
    this.dirtyCharacters.clear();
    for (const id of committedCharacterDeletes)
      this.dirtyCharacterDeletes.delete(id);
    this.dirtyCharacterTouches.clear();
    this.dirtyChats.clear();
    for (const id of committedChatDeletes) this.dirtyChatDeletes.delete(id);
    this.dirtyChatManifests.clear();
    this.dirtyCharacterIds = false;

    try {
      await commitSqlChanges(storage, {
        baseRevision: storage.getRevision(),
        action,
        root: { upserts: [], deletes: [] },
        characters,
        characterTouches,
        characterIds,
        characterDeletes,
        chats,
        chatManifests,
        chatDeletes,
        messages: [],
        messageManifests: [],
      });
    } catch (error) {
      for (const id of committedCharacterIds) {
        this.dirtyCharacterTouches.delete(id);
        this.dirtyCharacters.add(id);
      }
      for (const id of committedCharacterDeletes) {
        if (!this.characters.some((character) => character.chaId === id))
          this.dirtyCharacterDeletes.add(id);
      }
      for (const [id, timestamp] of committedTouches) {
        if (!this.dirtyCharacters.has(id)) {
          const current = this.dirtyCharacterTouches.get(id);
          this.dirtyCharacterTouches.set(id, Math.max(current ?? 0, timestamp));
        }
      }
      for (const id of committedChatIds) this.dirtyChats.add(id);
      for (const id of committedChatDeletes) {
        const stillAbsent = !this.characters.some((character) =>
          character.chats?.some((chat) => chat?.id === id),
        );
        if (stillAbsent) this.dirtyChatDeletes.add(id);
      }
      for (const id of committedManifestIds) this.dirtyChatManifests.add(id);
      this.dirtyCharacterIds ||= committedCharacterOrder;
      console.error(
        "[CharacterStore] Failed to commit character changes to SQL storage:",
        error,
      );
    }
  }

  hasPendingWrites(): boolean {
    return (
      this.dirtyCharacters.size > 0 ||
      this.dirtyCharacterDeletes.size > 0 ||
      this.dirtyCharacterTouches.size > 0 ||
      this.dirtyChats.size > 0 ||
      this.dirtyChatDeletes.size > 0 ||
      this.dirtyChatManifests.size > 0 ||
      this.dirtyCharacterIds
    );
  }

  private clearSnapshotReadCache(): void {
    if (this.snapshotReadCache?.timer) {
      clearTimeout(this.snapshotReadCache.timer);
    }
    this.snapshotReadCache = null;
    this.snapshotReadInFlight.clear();
    if (this.snapshotChatReadCache?.timer) {
      clearTimeout(this.snapshotChatReadCache.timer);
    }
    this.snapshotChatReadCache = null;
    this.snapshotChatReadInFlight.clear();
  }

  private setSnapshotChatReadCache(
    storage: ISqlStorage,
    characterId: string,
    chatKey: string,
    revision: number,
    chat: Chat | null,
  ): void {
    if (this.snapshotChatReadCache?.timer) {
      clearTimeout(this.snapshotChatReadCache.timer);
    }
    const timer = setTimeout(() => {
      if (this.snapshotChatReadCache?.timer === timer) {
        this.snapshotChatReadCache = null;
      }
    }, SNAPSHOT_READ_CACHE_TTL_MS);
    if (typeof timer === "object" && timer !== null && "unref" in timer) {
      (timer as { unref?: () => void }).unref?.();
    }
    this.snapshotChatReadCache = {
      storage,
      characterId,
      chatKey,
      revision,
      chat,
      timer,
    };
  }

  private setSnapshotReadCache(
    storage: ISqlStorage,
    id: string,
    activeChatOnly: boolean,
    revision: number,
    snapshot: SnapshotCharacter,
  ): void {
    if (this.snapshotReadCache?.timer) {
      clearTimeout(this.snapshotReadCache.timer);
    }
    const timer = setTimeout(() => {
      if (this.snapshotReadCache?.timer === timer) {
        this.snapshotReadCache = null;
      }
    }, SNAPSHOT_READ_CACHE_TTL_MS);
    if (typeof timer === "object" && timer !== null && "unref" in timer) {
      (timer as { unref?: () => void }).unref?.();
    }
    this.snapshotReadCache = {
      storage,
      id,
      activeChatOnly,
      revision,
      snapshot,
      timer,
    };
  }

  /** Detached, durable snapshots. Arrow functions remain bound in plugin APIs. */
  readonly snapshot = {
    load: async (
      target: SnapshotTarget,
      options?: { activeChatOnly?: boolean },
    ): Promise<SnapshotCharacter | null> => {
      const id = this.snapshotCharacterId(target);
      if (!id) return null;
      await this.flushSnapshotPredecessors();
      const storage = this.storage || (await getSqlStorage());
      const activeChatOnly = Boolean(options?.activeChatOnly);
      const revision = storage.getRevision();

      const cached = this.snapshotReadCache;
      if (
        cached &&
        cached.storage === storage &&
        cached.id === id &&
        cached.activeChatOnly === activeChatOnly &&
        cached.revision === revision
      ) {
        return safeStructuredClone(cached.snapshot);
      }

      const inFlightKey = `${id}:${activeChatOnly ? "active" : "full"}`;
      const existing = this.snapshotReadInFlight.get(inFlightKey);
      if (
        existing &&
        existing.storage === storage &&
        existing.revision === revision
      ) {
        return safeStructuredClone(await existing.promise);
      }

      const promise = this.loadCharacterSnapshot(storage, id, options);
      const entry = { storage, revision, promise };
      this.snapshotReadInFlight.set(inFlightKey, entry);
      try {
        const loaded = await promise;
        if (
          storage.getRevision() === revision &&
          !this.hasPendingWrites() &&
          !messageStore.hasUnsavedWrites()
        ) {
          this.setSnapshotReadCache(
            storage,
            id,
            activeChatOnly,
            revision,
            loaded,
          );
          return safeStructuredClone(loaded);
        }
        return loaded;
      } finally {
        if (this.snapshotReadInFlight.get(inFlightKey) === entry) {
          this.snapshotReadInFlight.delete(inFlightKey);
        }
      }
    },
    loadAll: async (): Promise<SnapshotCharacter[]> => {
      const ids = this.characters.map((character) => character.chaId);
      await this.flushSnapshotPredecessors();
      const storage = this.storage || (await getSqlStorage());
      const snapshots: SnapshotCharacter[] = [];
      for (const id of ids)
        snapshots.push(await this.loadCharacterSnapshot(storage, id));
      return snapshots;
    },
    save: async (
      target: SnapshotTarget,
      value: SnapshotCharacter,
    ): Promise<void> => {
      const id = this.snapshotCharacterId(target);
      const incoming = safeStructuredClone(value);
      if (!id) return;
      incoming.chaId = id;
      this.identifySnapshotInputs([incoming]);
      await this.enqueueCharacterSnapshotWrite([incoming], async (storage) => {
        const current = await storage.loadCharacter(id);
        if (!current || current.detailsLoaded === false)
          throw new Error(`Cannot load complete character: ${id}`);
        const position = this.characters.findIndex(
          (character) => character.chaId === id,
        );
        if (position < 0)
          throw new Error(`Character changed while saving snapshot: ${id}`);
        await this.commitSnapshot(storage, "snapshot-character", (commit) =>
          this.prepareCharacterSnapshot(
            storage,
            commit,
            position,
            incoming,
            current,
          ),
        );
        for (const chat of current.chats) {
          if (chat.id) this.generationOnlyMetadataChats.delete(chat.id);
        }
        for (const chat of incoming.chats) {
          if (chat.id) this.generationOnlyMetadataChats.delete(chat.id);
        }
        await this.refreshRemoteCharacters([id]);
      });
    },
    saveAll: async (values: SnapshotCharacter[]): Promise<void> => {
      const incoming = safeStructuredClone(values);
      this.identifySnapshotInputs(incoming);
      await this.enqueueCharacterSnapshotWrite(incoming, async (storage) => {
        await this.commitSnapshot(
          storage,
          "snapshot-characters",
          async (commit) => {
            const characters: SnapshotCharacter[] = [];
            for (const [position, next] of incoming.entries()) {
              const current =
                (await storage.loadCharacter(next.chaId)) ?? undefined;
              characters.push(
                await this.prepareCharacterSnapshot(
                  storage,
                  commit,
                  position,
                  next,
                  current,
                ),
              );
            }
            const changes = diffSnapshotIds(
              characters.map((character) => character.chaId),
              this.characters.map((character) => character.chaId),
            );
            if (changes) {
              commit.characterIds = changes.ids;
              commit.characterDeletes = changes.removed;
            }
            return characters;
          },
        );
        this.generationOnlyMetadataChats.clear();
        await this.refreshRemoteCharacters(
          incoming.map((character) => character.chaId),
        );
      });
    },
    chat: {
      load: async (
        character: SnapshotTarget,
        chat: SnapshotTarget,
      ): Promise<Chat | null> => {
        const target = this.captureSnapshotChat(character, chat);
        if (!target) return null;
        await this.flushSnapshotPredecessors();
        const storage = this.storage || (await getSqlStorage());
        const revision = storage.getRevision();
        const chatKey = target.chatId
          ? `id:${target.chatId}`
          : `idx:${String(target.chat)}`;

        const cachedCharacter = this.snapshotReadCache;
        if (
          cachedCharacter &&
          cachedCharacter.storage === storage &&
          cachedCharacter.id === target.characterId &&
          cachedCharacter.revision === revision
        ) {
          const matchedChat = target.chatId
            ? cachedCharacter.snapshot.chats.find(
                (item) => item.id === target.chatId,
              )
            : typeof target.chat === "number"
              ? cachedCharacter.snapshot.chats[target.chat]
              : cachedCharacter.snapshot.chats.find(
                  (item) => item.id === target.chat,
                );
          if (
            matchedChat &&
            matchedChat.detailsLoaded !== false &&
            matchedChat.messagesLoaded !== false &&
            matchedChat.messagesFullyLoaded !== false
          ) {
            return safeStructuredClone(matchedChat);
          }
        }

        const cachedChat = this.snapshotChatReadCache;
        if (
          cachedChat &&
          cachedChat.storage === storage &&
          cachedChat.characterId === target.characterId &&
          cachedChat.chatKey === chatKey &&
          cachedChat.revision === revision
        ) {
          return cachedChat.chat ? safeStructuredClone(cachedChat.chat) : null;
        }

        const inFlightKey = `${target.characterId}:${chatKey}`;
        const existing = this.snapshotChatReadInFlight.get(inFlightKey);
        if (
          existing &&
          existing.storage === storage &&
          existing.revision === revision
        ) {
          const result = await existing.promise;
          return result ? safeStructuredClone(result) : null;
        }

        const promise = (async (): Promise<Chat | null> => {
          const resolved = await this.resolveStoredSnapshotChat(
            storage,
            target,
          );
          return resolved
            ? this.loadStoredChatSnapshot(storage, resolved.chatId)
            : null;
        })();
        const entry = { storage, revision, promise };
        this.snapshotChatReadInFlight.set(inFlightKey, entry);
        try {
          const loaded = await promise;
          if (
            storage.getRevision() === revision &&
            !this.hasPendingWrites() &&
            !messageStore.hasUnsavedWrites()
          ) {
            this.setSnapshotChatReadCache(
              storage,
              target.characterId,
              chatKey,
              revision,
              loaded,
            );
            return loaded ? safeStructuredClone(loaded) : null;
          }
          return loaded;
        } finally {
          if (this.snapshotChatReadInFlight.get(inFlightKey) === entry) {
            this.snapshotChatReadInFlight.delete(inFlightKey);
          }
        }
      },
      save: async (
        character: SnapshotTarget,
        chat: SnapshotTarget,
        value: Chat,
      ): Promise<void> => {
        const target = this.captureSnapshotChat(character, chat);
        const incoming = safeStructuredClone(value);
        if (!target) return;
        await this.snapshotWrites.enqueue(async () => {
          await this.flushSnapshotPredecessors();
          const storage = this.storage || (await getSqlStorage());
          const resolved = await this.resolveStoredSnapshotChat(
            storage,
            target,
          );
          if (!resolved) return;
          incoming.id = resolved.chatId;
          const current = await storage.loadCharacter(target.characterId);
          if (!current || current.detailsLoaded === false)
            throw new Error(
              `Cannot load complete character: ${target.characterId}`,
            );
          const position = current.chats.findIndex(
            (chat) => chat.id === resolved.chatId,
          );
          if (position < 0)
            throw new Error(
              `Chat changed while saving snapshot: ${resolved.chatId}`,
            );
          const old = await this.loadStoredChatSnapshot(
            storage,
            resolved.chatId,
          );
          await this.commitSnapshot(storage, "snapshot-chat", (commit) =>
            this.prepareChatSnapshot(
              commit,
              current.chaId,
              position,
              incoming,
              old,
            ),
          );
          this.generationOnlyMetadataChats.delete(resolved.chatId);
          await this.refreshRemoteCharacters([target.characterId]);
        });
      },
    },
  };

  private snapshotCharacterId(target: SnapshotTarget): string | undefined {
    return typeof target === "number"
      ? this.characters[target]?.chaId
      : this.getById(target)?.chaId;
  }

  private captureSnapshotChat(character: SnapshotTarget, chat: SnapshotTarget) {
    const characterId = this.snapshotCharacterId(character);
    if (!characterId) return null;
    const current = this.getById(characterId)!;
    const chatId = typeof chat === "string" ? chat : current.chats?.[chat]?.id;
    return { characterId, chatId, chat };
  }

  private async resolveStoredSnapshotChat(
    storage: ISqlStorage,
    target: {
      characterId: string;
      chatId?: string;
      chat: SnapshotTarget;
    },
  ) {
    const current = await storage.loadCharacter(target.characterId);
    if (!current || current.detailsLoaded === false)
      throw new Error(`Cannot load complete character: ${target.characterId}`);
    const chatId =
      target.chatId ??
      (typeof target.chat === "number"
        ? current.chats[target.chat]?.id
        : target.chat);
    return chatId && current.chats.some((chat) => chat.id === chatId)
      ? { chatId }
      : null;
  }

  private async loadStoredChatSnapshot(
    storage: ISqlStorage,
    chatId: string,
  ): Promise<Chat> {
    const chat = await storage.loadChat(chatId);
    if (
      !chat ||
      chat.detailsLoaded === false ||
      chat.messagesLoaded === false ||
      chat.messagesFullyLoaded === false
    )
      throw new Error(`Cannot load complete chat: ${chatId}`);
    return safeStructuredClone(chat);
  }

  private async loadCharacterSnapshot(
    storage: ISqlStorage,
    id: string,
    options?: { activeChatOnly?: boolean },
  ): Promise<SnapshotCharacter> {
    const stored = await storage.loadCharacter(id);
    if (!stored || stored.detailsLoaded === false)
      throw new Error(`Cannot load complete character: ${id}`);

    const snapshot = safeStructuredClone(stored);
    snapshot.chatPage = Math.min(
      Math.max(Math.trunc(Number(snapshot.chatPage)) || 0, 0),
      Math.max(0, snapshot.chats.length - 1),
    );
    if (options?.activeChatOnly) {
      const activeChat = snapshot.chats[snapshot.chatPage];
      if (activeChat) {
        const chatId = activeChat.id;
        if (!chatId) throw new Error(`Character chat requires an ID: ${id}`);
        snapshot.chats[snapshot.chatPage] = await this.loadStoredChatSnapshot(
          storage,
          chatId,
        );
      }
      return snapshot;
    }
    for (let index = 0; index < snapshot.chats.length; index++) {
      const chatId = snapshot.chats[index].id;
      if (!chatId) throw new Error(`Character chat requires an ID: ${id}`);
      snapshot.chats[index] = await this.loadStoredChatSnapshot(
        storage,
        chatId,
      );
    }
    return snapshot;
  }

  private identifySnapshotInputs(values: SnapshotCharacter[]): void {
    if (!Array.isArray(values))
      throw new TypeError("Character snapshots must be an array");
    const characterIds = new Set<string>();
    const chatIds = new Set<string>();
    for (const character of values) {
      character.chaId ||= uuidv4();
      //TODO 플러그인 측에서 전달받은 캐릭터 객체는 detailsLoaded가 없을 수 있음 (detailsLoaded는 해적리스의 고유 변수)
      if (character.detailsLoaded === false)
        throw new Error(
          `Character ${character.chaId} requires a complete snapshot`,
        );
      if (characterIds.has(character.chaId))
        throw new Error(`Duplicate character ID: ${character.chaId}`);
      characterIds.add(character.chaId);
      for (const chat of character.chats ?? []) {
        chat.id ||= uuidv4();
        if (chatIds.has(chat.id))
          throw new Error(`Duplicate chat ID: ${chat.id}`);
        chatIds.add(chat.id);
      }
    }
  }

  private async validateSnapshotInputs(
    values: SnapshotCharacter[],
    storage: ISqlStorage,
  ): Promise<void> {
    // Chat IDs are global. Warm parents already establish ownership; only
    // unknown IDs require inspecting cold parents, one metadata row at a time.
    const needed = new Set(
      values.flatMap((character) =>
        (character.chats ?? []).map((chat) => chat.id!),
      ),
    );
    const owners = new Map<string, string>();
    for (const character of this.characters) {
      for (const chat of character.chats ?? []) {
        if (chat.id && needed.has(chat.id))
          owners.set(chat.id, character.chaId);
      }
    }
    if ([...needed].some((id) => !owners.has(id))) {
      for (const character of this.characters) {
        if (character.detailsLoaded !== false) continue;
        const current = await storage.loadCharacter(character.chaId);
        if (!current || current.detailsLoaded === false)
          throw new Error(`Cannot load complete character: ${character.chaId}`);
        for (const chat of current.chats ?? []) {
          if (chat.id && needed.has(chat.id))
            owners.set(chat.id, character.chaId);
        }
      }
    }
    for (const character of values) {
      for (const chat of character.chats ?? []) {
        const owner = owners.get(chat.id!);
        if (owner && owner !== character.chaId)
          throw new Error(`Chat ID belongs to another character: ${chat.id}`);
        if (
          !owner &&
          (chat.detailsLoaded === false ||
            chat.messagesLoaded === false ||
            chat.messagesFullyLoaded === false)
        ) {
          throw new Error(`New chat requires a complete snapshot: ${chat.id}`);
        }
      }
    }
  }

  private async flushSnapshotPredecessors(): Promise<void> {
    await messageStore.flush();
    await this.flush();
    if (this.hasPendingWrites() || messageStore.hasUnsavedWrites()) {
      throw new Error("Cannot save snapshots while storage writes are pending");
    }
  }

  private enqueueCharacterSnapshotWrite(
    values: SnapshotCharacter[],
    write: (storage: ISqlStorage) => Promise<void>,
  ): Promise<void> {
    return this.snapshotWrites.enqueue(async () => {
      const storage = this.storage || (await getSqlStorage());
      await this.validateSnapshotInputs(values, storage);
      await this.flushSnapshotPredecessors();
      await write(storage);
    });
  }

  private async commitSnapshot<T>(
    storage: ISqlStorage,
    action: SqlCommit["action"],
    prepare: (commit: SqlCommit) => T | Promise<T>,
  ): Promise<T> {
    const commit = createEmptySqlCommit(storage.getRevision(), action);
    const next = await prepare(commit);
    if (hasSqlCommitChanges(commit)) {
      await commitSqlChanges(storage, commit);
      this.clearSnapshotReadCache();
    }
    return next;
  }

  private prepareChatSnapshot(
    commit: SqlCommit,
    characterId: string,
    position: number,
    incoming: Chat,
    old?: Chat,
  ): Chat {
    const partial =
      incoming.messagesLoaded === false ||
      incoming.messagesFullyLoaded === false;
    const next =
      incoming.detailsLoaded === false ? { ...old, ...incoming } : incoming;
    if (incoming.detailsLoaded === false && old) {
      if (old.scriptstate || incoming.scriptstate) {
        next.scriptstate = mergeVariableRecord(
          old.scriptstate,
          incoming.scriptstate,
        );
      }
      if (old.GLGlobalVariables || incoming.GLGlobalVariables) {
        next.GLGlobalVariables = mergeVariableRecord(
          old.GLGlobalVariables,
          incoming.GLGlobalVariables,
        );
      }
    }
    const incomingMessages = incoming.message ?? [];
    const usedIds = new Set<string>();
    const offset = partial ? (incoming.messageOffset ?? 0) : 0;
    for (const [index, message] of incomingMessages.entries()) {
      message.chatId ||=
        (partial ? old?.message[offset + index]?.chatId : undefined) ||
        uuidv4();
      if (usedIds.has(message.chatId)) message.chatId = uuidv4();
      usedIds.add(message.chatId);
    }
    if (partial && old) {
      const updates = new Map(
        incomingMessages.map((message) => [message.chatId, message]),
      );
      next.message = old.message.map(
        (message) => updates.get(message.chatId) ?? message,
      );
      const oldIds = new Set(old.message.map((message) => message.chatId));
      next.message.push(
        ...incomingMessages.filter((message) => !oldIds.has(message.chatId)),
      );
    }
    next.message ??= [];
    next.detailsLoaded = true;
    next.messagesLoaded = true;
    next.messagesFullyLoaded = true;
    next.messageOffset = 0;
    next.messageTotal = next.message.length;
    appendChatSnapshotChanges(commit, characterId, position, next, old);
    return next;
  }

  private async prepareCharacterSnapshot(
    storage: ISqlStorage,
    commit: SqlCommit,
    position: number,
    incoming: SnapshotCharacter,
    current?: SnapshotCharacter,
  ): Promise<SnapshotCharacter> {
    const next = incoming;
    next.detailsLoaded = true;
    next.chatPage = Math.min(
      Math.max(Math.trunc(Number(next.chatPage)) || 0, 0),
      Math.max(0, (next.chats ?? []).length - 1),
    );
    commit.characters.push({
      id: next.chaId,
      position,
      data: sqlCharacterData(next),
    });
    const previousChatsById = new Map<string, { chat: Chat; index: number }>();
    for (const [index, chat] of (current?.chats ?? []).entries()) {
      if (chat.id) previousChatsById.set(chat.id, { chat, index });
    }
    const completeChats: Chat[] = [];
    for (const [index, chat] of (next.chats ?? []).entries()) {
      const previous = chat.id ? previousChatsById.get(chat.id) : undefined;
      if (
        previous &&
        previous.index === index &&
        (chat.messagesLoaded === false || chat.messagesFullyLoaded === false) &&
        (!chat.message || chat.message.length === 0) &&
        snapshotEqual(chat, previous.chat)
      ) {
        completeChats.push(chat);
        continue;
      }
      const old = previous
        ? await this.loadStoredChatSnapshot(storage, chat.id!)
        : undefined;
      completeChats.push(
        this.prepareChatSnapshot(commit, next.chaId, index, chat, old),
      );
    }
    const changes = diffSnapshotIds(
      completeChats.map((chat) => chat.id!),
      current?.chats.map((chat) => chat.id!) ?? [],
    );
    if (changes) {
      commit.chatManifests.push({ characterId: next.chaId, ids: changes.ids });
      commit.chatDeletes!.push(...changes.removed);
    }
    next.chats = completeChats;
    return next;
  }

  private disposeCharacterObservers(): void {
    this.arrayDispose?.();
    this.arrayDispose = null;
    this.activeDispose?.();
    this.activeDispose = null;
  }

  private replaceCharacterArray(
    characters: SnapshotCharacter[],
    selectedCharacterId: string | undefined,
  ): void {
    this.characters = characters;
    this.selectedId = selectedCharacterId
      ? characters.findIndex(
          (character) => character.chaId === selectedCharacterId,
        )
      : -1;
    this.charIdsSnapshot = characters
      .map((character) => character.chaId)
      .join(",");
    this.hydratedCharacterLru = this.hydratedCharacterLru.filter((id) =>
      characters.some((character) => character.chaId === id),
    );
  }

  // ── Public accessors ──────────────────────────────────────────────

  get(
    index: number,
    options?: { snapshot?: boolean },
  ): (character | groupChat) | undefined {
    const char = this.characters[index];
    if (!char) return undefined;
    return options?.snapshot
      ? ($state.snapshot(char) as character | groupChat)
      : char;
  }

  getById(id: string): (character | groupChat) | undefined {
    return this.characters.find((c) => c.chaId === id);
  }

  getCurrentCharacter(options?: {
    snapshot?: boolean;
  }): (character | groupChat) | undefined {
    return this.get(this.selectedId, options);
  }

  setCurrentCharacter(char: character | groupChat): void {
    if (this.selectedId >= 0 && this.selectedId < this.characters.length) {
      char.chaId ||= this.characters[this.selectedId].chaId || uuidv4();
      this.characters[this.selectedId] = char;
      this.dirtyCharacterTouches.delete(char.chaId);
      this.dirtyCharacters.add(char.chaId);
      this.scheduleCommit();
      this.observeActive();
    }
  }

  getCharacterByIndex(
    index: number,
    options?: { snapshot?: boolean },
  ): (character | groupChat) | undefined {
    return this.get(index, options);
  }

  setCharacterByIndex(index: number, char: character | groupChat): void {
    if (index >= 0 && index < this.characters.length) {
      char.chaId ||= this.characters[index].chaId || uuidv4();
      this.characters[index] = char;
      this.dirtyCharacterTouches.delete(char.chaId);
      this.dirtyCharacters.add(char.chaId);
      this.scheduleCommit();
      if (index === this.selectedId) {
        this.observeActive();
      }
    }
  }

  getCurrentChat(): Chat | undefined {
    return this.currentChat;
  }

  setCurrentChat(chat: Chat): void {
    const char = this.currentCharacter;
    if (char && char.chats) {
      char.chats[char.chatPage ?? 0] = chat;
    }
  }

  select(index: number): void {
    this.selectedId = index;
    const char = this.characters[index];
    if (this.snapshotReadCache && this.snapshotReadCache.id !== char?.chaId) {
      this.clearSnapshotReadCache();
    }
    if (char?.chaId && char.detailsLoaded !== false) {
      this.touchHydratedCharacter(char.chaId);
    }
    // Re-observe the new active character
    this.observeActive();
  }

  add(char: character | groupChat): number {
    char.chaId ||= uuidv4();
    this.dirtyCharacterTouches.delete(char.chaId);
    this.dirtyCharacters.add(char.chaId);
    this.dirtyCharacterIds = true;
    this.characters.push(char);
    this.scheduleCommit();
    return this.characters.length - 1;
  }

  remove(index: number): void {
    if (index >= 0 && index < this.characters.length) {
      const removedId = this.characters[index]?.chaId;
      this.characters.splice(index, 1);
      if (removedId) this.dirtyCharacterDeletes.add(removedId);
      this.dirtyCharacterIds = true;
      this.scheduleCommit();
      if (this.selectedId >= this.characters.length) {
        this.selectedId = this.characters.length - 1;
      }
      this.observeActive();
    }
  }

  private hasProtectedCharacterDetails(
    char: character | groupChat,
    protectedChatIds: ReadonlySet<string>,
  ): boolean {
    const chaId = char.chaId;
    if (!chaId) return true;
    if (
      this.dirtyCharacters.has(chaId) ||
      this.dirtyChatManifests.has(chaId) ||
      this.characterDetailPromises.has(chaId)
    ) {
      return true;
    }
    return (char.chats ?? []).some((chat) =>
      Boolean(
        chat.id &&
        (protectedChatIds.has(chat.id) ||
          chat.preventMessageCompaction ||
          this.dirtyChats.has(chat.id) ||
          this.chatDetailPromises.has(chat.id) ||
          this.olderChatPromises.has(chat.id)),
      ),
    );
  }

  cancelInactiveCharacterDetailRelease(): void {
    this.inactiveDetailReleaseGeneration += 1;
  }

  releaseInactiveCharacterDetails(
    getProtectedChatIds: () => ReadonlySet<string>,
  ): void {
    const generation = ++this.inactiveDetailReleaseGeneration;
    const batchSize = settingsStore.state.lowSpecMode ? 2 : isCapacitor ? 4 : 8;
    const warmCount = settingsStore.state.lowSpecMode ? 1 : isCapacitor ? 2 : 4;
    const scheduleIdle = (callback: () => void) => {
      if ("requestIdleCallback" in globalThis) {
        globalThis.requestIdleCallback(callback, { timeout: 2000 });
      } else {
        globalThis.setTimeout(callback, 0);
      }
    };

    scheduleIdle(() => {
      if (generation !== this.inactiveDetailReleaseGeneration) return;
      const protectedCharacterIds = new Set<string>();
      const protectedChats = getProtectedChatIds();
      const selected = this.characters[this.selectedId]?.chaId;
      if (selected) protectedCharacterIds.add(selected);

      for (const char of this.characters) {
        if (!char.chaId) continue;
        if (this.hasProtectedCharacterDetails(char, protectedChats)) {
          protectedCharacterIds.add(char.chaId);
        }
      }

      const warmIds = new Set(
        this.hydratedCharacterLru
          .filter((id) => !protectedCharacterIds.has(id))
          .slice(-warmCount),
      );
      const candidates = this.characters
        .filter(
          (char) =>
            char.chaId &&
            char.detailsLoaded !== false &&
            !protectedCharacterIds.has(char.chaId) &&
            !warmIds.has(char.chaId),
        )
        .map((char) => char.chaId!);

      let cursor = 0;
      const releaseBatch = () => {
        if (generation !== this.inactiveDetailReleaseGeneration) return;
        const protectedNow = getProtectedChatIds();
        const nextCursor = Math.min(cursor + batchSize, candidates.length);
        for (; cursor < nextCursor; cursor += 1) {
          const chaId = candidates[cursor];
          const index = this.characters.findIndex(
            (char) => char.chaId === chaId,
          );
          const char = this.characters[index];
          if (
            !char ||
            index === this.selectedId ||
            char.detailsLoaded === false
          )
            continue;
          if (this.hasProtectedCharacterDetails(char, protectedNow)) continue;

          for (const chat of char.chats ?? []) {
            if (chat.id) this.generationOnlyMetadataChats.delete(chat.id);
          }
          this.characters[index] = toCharacterSummary(char);
          this.hydratedCharacterLru = this.hydratedCharacterLru.filter(
            (id) => id !== chaId,
          );
        }
        if (cursor < candidates.length) scheduleIdle(releaseBatch);
      };
      releaseBatch();
    });
  }

  /**
   * Replaces the lightweight character index after a remote commit while
   * retaining hydrated objects already in use. Only changed, previously warm
   * characters are re-hydrated; cold characters remain summaries.
   */
  async refreshRemoteCharacters(changedIds: readonly string[]): Promise<void> {
    this.clearSnapshotReadCache();
    const storage = this.storage || (await getSqlStorage());
    await this.flush();
    if (this.hasPendingWrites()) {
      throw new Error(
        "Cannot refresh characters while local changes are pending",
      );
    }

    for (const id of changedIds) {
      await this.characterDetailPromises.get(id);
    }
    const startup = await storage.loadStartupData();
    if (!startup || startup.status !== "ready") {
      throw new Error(
        "Cannot refresh characters from an empty remote database",
      );
    }

    const changed = new Set(changedIds);
    const currentById = new Map(
      this.characters.map((character) => [character.chaId, character] as const),
    );
    const selectedCharacterId = this.characters[this.selectedId]?.chaId;
    const warmChangedIds: string[] = [];
    const warmChangedChats = new Map<string, Chat[]>();

    this.disposeCharacterObservers();

    const nextCharacters = startup.characters.map((summary) => {
      summary.chaId ||= uuidv4();
      const current = currentById.get(summary.chaId);
      if (!current || current.detailsLoaded === false) return summary;

      const chats = current.chats;
      // Remote deletions can shrink the chat list; keep the page within
      // bounds so the active chat always resolves (toChatSummary applies the
      // same clamp).
      const chatPage = Math.min(
        Math.max(current.chatPage ?? 0, 0),
        Math.max(chats.length - 1, 0),
      );
      Object.assign(current, summary, {
        chats,
        chatPage,
        detailsLoaded: true,
      });
      if (changed.has(summary.chaId)) {
        warmChangedIds.push(summary.chaId);
        warmChangedChats.set(
          summary.chaId,
          chats
            .filter((chat) => chat.id && chat.messagesLoaded !== false)
            .map((chat) => safeStructuredClone($state.snapshot(chat))),
        );
      }
      return current;
    });

    this.replaceCharacterArray(nextCharacters, selectedCharacterId);
    selectedCharID.set(this.selectedId);
    this.observeArray();
    this.observeActive();

    // Sequential loads cap temporary decoded data on low-memory devices.
    for (const id of warmChangedIds) {
      await this.ensureCharacterDetails(id);
      const character = this.getById(id);
      for (const previous of warmChangedChats.get(id) ?? []) {
        if (!previous.id) continue;
        const loaded = await storage.loadChat(previous.id);
        if (!loaded) continue;
        const position =
          character?.chats.findIndex((chat) => chat.id === previous.id) ?? -1;
        if (!character || position < 0) continue;
        character.chats[position] = keepResidentWindow(loaded, previous);
      }
      if (character && this.characters[this.selectedId] === character) {
        this.observeActive();
      }
    }
  }

  async ensureCharacterDetails(chaId: string): Promise<void> {
    this.cancelInactiveCharacterDetailRelease();
    if (this.characterDetailPromises.has(chaId)) {
      return this.characterDetailPromises.get(chaId);
    }
    const storage = this.storage || (await getSqlStorage());
    const promise = (async () => {
      try {
        const fullChar = await (storage.loadCharacterForSelection?.(chaId) ??
          storage.loadCharacter(chaId));
        if (fullChar) {
          const idx = this.characters.findIndex((c) => c.chaId === chaId);
          if (idx >= 0) {
            const currentCharacter = this.characters[idx];
            const existingChats = currentCharacter.chats ?? [];
            const currentChatPage = currentCharacter.chatPage ?? 0;
            const activeChatId = existingChats[currentChatPage]?.id;
            const loadedChats = fullChar.chats ?? [];
            const mergedChats = mergeLoadedChats(
              loadedChats,
              existingChats,
              this.dirtyChatManifests.has(chaId),
            );
            const activeChatIndex = activeChatId
              ? mergedChats.findIndex((chat) => chat.id === activeChatId)
              : -1;
            const preferredChatPage =
              existingChats.length > 0
                ? currentChatPage
                : (fullChar.chatPage ?? 0);
            this.characters[idx] = Object.assign(currentCharacter, fullChar, {
              chats: mergedChats,
              chatPage:
                activeChatIndex >= 0
                  ? activeChatIndex
                  : Math.min(
                      Math.max(preferredChatPage, 0),
                      Math.max(0, mergedChats.length - 1),
                    ),
              detailsLoaded: true,
            });
            this.touchHydratedCharacter(chaId);
            if (idx === this.selectedId) {
              this.observeActive();
            }
          }
        }
      } catch (error) {
        console.error(
          `[CharacterStore] loadCharacter failed for ${chaId}:`,
          error,
        );
      } finally {
        this.characterDetailPromises.delete(chaId);
      }
    })();
    this.characterDetailPromises.set(chaId, promise);
    return promise;
  }

  async refreshChat(chatId: string): Promise<boolean> {
    const char = this.characters.find((item) =>
      item.chats?.some((chat) => chat.id === chatId),
    );
    const chat = char?.chats?.find((item) => item.id === chatId);
    if (!char || !chat) return false;

    const storage = this.storage || (await getSqlStorage());
    const fullyLoaded = chat.messagesFullyLoaded !== false;
    const transient = {
      preventMessageCompaction: chat.preventMessageCompaction,
      isStreaming: chat.isStreaming,
      activeStreamingDisplayOptimizationMode:
        chat.activeStreamingDisplayOptimizationMode,
    };
    const refreshed = await storage.loadChat(
      chatId,
      fullyLoaded
        ? undefined
        : { messageLimit: getInitialChatLoadPages(settingsStore.state) },
    );
    if (!refreshed) return false;

    if (
      chat.message.some((message) =>
        message.illustrations?.some(
          (item) => item.executor === "server" && item.progress,
        ),
      )
    ) {
      const { preserveIllustrationProgress } =
        await import("../../process/illustration/illustrationProgress");
      preserveIllustrationProgress(
        chat.message,
        refreshed.message,
        refreshed.activeBranchId,
      );
    }

    Object.assign(chat, refreshed, transient);
    if (this.characters[this.selectedId] === char) this.observeActive();
    return true;
  }

  async ensureChatMessages(
    chatId: string,
    options: { full?: boolean; generation?: boolean } = {},
  ): Promise<void> {
    const initialMessagePageSize = getInitialChatLoadPages(settingsStore.state);
    const char = this.characters.find((c) =>
      c.chats?.some((ch) => ch.id === chatId),
    );
    const chat = char?.chats?.find((ch) => ch.id === chatId);
    const needsFullMetadata =
      options.full &&
      !options.generation &&
      this.generationOnlyMetadataChats.has(chatId);
    if (
      chat?.messagesLoaded !== false &&
      chat?.detailsLoaded !== false &&
      (!options.full || chat.messagesFullyLoaded !== false) &&
      !needsFullMetadata
    ) {
      return;
    }

    if (this.chatDetailPromises.has(chatId)) {
      await this.chatDetailPromises.get(chatId);
      if (
        options.full &&
        (chat?.messagesFullyLoaded === false ||
          (!options.generation && this.generationOnlyMetadataChats.has(chatId)))
      ) {
        await this.ensureChatMessages(chatId, options);
      }
      return;
    }

    const storage = this.storage || (await getSqlStorage());
    const promise = (async () => {
      try {
        if (
          options.full &&
          chat?.detailsLoaded !== false &&
          chat?.messagesLoaded !== false
        ) {
          const previousMessages = chat.message ?? [];
          const messages = await storage.loadChatMessages(chatId, {
            mode: options.generation ? "generation" : "full",
          });
          chat.message = mergeLoadedMessages(messages, previousMessages);
          chat.messageOffset = 0;
          chat.messageTotal = chat.message.length;
          chat.messagesFullyLoaded = true;
          chat.messagesLoaded = true;
          if (options.generation) {
            this.generationOnlyMetadataChats.add(chatId);
          } else {
            this.generationOnlyMetadataChats.delete(chatId);
          }
          return;
        }

        const fullChat = await storage.loadChat(
          chatId,
          options.full ? undefined : { messageLimit: initialMessagePageSize },
        );
        if (fullChat && chat) {
          const deferredVariableEdit =
            chat.detailsLoaded === false &&
            (chat.scriptstate !== undefined ||
              chat.GLGlobalVariables !== undefined ||
              chat.useLocallySetGlobalVariables !== undefined);
          const currentVariableState = {
            scriptstate: chat.scriptstate,
            GLGlobalVariables: chat.GLGlobalVariables,
            useLocallySetGlobalVariables: chat.useLocallySetGlobalVariables,
          } satisfies ChatVariableState;
          Object.assign(chat, fullChat);
          mergeLoadedChatVariables(chat, fullChat, currentVariableState);
          chat.messagesLoaded = true;
          chat.messageOffset ??= 0;
          chat.messageTotal ??= chat.message.length;
          chat.messagesFullyLoaded ??= chat.messageOffset === 0;
          chat.detailsLoaded = true;

          // Storage hydration is not a user edit. If this chat became active
          // before the async SQL read completed, refresh the persistence
          // baseline immediately so loaded metadata is never written straight
          // back to SQLite as a false-positive change.
          if (char && this.characters[this.selectedId] === char) {
            this.observeActive();
          }
          if (deferredVariableEdit) {
            this.dirtyChats.add(chatId);
            this.scheduleCommit();
          }
        }
      } catch (error) {
        console.error(`[CharacterStore] loadChat failed for ${chatId}:`, error);
      } finally {
        this.chatDetailPromises.delete(chatId);
      }
    })();
    this.chatDetailPromises.set(chatId, promise);
    return promise;
  }

  async loadOlderChatMessages(chatId: string, limit = 60): Promise<number> {
    const currentPromise = this.olderChatPromises.get(chatId);
    if (currentPromise) return currentPromise;

    const storage = this.storage || (await getSqlStorage());
    const promise = (async () => {
      await this.ensureChatMessages(chatId);
      const char = this.characters.find((c) =>
        c.chats?.some((ch) => ch.id === chatId),
      );
      const chat = char?.chats?.find((ch) => ch.id === chatId);
      if (!chat || chat.messagesFullyLoaded !== false || !chat.messageOffset)
        return 0;

      const before = chat.messageOffset;
      const page = await storage.loadChatMessagePage(chatId, before, limit);
      const known = new Set(chat.message.map((m) => m.chatId).filter(Boolean));
      const older = page.messages.filter(
        (m) => !m.chatId || !known.has(m.chatId),
      );
      chat.message = older.concat(chat.message);
      chat.messageOffset = page.offset;
      chat.messageTotal = page.total;
      chat.messagesFullyLoaded = !page.hasMore;
      return older.length;
    })().finally(() => this.olderChatPromises.delete(chatId));

    this.olderChatPromises.set(chatId, promise);
    return promise;
  }

  dispose(): void {
    this.clearSnapshotReadCache();
    this.cancelScheduledTouchCommit();
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.disposeCharacterObservers();
    this.generationOnlyMetadataChats.clear();
    this.hydratedCharacterLru = [];
    this.inactiveDetailReleaseGeneration += 1;
  }
}

export const characterStore = new CharacterStore();
