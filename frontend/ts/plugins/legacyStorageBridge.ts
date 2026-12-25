import {
  CHARACTER_KEYS,
  type CharacterUpdate,
} from "@risuai/protocol/domain/character.ts";
import {
  GROUP_CHAT_KEYS,
  type GroupChatUpdate,
} from "@risuai/protocol/domain/groupChat.ts";
import type {
  ChatFields,
  ChatUpdate,
} from "@risuai/protocol/domain/chat.ts";
import type { Chat as LegacyChat } from "@risuai/protocol/domain/legacy/chat.ts";
import type {
  character,
  groupChat as LegacyGroup,
} from "@risuai/protocol/domain/legacy/character.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { InFlightGroup } from "src/ts/storage/sql/inFlight";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { onStorageChanged } from "src/ts/storage/sql/storageEvents.svelte";
import type { Database } from "@risuai/protocol/domain/legacy/database";
import type { RisuPlugin } from "@risuai/protocol/domain/legacy/plugin";
import {
  buildLegacyCharacter,
  buildLegacyChat,
  buildLegacyChatSnapshot,
  buildLegacyGroup,
  buildLegacyMessage,
  fromLegacyChat,
  type DomainChatSnapshot,
  type LegacyCharacter,
} from "./legacyObjects";
import { getLogger } from "@logtape/logtape";

const logger = getLogger(["haejeok", "plugin"]);

/**
 * Converts a non-empty readonly key list into a non-empty tuple.
 * 비어 있지 않은 읽기 전용 키 목록을 비어 있지 않은 튜플로 변환함.
 *
 * @param first - First key. 첫 번째 키.
 * @param rest - Remaining keys. 나머지 키들.
 * @returns Non-empty tuple of the keys. 키들의 비어 있지 않은 튜플.
 */
function toNonEmptyKeyTuple<K extends string>(
  first: K,
  ...rest: readonly K[]
): [K, ...K[]] {
  return [first, ...rest];
}

const CHARACTER_READ_KEYS = toNonEmptyKeyTuple(
  CHARACTER_KEYS[0],
  ...CHARACTER_KEYS.slice(1),
);
const GROUP_READ_KEYS = toNonEmptyKeyTuple(
  GROUP_CHAT_KEYS[0],
  ...GROUP_CHAT_KEYS.slice(1),
);
const CHAT_READ_KEYS: [keyof ChatFields, ...(keyof ChatFields)[]] = [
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
const MAX_CACHED_CHARACTER_SNAPSHOTS = 2;
const MAX_CACHED_CHAT_SNAPSHOTS = 4;

let cachedLegacySnapshot: Partial<Database> | null = null;
let legacySnapshotGeneration = 0;
let activeLegacySnapshotLoads = 0;
const inFlightLegacySnapshot = new InFlightGroup<
  "snapshot",
  Partial<Database> | null
>();

const cachedCharacterSnapshots = new Map<string, LegacyCharacter>();
const dirtyCharacterMessageChats = new Map<string, Set<string>>();
const dirtyCharacterMetaChats = new Map<string, Set<string>>();
let characterCacheGeneration = 0;
let activeCharacterCacheLoads = 0;
const inFlightCharacterSnapshots = new InFlightGroup<
  string,
  LegacyCharacter | null
>();

const cachedChatSnapshots = new Map<string, DomainChatSnapshot>();
let chatCacheGeneration = 0;
let activeChatCacheLoads = 0;
const inFlightChatSnapshots = new InFlightGroup<
  string,
  DomainChatSnapshot | null
>();

let cachedCharacterOrder: string[] | null = null;
let characterOrderGeneration = 0;
let activeCharacterOrderLoads = 0;
const inFlightCharacterOrder = new InFlightGroup<"order", string[]>();

let cachedChatOrder: { chaId: string; chatIds: string[] } | null = null;
let chatOrderGeneration = 0;
let activeChatOrderLoads = 0;
const inFlightChatOrder = new InFlightGroup<string, string[]>();

const LEGACY_CACHE_DOMAINS = [
  "character",
  "chat",
  "message",
  "branch",
  "lorebook",
  "plugin",
  "setting",
  "module",
  "preset",
  "persona",
] as const;

const CHARACTER_CACHE_DOMAINS = [
  "character",
  "chat",
  "message",
  "branch",
  "lorebook",
  "script",
] as const;

const CHAT_CACHE_DOMAINS = [
  "chat",
  "message",
  "branch",
  "lorebook",
] as const;

const CHARACTER_ORDER_DOMAINS = ["character"] as const;
const CHAT_ORDER_DOMAINS = ["character", "chat"] as const;

let legacyInvalidationUnsubscribers: Array<() => void> = [];
let characterCacheUnsubscribers: Array<() => void> = [];
let chatCacheUnsubscribers: Array<() => void> = [];
let characterOrderUnsubscribers: Array<() => void> = [];
let chatOrderUnsubscribers: Array<() => void> = [];

/**
 * Reads an entry from a bounded LRU map and promotes it to most-recently-used.
 * 제한된 LRU 맵에서 항목을 읽고 가장 최근에 사용된 위치로 올림.
 *
 * @param map - Target LRU map. 대상 LRU 맵.
 * @param key - Key to look up. 조회할 키.
 * @returns Cached value, or `undefined` on miss. 캐시된 값이며 없으면 `undefined`.
 */
function getLruEntry<K, V>(map: Map<K, V>, key: K): V | undefined {
  const value = map.get(key);
  if (value === undefined) return undefined;
  map.delete(key);
  map.set(key, value);
  return value;
}

/**
 * Inserts an entry into a bounded LRU map, evicting the oldest entry if full.
 * 제한된 LRU 맵에 항목을 저장하고 용량을 넘으면 가장 오래된 항목을 제거함.
 *
 * @param map - Target LRU map. 대상 LRU 맵.
 * @param key - Key to store. 저장할 키.
 * @param value - Value to store. 저장할 값.
 * @param maxSize - Maximum number of retained entries. 유지할 최대 항목 수.
 */
function setLruEntry<K, V>(
  map: Map<K, V>,
  key: K,
  value: V,
  maxSize: number,
): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > maxSize) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

/**
 * Unsubscribes all callbacks in an unsubscriber list and empties it.
 * 구독 해제 콜백 목록의 모든 콜백을 실행하고 목록을 비움.
 *
 * @param list - Mutable array of unsubscribe callbacks. 구독 해제 콜백 배열.
 */
function detachUnsubscribers(list: Array<() => void>): void {
  if (list.length === 0) return;
  for (const unsubscribe of list) {
    unsubscribe();
  }
  list.length = 0;
}

/**
 * Lazily subscribes legacy snapshot cache invalidation listeners so apps
 * without active plugins or legacy snapshot reads incur zero listener overhead
 * on SQL mutations.
 *
 * 활성 플러그인이나 레거시 스냅샷 조회가 없는 환경에서는 SQL 쓰기 시 리스너
 * 오버헤드가 발생하지 않도록 레거시 스냅샷 캐시 무효화 리스너를 지연 구독함.
 */
