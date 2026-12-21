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
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { onStorageChanged } from "src/ts/storage/sql/storageEvents.svelte";
import type { Database } from "@risuai/protocol/domain/legacy/database";
import type { RisuPlugin } from "@risuai/protocol/domain/legacy/plugin";
import {
  fromLegacyChat,
  toLegacyCharacter,
  toLegacyChat,
  toLegacyGroup,
  type DomainChatSnapshot,
  type LegacyCharacter,
} from "./legacyObjects";
import { getLogger } from "@logtape/logtape";

const logger = getLogger(["haejeok", "plugin"]);

/**
 * Converts a non-empty readonly key list into a non-empty tuple.
 * 비어 있지 않은 읽기 전용 키 목록을 비어 있지 않은 튜플로 변환합니다.
 *
 * @param first - First key. 첫 번째 키입니다.
 * @param rest - Remaining keys. 나머지 키들입니다.
 * @returns Non-empty tuple of the keys. 키들의 비어 있지 않은 튜플입니다.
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
let cachedLegacySnapshot: Partial<Database> | null = null;
let legacySnapshotGeneration = 0;
let activeLegacySnapshotLoads = 0;
const inFlightLegacySnapshot = new InFlightGroup<
  "snapshot",
  Partial<Database> | null
>();
const inFlightCharacterSnapshots = new InFlightGroup<
  string,
  LegacyCharacter | null
>();

const LEGACY_CACHE_DOMAINS = [
  "character",
  "chat",
  "message",
  "plugin",
  "setting",
  "module",
  "preset",
  "persona",
] as const;

let legacyInvalidationUnsubscribers: Array<() => void> = [];

/**
 * Lazily subscribes legacy snapshot cache invalidation listeners so apps
 * without active plugins or legacy snapshot reads incur zero listener overhead
 * on SQL mutations.
 *
 * 활성 플러그인이나 레거시 스냅샷 조회가 없는 환경에서는 SQL 쓰기 시 리스너
 * 오버헤드가 발생하지 않도록 레거시 스냅샷 캐시 무효화 리스너를 지연 구독합니다.
 */
function ensureLegacyInvalidationListeners(): void {
  if (legacyInvalidationUnsubscribers.length > 0) return;
  legacyInvalidationUnsubscribers = LEGACY_CACHE_DOMAINS.map((domain) =>
    onStorageChanged(domain, invalidateLegacySnapshotCache),
  );
}

/**
 * Unsubscribes all active legacy snapshot cache invalidation listeners.
 * 등록된 모든 레거시 스냅샷 캐시 무효화 리스너의 구독을 해제합니다.
 */
function detachLegacyInvalidationListeners(): void {
  if (legacyInvalidationUnsubscribers.length === 0) return;
  for (const unsubscribe of legacyInvalidationUnsubscribers) {
    unsubscribe();
  }
  legacyInvalidationUnsubscribers = [];
}

/**
 * Clears the cached legacy aggregate snapshot used by Plugin V3 APIs and
 * detaches invalidation listeners until the next legacy snapshot read.
 * 플러그인 V3 API가 사용하는 레거시 통합 스냅샷 캐시를 비우고, 다음 레거시
 * 스냅샷 조회가 발생할 때까지 무효화 리스너 구독을 해제합니다.
 */
export function invalidateLegacySnapshotCache(): void {
  legacySnapshotGeneration += 1;
  const hadActiveState =
    cachedLegacySnapshot !== null || legacyInvalidationUnsubscribers.length > 0;
  cachedLegacySnapshot = null;
  inFlightLegacySnapshot.clear();
  inFlightCharacterSnapshots.clear();
  detachLegacyInvalidationListeners();
  if (hadActiveState) {
    logger.debug("invalidating Legacy Snapshot cache");
  }
}

/**
 * Loads the full legacy database snapshot in a single `exportSnapshot()` RPC
 * with in-flight deduplication and automatic invalidation on storage writes.
 *
 * Plugin V3 legacy objects are exempt from the 4GB RAM lazy-loading limit, so
 * fetching the aggregate snapshot in one RPC avoids thousands of N+1 calls.
 * 단일 `exportSnapshot()` RPC로 전체 레거시 데이터베이스 스냅샷을 불러오며,
 * 동시 호출 병합과 저장소 변경 시 자동 무효화를 수행합니다. 플러그인 V3 레거시
 * 객체는 4GB RAM 지연 로딩 예외 대상이므로 한 번의 RPC로 수천 건의 N+1 호출을
 * 제거합니다.
 *
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 * @returns Cached legacy database snapshot, or null if uninitialized. 캐시된 레거시 데이터베이스 스냅샷 또는 미초기화 시 null입니다.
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
 * 현재 레거시 데이터베이스 스냅샷이 캐시되어 있는지 보고합니다.
 *
 * @returns `true` when a snapshot is cached. 스냅샷이 캐시되어 있으면 `true`입니다.
 */