function ensureLegacyInvalidationListeners(): void {
  if (legacyInvalidationUnsubscribers.length > 0) return;
  legacyInvalidationUnsubscribers = LEGACY_CACHE_DOMAINS.map((domain) =>
    onStorageChanged(domain, invalidateFullDatabaseSnapshotCache),
  );
}

/**
 * Unsubscribes all active full-database legacy snapshot invalidation listeners.
 * 등록된 모든 전체 데이터베이스 레거시 스냅샷 무효화 리스너의 구독을 해제함.
 */
function detachLegacyInvalidationListeners(): void {
  detachUnsubscribers(legacyInvalidationUnsubscribers);
}

/**
 * Lazily subscribes invalidation listeners for the per-character snapshot cache.
 * Uses targeted per-chat dirty tracking when a single `chatId` is supplied on
 * `message` or `chat` mutations so inactive chats are never re-read from SQL.
 * 단일 캐릭터 스냅샷 캐시의 무효화 리스너를 지연 구독함. `message`나 `chat`
 * 변경 시 단일 `chatId`가 전달되면 해당 채팅만 갱신 대상으로 표시해 비활성
 * 채팅 전체를 SQL에서 다시 읽지 않도록 함.
 */
function ensureCharacterCacheListeners(): void {
  if (characterCacheUnsubscribers.length > 0) return;
  characterCacheUnsubscribers = CHARACTER_CACHE_DOMAINS.map((domain) =>
    onStorageChanged(domain, (changedKey) => {
      if (changedKey && (domain === "message" || domain === "chat")) {
        markCharacterChatDirty(changedKey, domain === "chat");
        return;
      }
      invalidateCharacterSnapshotCache();
    }),
  );
}

/**
 * Lazily subscribes invalidation listeners for the per-chat snapshot cache.
 * 단일 채팅 스냅샷 캐시의 무효화 리스너를 지연 구독함.
 */
function ensureChatCacheListeners(): void {
  if (chatCacheUnsubscribers.length > 0) return;
  chatCacheUnsubscribers = CHAT_CACHE_DOMAINS.map((domain) =>
    onStorageChanged(domain, (changedKey) => {
      if (changedKey && (domain === "message" || domain === "chat")) {
        invalidateSingleChatSnapshotCache(changedKey);
        return;
      }
      invalidateChatSnapshotCache();
    }),
  );
}

/**
 * Lazily subscribes invalidation listeners for the cached character ID order.
 * 캐시된 캐릭터 ID 순서의 무효화 리스너를 지연 구독함.
 */
function ensureCharacterOrderListeners(): void {
  if (characterOrderUnsubscribers.length > 0) return;
  characterOrderUnsubscribers = CHARACTER_ORDER_DOMAINS.map((domain) =>
    onStorageChanged(domain, invalidateCharacterOrderCache),
  );
}

/**
 * Lazily subscribes invalidation listeners for the cached chat ID order.
 * Skips invalidation on single-chat metadata updates (`chat.update`) since
 * updating a chat's fields never changes chat ordering.
 * 캐시된 채팅 ID 순서의 무효화 리스너를 지연 구독함. 단일 채팅 메타데이터
 * 갱신(`chat.update`)은 채팅 순서를 바꾸지 않으므로 무효화를 생략함.
 */
function ensureChatOrderListeners(): void {
  if (chatOrderUnsubscribers.length > 0) return;
  chatOrderUnsubscribers = CHAT_ORDER_DOMAINS.map((domain) =>
    onStorageChanged(domain, (changedKey) => {
      if (domain === "chat" && changedKey) return;
      invalidateChatOrderCache();
    }),
  );
}

/**
 * Marks one chat as dirty inside any cached character snapshot that owns it,
 * bumping `characterCacheGeneration` so guest-side caches immediately see a
 * revision mismatch without discarding unaffected chats.
 * 해당 채팅을 소유한 캐시 캐릭터 스냅샷에서 그 채팅만 갱신 대상으로 표시하고
 * `characterCacheGeneration`을 증가시켜, 무관한 채팅을 버리지 않고도 게스트
 * 캐시가 즉시 리비전 변경을 감지하도록 함.
 *
 * @param chatId - Mutated chat ID. 변경된 채팅 ID.
 * @param metaDirty - Whether chat metadata fields also changed. 채팅 메타데이터도 변경되었는지 여부.
 */
function markCharacterChatDirty(chatId: string, metaDirty: boolean): void {
  characterCacheGeneration += 1;
  inFlightCharacterSnapshots.clear();
  for (const [chaId, cached] of cachedCharacterSnapshots) {
    if (!cached.chats.some((c) => c.id === chatId)) continue;
    const targetMap = metaDirty
      ? dirtyCharacterMetaChats
      : dirtyCharacterMessageChats;
    let set = targetMap.get(chaId);
    if (!set) {
      set = new Set<string>();
      targetMap.set(chaId, set);
    }
    set.add(chatId);
  }
}

/**
 * Invalidates only a single chat entry in the per-chat snapshot cache.
 * 단일 채팅 스냅샷 캐시에서 특정 채팅 항목 하나만 무효화함.
 *
 * @param chatId - Mutated chat ID. 변경된 채팅 ID.
 */
function invalidateSingleChatSnapshotCache(chatId: string): void {
  chatCacheGeneration += 1;
  cachedChatSnapshots.delete(chatId);
  inFlightChatSnapshots.clear();
  if (cachedChatSnapshots.size === 0 && activeChatCacheLoads === 0) {
    detachUnsubscribers(chatCacheUnsubscribers);
  }
}

/**
 * Clears the cached full-database legacy snapshot and detaches its listeners.
 * 캐시된 전체 데이터베이스 레거시 스냅샷을 비우고 리스너 구독을 해제함.
 */
function invalidateFullDatabaseSnapshotCache(): void {
  legacySnapshotGeneration += 1;
  const hadActiveState =
    cachedLegacySnapshot !== null || legacyInvalidationUnsubscribers.length > 0;
  cachedLegacySnapshot = null;
  inFlightLegacySnapshot.clear();
  detachLegacyInvalidationListeners();
  if (hadActiveState) {
    logger.debug("invalidating Legacy Snapshot cache");
  }
}

/**
 * Clears the bounded per-character snapshot cache and detaches its listeners.
 * 제한된 단일 캐릭터 스냅샷 캐시를 비우고 리스너 구독을 해제함.
 */
function invalidateCharacterSnapshotCache(): void {
  characterCacheGeneration += 1;
  cachedCharacterSnapshots.clear();
  dirtyCharacterMessageChats.clear();
  dirtyCharacterMetaChats.clear();
  inFlightCharacterSnapshots.clear();
  detachUnsubscribers(characterCacheUnsubscribers);
}

/**
 * Clears the bounded per-chat snapshot cache and detaches its listeners.
 * 제한된 단일 채팅 스냅샷 캐시를 비우고 리스너 구독을 해제함.
 */
function invalidateChatSnapshotCache(): void {
  chatCacheGeneration += 1;
  cachedChatSnapshots.clear();
  inFlightChatSnapshots.clear();
  detachUnsubscribers(chatCacheUnsubscribers);
}

/**
 * Clears the cached character ID order and detaches its listeners.
 * 캐시된 캐릭터 ID 순서를 비우고 리스너 구독을 해제함.
 */
function invalidateCharacterOrderCache(): void {
  characterOrderGeneration += 1;
  cachedCharacterOrder = null;
  inFlightCharacterOrder.clear();
  detachUnsubscribers(characterOrderUnsubscribers);
}

/**
 * Clears the cached chat ID order and detaches its listeners.
 * 캐시된 채팅 ID 순서를 비우고 리스너 구독을 해제함.
 */
function invalidateChatOrderCache(): void {
  chatOrderGeneration += 1;
  cachedChatOrder = null;
  inFlightChatOrder.clear();
  detachUnsubscribers(chatOrderUnsubscribers);
}

/**
 * Clears all cached legacy snapshots and order indices used by Plugin V3 APIs
 * and detaches invalidation listeners until the next read.
 * 플러그인 V3 API가 사용하는 모든 레거시 스냅샷 및 순서 캐시를 비우고,
 * 다음 조회가 발생할 때까지 무효화 리스너 구독을 해제함.
 */
export function invalidateLegacySnapshotCache(): void {
  invalidateFullDatabaseSnapshotCache();
  invalidateCharacterSnapshotCache();
  invalidateChatSnapshotCache();
  invalidateCharacterOrderCache();
  invalidateChatOrderCache();
}

/**
 * Loads the full legacy database snapshot in a single `exportSnapshot()` RPC
 * with in-flight deduplication and automatic invalidation on storage writes.
 *
 * Plugin V3 legacy objects are exempt from the 4GB RAM lazy-loading limit, so
 * fetching the aggregate snapshot in one RPC avoids thousands of N+1 calls.
 * 단일 `exportSnapshot()` RPC로 전체 레거시 데이터베이스 스냅샷을 불러오며,
 * 동시 호출 병합과 저장소 변경 시 자동 무효화를 수행함. 플러그인 V3 레거시
 * 객체는 4GB RAM 지연 로딩 예외 대상이므로 한 번의 RPC로 수천 건의 N+1 호출을
 * 제거함.
 *
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스.
 * @returns Cached legacy database snapshot, or null if uninitialized. 캐시된 레거시 데이터베이스 스냅샷 또는 미초기화 시 null.
 */
export async function loadLegacyDatabaseSnapshot(
  storage?: ISqlStorage,
): Promise<Partial<Database> | null> {
  logger.debug("loading Legacy Database Snapshot....");
  if (cachedLegacySnapshot) return cachedLegacySnapshot;

  ensureLegacyInvalidationListeners();
  const capturedGeneration = legacySnapshotGeneration;
  activeLegacySnapshotLoads += 1;

  try {
    return await inFlightLegacySnapshot.run("snapshot", async () => {
      const sql = storage ?? (await getSqlStorage());
      const result = await sql.exportSnapshot();
      const db = result?.database ?? null;
      if (db && capturedGeneration === legacySnapshotGeneration) {
        cachedLegacySnapshot = db;
      }
      return db;
    });
  } finally {
    activeLegacySnapshotLoads -= 1;
    if (!hasCachedLegacySnapshot() && activeLegacySnapshotLoads === 0) {
      detachLegacyInvalidationListeners();
    }
  }
}

/**
 * Reports whether a legacy database snapshot is currently cached.
 * 현재 레거시 데이터베이스 스냅샷이 캐시되어 있는지 보고함.
 *
 * @returns `true` when a snapshot is cached. 스냅샷이 캐시되어 있으면 `true`.
 */
function hasCachedLegacySnapshot(): boolean {
  return cachedLegacySnapshot !== null;
}

/**
 * Loads every character (with full chats and messages) in legacy format using a
 * single `exportSnapshot()` RPC instead of N+1 per-character/per-chat calls.
 * 캐릭터·채팅별 N+1 호출 대신 단일 `exportSnapshot()` RPC로 모든 캐릭터(채팅·
 * 메시지 포함)를 레거시 형식으로 불러옴.
 *
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스.
 * @returns Cloned legacy character array. 복제된 레거시 캐릭터 배열.
 */
export async function loadAllCharacterSnapshots(
  storage?: ISqlStorage,
): Promise<LegacyCharacter[]> {
  logger.debug("loading All Character Snapshots....");
  const db = await loadLegacyDatabaseSnapshot(storage);
  if (db && Array.isArray(db.characters)) {
    return structuredClone(db.characters);
  }
  return [];
}

/**
 * Loads every plugin record (with scripts) in legacy format using the shared
 * single-RPC `exportSnapshot()` cache.
 * 공유 단일 RPC `exportSnapshot()` 캐시를 사용해 모든 플러그인(스크립트 포함)을
 * 레거시 형식으로 불러옴.
 *
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스.
 * @returns Cloned legacy plugin array, or null when snapshot is unavailable. 복제된 레거시 플러그인 배열이거나, 스냅샷이 없으면 null.
 */
export async function loadAllPluginSnapshots(
  storage?: ISqlStorage,
): Promise<RisuPlugin[] | null> {
  logger.debug("loading All Plugin Snapshots....");
  const db = await loadLegacyDatabaseSnapshot(storage);
  if (db && Array.isArray(db.plugins)) {
    return structuredClone(db.plugins);
  }
  return null;
}

export type SnapshotTarget = number | string;

/**
 * Returns the ordered list of character IDs from SQL storage, reusing a
 * lightweight cache that invalidates synchronously on character mutations.
 * SQL 저장소에서 정렬된 캐릭터 ID 목록을 반환하며, 캐릭터 변경 시 동기적으로
 * 무효화되는 경량 캐시를 재사용함.
 *
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스.
 * @returns Ordered character ID list. 정렬된 캐릭터 ID 목록.
 */
export async function getCachedCharacterOrder(
  storage?: ISqlStorage,
): Promise<readonly string[]> {
  if (storage) {
    const total = await storage.character.count();
    if (total === 0) return [];
    const rows = await storage.character.list({ offset: 0, limit: total });
    return rows.map((row) => row.chaId);
  }
  if (cachedCharacterOrder !== null) return cachedCharacterOrder;

  ensureCharacterOrderListeners();
  const capturedGeneration = characterOrderGeneration;
  activeCharacterOrderLoads += 1;

  try {
    return await inFlightCharacterOrder.run("order", async () => {
      const sql = await getSqlStorage();
      const total = await sql.character.count();
      if (total === 0) {
        if (capturedGeneration === characterOrderGeneration) {
          cachedCharacterOrder = [];
        }
        return [];
      }
      const rows = await sql.character.list({ offset: 0, limit: total });
      const ids = rows.map((row) => row.chaId);
      if (capturedGeneration === characterOrderGeneration) {
        cachedCharacterOrder = ids;
      }
      return ids;
    });
  } finally {
    activeCharacterOrderLoads -= 1;
    if (cachedCharacterOrder === null && activeCharacterOrderLoads === 0) {
      detachUnsubscribers(characterOrderUnsubscribers);
    }
  }
}