function hasCachedLegacySnapshot(): boolean {
  return cachedLegacySnapshot !== null;
}

/**
 * Loads every character (with full chats and messages) in legacy format using a
 * single `exportSnapshot()` RPC instead of N+1 per-character/per-chat calls.
 * 캐릭터·채팅별 N+1 호출 대신 단일 `exportSnapshot()` RPC로 모든 캐릭터(채팅·
 * 메시지 포함)를 레거시 형식으로 불러옵니다.
 *
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 * @returns Cloned legacy character array. 복제된 레거시 캐릭터 배열입니다.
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
 * 레거시 형식으로 불러옵니다.
 *
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 * @returns Cloned legacy plugin array, or null when snapshot is unavailable. 복제된 레거시 플러그인 배열이거나, 스냅샷이 없으면 null입니다.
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

async function resolveCharacterId(
  target: SnapshotTarget,
  sql: ISqlStorage,
): Promise<string | null> {
  logger.debug("resolving Character ID: {target}", { target });
  if (typeof target === "string") return target || null;
  if (target < 0) return null;
  const rows = await sql.character.list({ offset: target, limit: 1 });
  return rows[0]?.chaId ?? null;
}

async function resolveChatId(
  character: SnapshotTarget,
  chat: SnapshotTarget,
  sql: ISqlStorage,
): Promise<string | null> {
  logger.debug("resolving Chat ID: {character}/{chat}", { character, chat });
  if (typeof chat === "string") return chat || null;
  if (chat < 0) return null;
  const chaId = await resolveCharacterId(character, sql);
  if (!chaId) return null;
  const rows = await sql.chat.list(chaId, { offset: chat, limit: 1 });
  return rows[0]?.id ?? null;
}

/**
 * Loads a single chat from {@link ISqlStorage} as a {@link DomainChatSnapshot}
 * for legacy Plugin V3 exposure.
 *
 * @param character - Character index or `chaId`.
 * @param chat - Chat index or `chatId`.
 * @param storage - Optional SQL storage instance.
 */
export async function loadChatSnapshot(
  character: SnapshotTarget,
  chat: SnapshotTarget,
  storage?: ISqlStorage,
): Promise<DomainChatSnapshot | null> {
  logger.debug("loading Chat Snapshot....");
  const sql = storage ?? (await getSqlStorage());
  const chatId = await resolveChatId(character, chat, sql);
  if (!chatId) {
    logger.debug("Chat not found: {character}/{chat}", { character, chat });
    return null;
  }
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
}

/**
 * Loads a single character with all of its chats and messages from
 * {@link ISqlStorage} and converts it to a {@link LegacyCharacter} for Plugin V3.
 *
 * @param target - Character index or `chaId`.
 * @param storage - Optional SQL storage instance.
 */