/**
 * Returns the ordered list of chat IDs for a character, reusing a single-entry
 * cache that invalidates synchronously on character or chat mutations.
 * 캐릭터의 정렬된 채팅 ID 목록을 반환하며, 캐릭터나 채팅 변경 시 동기적으로
 * 무효화되는 단일 항목 캐시를 재사용함.
 *
 * @param chaId - Owning character ID. 소유 캐릭터 ID.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스.
 * @returns Ordered chat ID list. 정렬된 채팅 ID 목록.
 */
export async function getCachedChatOrder(
  chaId: string,
  storage?: ISqlStorage,
): Promise<readonly string[]> {
  if (storage) {
    const rows = await storage.chat.list(chaId);
    return rows.map((row) => row.id);
  }
  if (cachedChatOrder && cachedChatOrder.chaId === chaId) {
    return cachedChatOrder.chatIds;
  }

  ensureChatOrderListeners();
  const capturedGeneration = chatOrderGeneration;
  activeChatOrderLoads += 1;

  try {
    return await inFlightChatOrder.run(chaId, async () => {
      const sql = await getSqlStorage();
      const rows = await sql.chat.list(chaId);
      const chatIds = rows.map((row) => row.id);
      if (capturedGeneration === chatOrderGeneration) {
        cachedChatOrder = { chaId, chatIds };
      }
      return chatIds;
    });
  } finally {
    activeChatOrderLoads -= 1;
    if (cachedChatOrder === null && activeChatOrderLoads === 0) {
      detachUnsubscribers(chatOrderUnsubscribers);
    }
  }
}

export async function resolveCharacterId(
  target: SnapshotTarget,
  sql: ISqlStorage,
  useCache = false,
): Promise<string | null> {
  logger.debug("resolving Character ID: {target}", { target });
  if (typeof target === "string") return target || null;
  if (target < 0) return null;
  if (useCache) {
    const order = await getCachedCharacterOrder();
    return order[target] ?? null;
  }
  const rows = await sql.character.list({ offset: target, limit: 1 });
  return rows[0]?.chaId ?? null;
}

export async function resolveChatId(
  character: SnapshotTarget,
  chat: SnapshotTarget,
  sql: ISqlStorage,
  useCache = false,
): Promise<string | null> {
  logger.debug("resolving Chat ID: {character}/{chat}", { character, chat });
  if (typeof chat === "string") return chat || null;
  if (chat < 0) return null;
  const chaId = await resolveCharacterId(character, sql, useCache);
  if (!chaId) return null;
  if (useCache) {
    const order = await getCachedChatOrder(chaId);
    return order[chat] ?? null;
  }
  const rows = await sql.chat.list(chaId, { offset: chat, limit: 1 });
  return rows[0]?.id ?? null;
}

/**
 * Loads a single chat snapshot from storage, optionally reusing the bounded
 * per-chat cache when no explicit storage override is provided.
 * 저장소에서 단일 채팅 스냅샷을 불러오며, 명시적 저장소 인자가 없을 때
 * 제한된 단일 채팅 캐시를 재사용함.
 *
 * @param character - Character index or `chaId`. 캐릭터 인덱스 또는 `chaId`.
 * @param chat - Chat index or `chatId`. 채팅 인덱스 또는 `chatId`.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스.
 * @returns Cached or freshly loaded chat snapshot, or `null`. 캐시되거나 새로 불러온 채팅 스냅샷이며 없으면 `null`.
 */
async function loadChatSnapshotInternal(
  character: SnapshotTarget,
  chat: SnapshotTarget,
  storage?: ISqlStorage,
): Promise<DomainChatSnapshot | null> {
  logger.debug("loading Chat Snapshot....");
  const sql = storage ?? (await getSqlStorage());
  const useCache = !storage;
  const chatId = await resolveChatId(character, chat, sql, useCache);
  if (!chatId) {
    logger.debug("Chat not found: {character}/{chat}", { character, chat });
    return null;
  }
  if (useCache) {
    const cached = getLruEntry(cachedChatSnapshots, chatId);
    if (cached) return cached;
  }
  const load = async (): Promise<DomainChatSnapshot | null> => {
    try {
      const [fields, messages] = await Promise.all([
        sql.chat.read(chatId, ...CHAT_READ_KEYS),
        sql.message.list(chatId, { mode: "full" }),
      ]);
      return { ...fields, message: messages };
    } catch (error) {
      logger.error("Failed to load Chat Snapshot: {error}", { error });
      return null;
    }
  };
  if (!useCache) {
    return await load();
  }
  ensureChatCacheListeners();
  const capturedGeneration = chatCacheGeneration;
  activeChatCacheLoads += 1;
  try {
    const result = await inFlightChatSnapshots.run(chatId, load);
    if (result && capturedGeneration === chatCacheGeneration) {
      setLruEntry(
        cachedChatSnapshots,
        chatId,
        result,
        MAX_CACHED_CHAT_SNAPSHOTS,
      );
    }
    return result;
  } finally {
    activeChatCacheLoads -= 1;
    if (cachedChatSnapshots.size === 0 && activeChatCacheLoads === 0) {
      detachUnsubscribers(chatCacheUnsubscribers);
    }
  }
}

/**
 * Loads a single chat from {@link ISqlStorage} as a cloned
 * {@link DomainChatSnapshot} for callers that may mutate the returned object.
 * 반환 객체를 수정할 수 있는 호출자를 위해 {@link ISqlStorage}에서 단일 채팅을
 * 복제된 {@link DomainChatSnapshot}으로 불러옴.
 *
 * @param character - Character index or `chaId`. 캐릭터 인덱스 또는 `chaId`.
 * @param chat - Chat index or `chatId`. 채팅 인덱스 또는 `chatId`.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스.
 */
export async function loadChatSnapshot(
  character: SnapshotTarget,
  chat: SnapshotTarget,
  storage?: ISqlStorage,
): Promise<DomainChatSnapshot | null> {
  const result = await loadChatSnapshotInternal(character, chat, storage);
  return result ? structuredClone(result) : null;
}

/**
 * Loads a single chat in legacy Plugin V3 format without redundant host-side
 * deep cloning (safe for iframe `postMessage` serialization). Reuses an
 * already-cached character snapshot directly when available.
 * 호스트 측 중복 깊은 복제 없이 레거시 Plugin V3 형식으로 단일 채팅을 불러옴
 * (iframe `postMessage` 직렬화 전용). 이미 캐시된 캐릭터 스냅샷이 있으면
 * 해당 채팅을 직접 재사용함.
 *
 * @param character - Character index or `chaId`. 캐릭터 인덱스 또는 `chaId`.
 * @param chat - Chat index or `chatId`. 채팅 인덱스 또는 `chatId`.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스.
 * @returns Read-only legacy chat, or `null`. 읽기 전용 레거시 채팅이며 없으면 `null`.
 */
/**
 * Reports whether a cached character snapshot has any pending dirty chats.
 * 캐시된 캐릭터 스냅샷에 갱신이 필요한 채팅이 남아 있는지 확인함.
 *
 * @param chaId - Character ID to check. 확인할 캐릭터 ID.
 * @returns `true` if any chat in this character needs refresh. 갱신이 필요한 채팅이 있으면 `true`.
 */