/**
 * Looks up a character in the cached aggregate snapshot.
 * 캐시된 통합 스냅샷에서 캐릭터를 찾습니다.
 *
 * @param target - Character index or `chaId`. 캐릭터 인덱스이거나 `chaId`입니다.
 * @returns Cached character, `null` when the cache is present but has no
 * hit, or `undefined` when no cache is present. 캐시된 캐릭터이거나, 캐시는
 * 있지만 일치 항목이 없으면 `null`, 캐시가 없으면 `undefined`입니다.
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
  return hit ? structuredClone(hit) : null;
}

/**
 * Loads one character with all of its chats and messages from storage.
 * 저장소에서 하나의 캐릭터와 모든 채팅·메시지를 불러옵니다.
 *
 * @param sql - SQL storage instance. SQL 저장소 인스턴스입니다.
 * @param chaId - Target character ID. 대상 캐릭터 ID입니다.
 * @returns Legacy character, or `null` on failure. 레거시 캐릭터이거나,
 * 실패하면 `null`입니다.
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
        ? toLegacyGroup(record.fields, [], chatFolders, 0)
        : toLegacyCharacter(record.fields, [], chatFolders, 0);
    }
    const [chatList, messageList] = await Promise.all([
      sql.chat.readMany(chatIds, CHAT_READ_KEYS),
      sql.message.listMany(chatIds, { mode: "full" }),
    ]);
    const legacyChats = chatList.map((chat) => {
      const messages = messageList[chat.id] ?? [];
      if (messages.length === 0) {
        logger.debug("Chat has no messages: {chatId}", { chatId: chat.id });
      }
      return toLegacyChat(chat, messages);
    });
    return record.kind === "group"
      ? toLegacyGroup(record.fields, legacyChats, chatFolders, 0)
      : toLegacyCharacter(record.fields, legacyChats, chatFolders, 0);
  } catch (error) {
    logger.error("Failed to load Character Snapshot: {error}", { error });
    return null;
  }
}

export async function loadCharacterSnapshot(
  target: SnapshotTarget,
  storage?: ISqlStorage,
): Promise<LegacyCharacter | null> {
  logger.debug("loading Character Snapshot: {target}", { target });
  const cached = cachedCharacterSnapshot(target);
  if (cached !== undefined) return cached;
  const sql = storage ?? (await getSqlStorage());
  const chaId = await resolveCharacterId(target, sql);
  if (!chaId) {
    logger.debug("Character not found: {target}", { target });
    return null;
  }
  const load = (): Promise<LegacyCharacter | null> =>
    loadCharacterFromStorage(sql, chaId);
  let result: LegacyCharacter | null;
  if (storage) {
    result = await load();
  } else {
    ensureLegacyInvalidationListeners();
    activeLegacySnapshotLoads += 1;
    try {
      result = await inFlightCharacterSnapshots.run(chaId, load);
    } finally {
      activeLegacySnapshotLoads -= 1;
      if (!hasCachedLegacySnapshot() && activeLegacySnapshotLoads === 0) {
        detachLegacyInvalidationListeners();
      }
    }
  }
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
 * 레거시 채팅의 업데이트 패치를 만듭니다.
 *
 * @param converted - Converted chat snapshot. 변환된 채팅 스냅샷입니다.
 * @returns Chat update patch. 채팅 업데이트 패치입니다.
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
 * 저장된 메시지를 변환된 채팅 스냅샷과 조정합니다.
 *
 * @param sql - SQL storage instance. SQL 저장소 인스턴스입니다.
 * @param chatId - Target chat ID. 대상 채팅 ID입니다.
 * @param current - Current chat snapshot, if any. 현재 채팅 스냅샷이 있으면 그 스냅샷입니다.
 * @param converted - Converted chat snapshot. 변환된 채팅 스냅샷입니다.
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
  legacy: LegacyChat | DomainChatSnapshot,
  storage?: ISqlStorage,
): Promise<void> {
  logger.debug("saving Chat Snapshot: {characterId}/{chatId}", {
    characterId,
    chatId,
  });
  const sql = storage ?? (await getSqlStorage());
  const current = await loadChatSnapshot(characterId, chatId, sql);
  const converted =
    "bookmarkNames" in legacy
      ? fromLegacyChat(legacy, current ?? undefined)
      : legacy;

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
 * 레거시 그룹 캐릭터의 업데이트 패치를 만듭니다.
 *
 * @param value - Legacy group character. 레거시 그룹 캐릭터입니다.
 * @returns Group update patch. 그룹 업데이트 패치입니다.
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
 * 레거시 캐릭터 업데이트 패치의 앞부분을 만듭니다.
 *
 * @param value - Legacy character. 레거시 캐릭터입니다.
 * @returns Partial character update. 부분 캐릭터 업데이트입니다.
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
 * 레거시 캐릭터 업데이트 패치의 뒷부분을 만듭니다.
 *
 * @param value - Legacy character. 레거시 캐릭터입니다.
 * @returns Partial character update. 부분 캐릭터 업데이트입니다.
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
 * ID를 가진 레거시 캐릭터의 모든 채팅을 저장합니다.
 *
 * @param chaId - Owning character ID. 소유 캐릭터 ID입니다.
 * @param chats - Legacy chats to persist. 저장할 레거시 채팅들입니다.
 * @param sql - SQL storage instance. SQL 저장소 인스턴스입니다.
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