function hasDirtyCharacterChats(chaId: string): boolean {
  const dirtyMessages = dirtyCharacterMessageChats.get(chaId);
  if (dirtyMessages && dirtyMessages.size > 0) return true;
  const dirtyMeta = dirtyCharacterMetaChats.get(chaId);
  return Boolean(dirtyMeta && dirtyMeta.size > 0);
}

/**
 * Refreshes only the dirty chat(s) of a cached character snapshot from SQL
 * storage without re-reading unaffected chats.
 * 영향받지 않은 채팅은 다시 읽지 않고, 캐시된 캐릭터 스냅샷에서 변경된 채팅만
 * SQL 저장소로부터 갱신함.
 *
 * @param sql - SQL storage instance. SQL 저장소 인스턴스.
 * @param chaId - Target character ID. 대상 캐릭터 ID.
 * @param cached - Existing cached legacy character. 기존 캐시된 레거시 캐릭터.
 * @returns Updated legacy character. 갱신된 레거시 캐릭터.
 */
async function refreshDirtyChatsForCharacter(
  sql: ISqlStorage,
  chaId: string,
  cached: LegacyCharacter,
): Promise<LegacyCharacter> {
  const dirtyMessages = dirtyCharacterMessageChats.get(chaId);
  const dirtyMeta = dirtyCharacterMetaChats.get(chaId);
  const dirtyIds = new Set<string>();
  if (dirtyMessages) {
    for (const id of dirtyMessages) dirtyIds.add(id);
  }
  if (dirtyMeta) {
    for (const id of dirtyMeta) dirtyIds.add(id);
  }
  if (dirtyIds.size === 0) return cached;

  const updatedById = new Map<string, LegacyChat>();
  await Promise.all(
    Array.from(dirtyIds).map(async (chatId) => {
      const existingChat = cached.chats.find((c) => c.id === chatId);
      if (!existingChat) return;
      const needsMeta = Boolean(dirtyMeta?.has(chatId));
      const needsMessages = Boolean(dirtyMessages?.has(chatId));
      if (needsMeta) {
        const [fields, messages] = await Promise.all([
          sql.chat.read(chatId, ...CHAT_READ_KEYS),
          needsMessages
            ? sql.message.list(chatId, { mode: "full" })
            : Promise.resolve(null),
        ]);
        const nextMessages = messages ?? existingChat.message;
        updatedById.set(chatId, buildLegacyChat(fields, nextMessages));
      } else if (needsMessages) {
        const messages = await sql.message.list(chatId, { mode: "full" });
        updatedById.set(chatId, {
          ...existingChat,
          message: messages.map(buildLegacyMessage),
        });
      }
    }),
  );

  if (updatedById.size === 0) return cached;
  const nextChats = cached.chats.map((chat) =>
    chat.id ? (updatedById.get(chat.id) ?? chat) : chat,
  );
  return { ...cached, chats: nextChats };
}

/**
 * Cache metadata used by the Plugin V3 iframe bridge to avoid re-serializing
 * unchanged character snapshots across `postMessage`.
 * Plugin V3 iframe 브리지가 변경되지 않은 캐릭터 스냅샷을 `postMessage`로
 * 반복 직렬화하지 않도록 사용하는 캐시 메타데이터.
 */
export interface CharacterSnapshotCacheMeta {
  chaId: string;
  snapshotKey: string;
  chatPage: number;
}

/**
 * Cache metadata used by the Plugin V3 iframe bridge to avoid re-serializing
 * unchanged chat snapshots across `postMessage`.
 * Plugin V3 iframe 브리지가 변경되지 않은 채팅 스냅샷을 `postMessage`로
 * 반복 직렬화하지 않도록 사용하는 캐시 메타데이터.
 */
export interface ChatSnapshotCacheMeta {
  snapshotKey: string;
  charSnapshotKey?: string;
  chatIndex?: number;
}

/**
 * Returns cache revision metadata for a target character if it is already
 * cached cleanly on the host (zero SQL queries, zero cloning).
 * 대상 캐릭터가 호스트에 최신 상태로 캐시되어 있으면 캐시 리비전 메타데이터를
 * 반환함(SQL 조회 0회, 복제 0회).
 *
 * @param target - Character index or `chaId`. 캐릭터 인덱스 또는 `chaId`.
 * @returns Cache metadata when cleanly cached, or `null`. 최신 캐시 상태면 메타데이터, 아니면 `null`.
 */
export async function getCharacterSnapshotCacheMeta(
  target: SnapshotTarget,
): Promise<CharacterSnapshotCacheMeta | null> {
  const sql = await getSqlStorage();
  const chaId = await resolveCharacterId(target, sql, true);
  if (!chaId) return null;
  if (hasDirtyCharacterChats(chaId)) return null;
  const cachedChar = getLruEntry(cachedCharacterSnapshots, chaId);
  if (!cachedChar) return null;
  const active = applyActiveChatPage(cachedChar);
  return {
    chaId,
    snapshotKey: `char:${chaId}:${characterCacheGeneration}`,
    chatPage: active.chatPage,
  };
}

/**
 * Returns cache revision metadata for a target chat if it is already cached
 * cleanly on the host (either inside a cached character or the per-chat cache).
 * 대상 채팅이 호스트에 최신 상태로 캐시되어 있으면(캐시된 캐릭터 내부 또는
 * 단일 채팅 캐시) 캐시 리비전 메타데이터를 반환함.
 *
 * @param character - Character index or `chaId`. 캐릭터 인덱스 또는 `chaId`.
 * @param chat - Chat index or `chatId`. 채팅 인덱스 또는 `chatId`.
 * @returns Cache metadata when cleanly cached, or `null`. 최신 캐시 상태면 메타데이터, 아니면 `null`.
 */
export async function getChatSnapshotCacheMeta(
  character: SnapshotTarget,
  chat: SnapshotTarget,
): Promise<ChatSnapshotCacheMeta | null> {
  const sql = await getSqlStorage();
  const chaId = await resolveCharacterId(character, sql, true);
  if (chaId && !hasDirtyCharacterChats(chaId)) {
    const cachedChar = getLruEntry(cachedCharacterSnapshots, chaId);
    if (cachedChar) {
      const chatIndex =
        typeof chat === "number"
          ? chat
          : cachedChar.chats.findIndex((c) => c.id === chat);
      const hit = chatIndex >= 0 ? cachedChar.chats[chatIndex] : undefined;
      if (hit?.id) {
        return {
          snapshotKey: `chat:${hit.id}:${characterCacheGeneration}`,
          charSnapshotKey: `char:${chaId}:${characterCacheGeneration}`,
          chatIndex,
        };
      }
    }
  }
  const chatId = await resolveChatId(character, chat, sql, true);
  if (!chatId) return null;
  if (!cachedChatSnapshots.has(chatId)) return null;
  return {
    snapshotKey: `chat:${chatId}:${chatCacheGeneration}`,
  };
}

export async function loadLegacyChatSnapshotReadOnly(
  character: SnapshotTarget,
  chat: SnapshotTarget,
  storage?: ISqlStorage,
): Promise<LegacyChat | null> {
  if (!storage) {
    const sql = await getSqlStorage();
    const chaId = await resolveCharacterId(character, sql, true);
    if (chaId && !hasDirtyCharacterChats(chaId)) {
      const cachedChar = getLruEntry(cachedCharacterSnapshots, chaId);
      if (cachedChar) {
        if (typeof chat === "number") {
          return chat >= 0 ? (cachedChar.chats[chat] ?? null) : null;
        }
        return cachedChar.chats.find((c) => c.id === chat) ?? null;
      }
    }
  }
  const snapshot = await loadChatSnapshotInternal(character, chat, storage);
  return snapshot ? buildLegacyChatSnapshot(snapshot) : null;
}

/**
 * Returns a character snapshot with `chatPage` aligned to the currently
 * selected chat room without deep cloning.
 * 깊은 복제 없이 `chatPage`를 현재 선택된 채팅방에 맞춘 캐릭터 스냅샷을 반환함.
 *
 * @param value - Cached or freshly loaded legacy character. 캐시되거나 새로 불러온 레거시 캐릭터.
 * @returns Legacy character with up-to-date `chatPage`. 최신 `chatPage`가 반영된 레거시 캐릭터.
 */
function applyActiveChatPage(value: LegacyCharacter): LegacyCharacter {
  if (value.chaId !== activeSelection.chaId || !activeSelection.chatId) {
    return value;
  }
  const idx = value.chats.findIndex((c) => c.id === activeSelection.chatId);
  const nextPage = idx >= 0 ? idx : 0;
  if (value.chatPage === nextPage) return value;
  return { ...value, chatPage: nextPage };
}

/**
 * Looks up a character in the cached aggregate snapshot without cloning.
 * 복제 없이 캐시된 통합 스냅샷에서 캐릭터를 찾음.
 *
 * @param target - Character index or `chaId`. 캐릭터 인덱스이거나 `chaId`.
 * @returns Cached character, `null` when the cache is present but has no
 * hit, or `undefined` when no cache is present. 캐시된 캐릭터이거나, 캐시는
 * 있지만 일치 항목이 없으면 `null`, 캐시가 없으면 `undefined`.
 */
function cachedCharacterSnapshot(
  target: SnapshotTarget,
): LegacyCharacter | null | undefined {
  if (!cachedLegacySnapshot) return undefined;
  const chars = cachedLegacySnapshot.characters;
  if (!chars) {
    logger.error("cachedLegacySnapshot.characters is null or undefined");
    return null;
  }
  const hit =
    typeof target === "number"
      ? chars[target]
      : chars.find((c) => c.chaId === target);
  return hit ?? null;
}

/**
 * Loads one character with all of its chats and messages from storage.
 * 저장소에서 하나의 캐릭터와 모든 채팅·메시지를 불러옴.
 *
 * @param sql - SQL storage instance. SQL 저장소 인스턴스.
 * @param chaId - Target character ID. 대상 캐릭터 ID.
 * @returns Legacy character, or `null` on failure. 레거시 캐릭터이거나,
 * 실패하면 `null`.
 */
async function loadCharacterFromStorage(
  sql: ISqlStorage,
  chaId: string,
): Promise<LegacyCharacter | null> {
  try {
    const [record, chatRows, chatFolders] = await Promise.all([
      sql.character
        .read(chaId, ...CHARACTER_READ_KEYS)
        .then((fields) => ({ kind: "character" as const, fields }))
        .catch(async () => ({
          kind: "group" as const,
          fields: await sql.group.read(chaId, ...GROUP_READ_KEYS),
        })),
      sql.chat.list(chaId),
      sql.chat.folder.list(chaId),
    ]);
    const chatIds = chatRows.map((row) => row.id);
    if (chatIds.length === 0) {
      return record.kind === "group"
        ? buildLegacyGroup(record.fields, [], chatFolders, 0)
        : buildLegacyCharacter(record.fields, [], chatFolders, 0);
    }
    const [chatList, messageList] = await Promise.all([
      sql.chat.readMany(chatIds, CHAT_READ_KEYS),
      sql.message.listMany(chatIds, { mode: "full" }),
    ]);
    const byId = new Map(chatList.map((chat) => [chat.id, chat]));
    const legacyChats = chatIds.flatMap((id) => {
      const chat = byId.get(id);
      if (!chat) return [];
      const messages = messageList[chat.id] ?? [];
      if (messages.length === 0) {
        logger.debug("Chat has no messages: {chatId}", { chatId: chat.id });
      }
      return buildLegacyChat(chat, messages);
    });
    return record.kind === "group"
      ? buildLegacyGroup(record.fields, legacyChats, chatFolders, 0)
      : buildLegacyCharacter(record.fields, legacyChats, chatFolders, 0);
  } catch (error) {
    logger.error("Failed to load Character Snapshot: {error}", { error });
    return null;
  }
}

/**
 * Loads a single character with all of its chats and messages as a read-only
 * {@link LegacyCharacter} for Plugin V3 `postMessage` boundaries, reusing a
 * bounded LRU cache and updating `chatPage` immediately on room switches.
 * Plugin V3 `postMessage` 경계용 읽기 전용 {@link LegacyCharacter}를 불러오며,
 * 제한된 LRU 캐시를 재사용하고 채팅방 전환 시 `chatPage`를 즉시 반영함.
 *
 * @param target - Character index or `chaId`. 캐릭터 인덱스 또는 `chaId`.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스.
 * @returns Read-only legacy character, or `null`. 읽기 전용 레거시 캐릭터이며 없으면 `null`.
 */
export async function loadCharacterSnapshotReadOnly(
  target: SnapshotTarget,
  storage?: ISqlStorage,
): Promise<LegacyCharacter | null> {
  logger.debug("loading Character Snapshot: {target}", { target });
  if (!storage) {
    const cachedFull = cachedCharacterSnapshot(target);
    if (cachedFull !== undefined) {
      return cachedFull ? applyActiveChatPage(cachedFull) : null;
    }
  }
  const sql = storage ?? (await getSqlStorage());
  const useCache = !storage;
  const chaId = await resolveCharacterId(target, sql, useCache);
  if (!chaId) {
    logger.debug("Character not found: {target}", { target });
    return null;
  }
  if (useCache) {
    const cachedChar = getLruEntry(cachedCharacterSnapshots, chaId);
    if (cachedChar && !hasDirtyCharacterChats(chaId)) {
      return applyActiveChatPage(cachedChar);
    }
  }
  const load = (): Promise<LegacyCharacter | null> => {
    if (useCache) {
      const cachedChar = cachedCharacterSnapshots.get(chaId);
      if (cachedChar && hasDirtyCharacterChats(chaId)) {
        return refreshDirtyChatsForCharacter(sql, chaId, cachedChar);
      }
    }
    return loadCharacterFromStorage(sql, chaId);
  };
  if (!useCache) {
    const result = await load();
    return result ? applyActiveChatPage(result) : null;
  }
  ensureCharacterCacheListeners();
  const capturedGeneration = characterCacheGeneration;
  activeCharacterCacheLoads += 1;
  try {
    const result = await inFlightCharacterSnapshots.run(chaId, load);
    if (result && capturedGeneration === characterCacheGeneration) {
      dirtyCharacterMessageChats.delete(chaId);
      dirtyCharacterMetaChats.delete(chaId);
      setLruEntry(
        cachedCharacterSnapshots,
        chaId,
        result,
        MAX_CACHED_CHARACTER_SNAPSHOTS,
      );
    }
    return result ? applyActiveChatPage(result) : null;
  } finally {
    activeCharacterCacheLoads -= 1;
    if (cachedCharacterSnapshots.size === 0 && activeCharacterCacheLoads === 0) {
      detachUnsubscribers(characterCacheUnsubscribers);
    }
  }
}

/**
 * Loads a single character with all of its chats and messages from
 * {@link ISqlStorage} as a cloned {@link LegacyCharacter} for callers that may
 * mutate the returned object.
 * 반환 객체를 수정할 수 있는 호출자를 위해 {@link ISqlStorage}에서 단일 캐릭터와
 * 모든 채팅·메시지를 복제된 {@link LegacyCharacter}로 불러옴.
 *
 * @param target - Character index or `chaId`. 캐릭터 인덱스 또는 `chaId`.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스.
 */
export async function loadCharacterSnapshot(
  target: SnapshotTarget,
  storage?: ISqlStorage,
): Promise<LegacyCharacter | null> {
  const result = await loadCharacterSnapshotReadOnly(target, storage);
  return result ? structuredClone(result) : null;
}

/**
 * Persists a legacy chat mutation back into {@link ISqlStorage}.
 *
 * @param characterId - Owning character ID.
 * @param chatId - Target chat identifier.
 * @param legacy - Legacy chat payload from Plugin V3.
 * @param storage - Optional SQL storage instance.
 */
/**
 * Builds the update patch for a legacy chat.
 * 레거시 채팅의 업데이트 패치를 만듦.
 *
 * @param converted - Converted chat snapshot. 변환된 채팅 스냅샷.
 * @returns Chat update patch. 채팅 업데이트 패치.
 */
function buildChatPatch(converted: DomainChatSnapshot): ChatUpdate {
  return {
    note: converted.note,
    name: converted.name,
    localLore: converted.localLore,
    sdData: converted.sdData,
    supaMemoryData: converted.supaMemoryData,
    hypaV2Data: converted.hypaV2Data,
    lastMemory: converted.lastMemory,
    suggestMessages: converted.suggestMessages,
    isStreaming: converted.isStreaming,
    activeStreamingDisplayOptimizationMode:
      converted.activeStreamingDisplayOptimizationMode,
    scriptstate: converted.scriptstate,
    modules: converted.modules,
    bindedPersona: converted.bindedPersona,
    fmIndex: converted.fmIndex,
    hypaV3Data: converted.hypaV3Data,
    folderId: converted.folderId,
    bookmarks: converted.bookmarks,
    useLocallySetGlobalVariables: converted.useLocallySetGlobalVariables,
    GLGlobalVariables: converted.GLGlobalVariables,
    onboardingDone: converted.onboardingDone,
  };
}

/**
 * Reconciles stored messages with a converted chat snapshot.
 * 저장된 메시지를 변환된 채팅 스냅샷과 조정함.
 *
 * @param sql - SQL storage instance. SQL 저장소 인스턴스.
 * @param chatId - Target chat ID. 대상 채팅 ID.
 * @param current - Current chat snapshot, if any. 현재 채팅 스냅샷이 있으면 그 스냅샷.
 * @param converted - Converted chat snapshot. 변환된 채팅 스냅샷.
 */
async function syncChatMessages(
  sql: ISqlStorage,
  chatId: string,
  current: DomainChatSnapshot | null,
  converted: DomainChatSnapshot,
): Promise<void> {
  const existingMessages = current?.message ?? [];
  const nextIds = new Set<string>();
  for (const message of converted.message) {
    if (message.chatId) nextIds.add(message.chatId);
  }
  for (const oldMsg of existingMessages) {
    if (oldMsg.chatId && !nextIds.has(oldMsg.chatId)) {
      await sql.message.delete(chatId, oldMsg.chatId);
    }
  }
  for (let i = 0; i < converted.message.length; i++) {
    await sql.message.save(chatId, { ...converted.message[i], position: i });
  }
}

export async function saveChatSnapshot(
  characterId: string,
  chatId: string,
  legacy: LegacyChat,
  storage?: ISqlStorage,
): Promise<void> {
  logger.debug("saving Chat Snapshot: {characterId}/{chatId}", {
    characterId,
    chatId,
  });
  const sql = storage ?? (await getSqlStorage());
  const current = await loadChatSnapshot(characterId, chatId, sql);
  const converted = fromLegacyChat(legacy, current ?? undefined);

  await sql.chat.update(chatId, buildChatPatch(converted));
  await syncChatMessages(sql, chatId, current, converted);
}

/**
 * Persists a legacy character mutation back into {@link ISqlStorage}.
 *
 * @param chaId - Target character identifier.
 * @param value - Legacy character payload from Plugin V3.
 * @param storage - Optional SQL storage instance.
 */
/**
 * Builds the update patch for a legacy group character.
 * 레거시 그룹 캐릭터의 업데이트 패치를 만듦.
 *
 * @param value - Legacy group character. 레거시 그룹 캐릭터.
 * @returns Group update patch. 그룹 업데이트 패치.
 */
function buildGroupCharacterPatch(value: LegacyGroup): GroupChatUpdate {
  return {
      name: value.name,
      image: value.image,
      firstMessage: value.firstMessage,
      viewScreen: value.viewScreen,
      characters: value.characters,
      characterTalks: value.characterTalks,
      characterActive: value.characterActive,
      globalLore: value.globalLore,
      autoMode: value.autoMode,
      useCharacterLore: value.useCharacterLore,
      emotionImages: value.emotionImages,
      customscript: value.customscript,
      alternateGreetings: value.alternateGreetings,
      creatorNotes: value.creatorNotes,
      removedQuotes: value.removedQuotes,
      firstMsgIndex: value.firstMsgIndex,
      loreSettings: value.loreSettings,
      supaMemory: value.supaMemory,
      ttsMode: value.ttsMode,
      suggestMessages: value.suggestMessages,
      orderByOrder: value.orderByOrder,
      backgroundHTML: value.backgroundHTML,
      reloadKeys: value.reloadKeys,
      backgroundCSS: value.backgroundCSS,
      oneAtTime: value.oneAtTime,
      virtualscript: value.virtualscript,
      lorePlus: value.lorePlus,
      trashTime: value.trashTime,
      nickname: value.nickname,
      defaultVariables: value.defaultVariables,
      lowLevelAccess: value.lowLevelAccess,
      hideChatIcon: value.hideChatIcon,
      lastInteraction: value.lastInteraction,
  };
}

/**
 * Builds the first half of the update patch for a legacy character.
 * 레거시 캐릭터 업데이트 패치의 앞부분을 만듦.
 *
 * @param value - Legacy character. 레거시 캐릭터.
 * @returns Partial character update. 부분 캐릭터 업데이트.
 */
function buildCharacterPatchPrimary(value: character): CharacterUpdate {
  return {
    name: value.name,
    image: value.image,
    firstMessage: value.firstMessage,
    desc: value.desc,
    notes: value.notes,
    viewScreen: value.viewScreen,
    bias: value.bias,
    emotionImages: value.emotionImages,
    globalLore: value.globalLore,
    sdData: value.sdData,
    newGenData: value.newGenData,
    customscript: value.customscript,
    triggerscript: value.triggerscript,
    utilityBot: value.utilityBot,
    exampleMessage: value.exampleMessage,
    removedQuotes: value.removedQuotes,
    creatorNotes: value.creatorNotes,
    systemPrompt: value.systemPrompt,
    postHistoryInstructions: value.postHistoryInstructions,
    alternateGreetings: value.alternateGreetings,
    tags: value.tags,
    creator: value.creator,
    characterVersion: value.characterVersion,
    personality: value.personality,
    scenario: value.scenario,
    firstMsgIndex: value.firstMsgIndex,
    loreSettings: value.loreSettings,
    loreExt: value.loreExt,
    additionalData: value.additionalData,
    ttsMode: value.ttsMode,
    ttsSpeech: value.ttsSpeech,
    voicevoxConfig: value.voicevoxConfig,
    naittsConfig: value.naittsConfig,
    gptSoVitsConfig: value.gptSoVitsConfig,
    fishSpeechConfig: value.fishSpeechConfig,
    supaMemory: value.supaMemory,
    additionalAssets: value.additionalAssets,
    ttsReadOnlyQuoted: value.ttsReadOnlyQuoted,
    replaceGlobalNote: value.replaceGlobalNote,
  };
}

/**
 * Builds the second half of the update patch for a legacy character.
 * 레거시 캐릭터 업데이트 패치의 뒷부분을 만듦.
 *
 * @param value - Legacy character. 레거시 캐릭터.
 * @returns Partial character update. 부분 캐릭터 업데이트.
 */
function buildCharacterPatchSecondary(value: character): CharacterUpdate {
  return {
    backgroundHTML: value.backgroundHTML,
    reloadKeys: value.reloadKeys,
    backgroundCSS: value.backgroundCSS,
    license: value.license,
    private: value.private,
    additionalText: value.additionalText,
    oaiVoice: value.oaiVoice,
    oaiTTSConfig: value.oaiTTSConfig,
    virtualscript: value.virtualscript,
    scriptstate: value.scriptstate,
    depth_prompt: value.depth_prompt,
    extentions: value.extentions,
    largePortrait: value.largePortrait,
    lorePlus: value.lorePlus,
    inlayViewScreen: value.inlayViewScreen,
    hfTTS: value.hfTTS,
    vits: value.vits,
    realmId: value.realmId,
    imported: value.imported,
    trashTime: value.trashTime,
    nickname: value.nickname,
    source: value.source,
    group_only_greetings: value.group_only_greetings,
    creation_date: value.creation_date,
    modification_date: value.modification_date,
    ccAssets: value.ccAssets,
    defaultVariables: value.defaultVariables,
    onboarding: value.onboarding,
    lowLevelAccess: value.lowLevelAccess,
    hideChatIcon: value.hideChatIcon,
    lastInteraction: value.lastInteraction,
    translatorNote: value.translatorNote,
    doNotChangeSeperateModels: value.doNotChangeSeperateModels,
    escapeOutput: value.escapeOutput,
    prebuiltAssetCommand: value.prebuiltAssetCommand,
    prebuiltAssetStyle: value.prebuiltAssetStyle,
    prebuiltAssetExclude: value.prebuiltAssetExclude,
    modules: value.modules,
    moduleNamespace: value.moduleNamespace,
    customModuleToggle: value.customModuleToggle,
  };
}

/**
 * Persists every chat of a legacy character that carries an ID.
 * ID를 가진 레거시 캐릭터의 모든 채팅을 저장함.
 *
 * @param chaId - Owning character ID. 소유 캐릭터 ID.
 * @param chats - Legacy chats to persist. 저장할 레거시 채팅들.
 * @param sql - SQL storage instance. SQL 저장소 인스턴스.
 */
async function saveCharacterChats(
  chaId: string,
  chats: readonly LegacyChat[],
  sql: ISqlStorage,
): Promise<void> {
  for (const chat of chats) {
    if (chat.id) {
      await saveChatSnapshot(chaId, chat.id, chat, sql);
    }
  }
}

export async function saveCharacterSnapshot(
  chaId: string,
  value: LegacyCharacter,
  storage?: ISqlStorage,
): Promise<void> {
  logger.debug("saving Character Snapshot: {chaId}", { chaId });
  const sql = storage ?? (await getSqlStorage());
  if (value.type === "group") {
    await sql.group.update(chaId, buildGroupCharacterPatch(value));
    await saveCharacterChats(chaId, value.chats, sql);
    return;
  }
  const patch: CharacterUpdate = {
    ...buildCharacterPatchPrimary(value),
    ...buildCharacterPatchSecondary(value),
  };
  await sql.character.update(chaId, patch);
  await saveCharacterChats(chaId, value.chats, sql);
}

/**
 * Creates a new character and all of its chats/messages in {@link ISqlStorage}
 * from a legacy character object (used at card-import and duplication boundaries).
 *
 * @param value - Legacy character payload to persist as a new character.
 * @param storage - Optional SQL storage instance.
 * @returns The newly created character's `chaId`.
 */
export async function createCharacterFromLegacy(
  value: LegacyCharacter,
  storage?: ISqlStorage,
): Promise<string> {
  const sql = storage ?? (await getSqlStorage());
  logger.debug("creating Character From Plugin: {value}", { value });

  const created =
    value.type === "group"
      ? await sql.group.create(value.name || "New Group")
      : await sql.character.create(value.name || "New Character");
  const chaId = created.id;

  const withoutChats: LegacyCharacter = { ...value, chaId, chats: [] };
  await saveCharacterSnapshot(chaId, withoutChats, sql);
  for (const chat of value.chats) {
    const createdChat = await sql.chat.create(chaId, chat.name || "New Chat");
    await saveChatSnapshot(
      chaId,
      createdChat.id,
      { ...chat, id: createdChat.id },
      sql,
    );
  }

  return chaId;
}

/**
 * Persists a batch of legacy character snapshots via {@link saveCharacterSnapshot}.
 *
 * @param characters - Legacy character array to persist.
 * @param storage - Optional SQL storage instance.
 */
export async function saveAllCharacterSnapshots(
  characters: readonly LegacyCharacter[],
  storage?: ISqlStorage,
): Promise<void> {
  logger.debug("saving Characters From Plugin: {characters}", { characters });
  const sql = storage ?? (await getSqlStorage());
  for (const char of characters) {
    if (char.chaId) {
      await saveCharacterSnapshot(char.chaId, char, sql);
    } else {
      logger.warn("Character has no chaId, ignoring: {name}", {
        name: char.name,
      });
    }
  }
}
