import type { CharacterUpdate } from "@risuai/protocol/domain/character.ts";
import type { ChatUpdate } from "@risuai/protocol/domain/chat.ts";
import type { Chat as LegacyChat } from "@risuai/protocol/domain/legacy/chat.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import {
  CHARACTER_READ_KEYS,
  CHAT_READ_KEYS,
  characterListState,
  refreshCharacterList,
} from "src/ts/storage/sql/activeCharacter.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { onStorageChanged } from "src/ts/storage/sql/storageEvents.svelte";
import type { Database } from "@risuai/protocol/domain/database.ts";
import type { RisuPlugin } from "@risuai/protocol/domain/plugin.ts";
import {
  fromLegacyChat,
  toLegacyCharacter,
  toLegacyChat,
  type DomainChatSnapshot,
  type LegacyCharacter,
} from "./legacyObjects";
import { getLogger } from "@logtape/logtape";

const logger = getLogger(["haejeok", "plugin"]);
let cachedLegacySnapshot: Partial<Database> | null = null;
let inFlightLegacySnapshot: Promise<Partial<Database> | null> | null = null;
const inFlightCharacterSnapshots = new Map<
  string,
  Promise<LegacyCharacter | null>
>();

/**
 * Clears the cached legacy aggregate snapshot used by Plugin V3 APIs.
 * 플러그인 V3 API가 사용하는 레거시 통합 스냅샷 캐시를 비웁니다.
 */
export function invalidateLegacySnapshotCache(): void {
  logger.debug("invalidating Legacy Snapshot cache");
  cachedLegacySnapshot = null;
  inFlightLegacySnapshot = null;
  inFlightCharacterSnapshots.clear();
}

for (const domain of [
  "character",
  "chat",
  "message",
  "plugin",
  "setting",
  "module",
  "preset",
  "persona",
] as const) {
  onStorageChanged(domain, invalidateLegacySnapshotCache);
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
  if (inFlightLegacySnapshot) return inFlightLegacySnapshot;

  const task = (async () => {
    const sql = storage ?? (await getSqlStorage());
    const result = await sql.exportSnapshot();
    const db = result?.database ?? null;
    if (db) {
      cachedLegacySnapshot = db;
    }
    return db;
  })().finally(() => {
    inFlightLegacySnapshot = null;
  });

  inFlightLegacySnapshot = task;
  return task;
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
    return structuredClone(db.characters as LegacyCharacter[]);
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
    return structuredClone(db.plugins as RisuPlugin[]);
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
  const cached = characterListState.items[target]?.chaId;
  if (cached) return cached;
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
export async function loadCharacterSnapshot(
  target: SnapshotTarget,
  storage?: ISqlStorage,
): Promise<LegacyCharacter | null> {
  logger.debug("loading Character Snapshot: {target}", { target });
  if (cachedLegacySnapshot && Array.isArray(cachedLegacySnapshot.characters)) {
    const chars = cachedLegacySnapshot.characters as LegacyCharacter[];
    const hit =
      typeof target === "number"
        ? chars[target]
        : chars.find((c) => c?.chaId === target);
    if (hit) return structuredClone(hit);
  }

  const sql = storage ?? (await getSqlStorage());
  const chaId = await resolveCharacterId(target, sql);
  if (!chaId) {
    logger.debug("Character not found: {target}", { target });
    return null;
  }

  if (!storage) {
    const existing = inFlightCharacterSnapshots.get(chaId);
    if (existing) {
      const result = await existing;
      return result ? structuredClone(result) : null;
    }
  }

  const task = (async (): Promise<LegacyCharacter | null> => {
    try {
      const [fields, chatRows] = await Promise.all([
        sql.character.read(chaId, ...CHARACTER_READ_KEYS),
        sql.chat.list(chaId),
      ]);
      const chatIds = chatRows.map((row) => row.id);
      let legacyChats: LegacyChat[] = [];
      if (chatIds.length > 0) {
        const [chatFieldsList, messagesByChat] = await Promise.all([
          sql.chat.readMany
            ? sql.chat.readMany(chatIds, CHAT_READ_KEYS)
            : Promise.all(
                chatIds.map(async (id) => ({
                  ...(await sql.chat.read(id, ...CHAT_READ_KEYS)),
                  id,
                })),
              ),
          sql.message.listMany
            ? sql.message.listMany(chatIds, { mode: "full" })
            : Promise.all(
                chatIds.map(async (id) => [
                  id,
                  await sql.message.list(id, { mode: "full" }),
                ] as const),
              ).then((entries) => Object.fromEntries(entries)),
        ]);
        const chatFieldsById = new Map(
          chatFieldsList.map((entry) => [entry.id, entry]),
        );
        legacyChats = chatIds.flatMap((id) => {
          const chatFields = chatFieldsById.get(id);
          if (!chatFields) return [];
          return [toLegacyChat(chatFields, messagesByChat[id] ?? [])];
        });
      }
      return toLegacyCharacter(fields, legacyChats, [], 0);
    } catch (error) {
      logger.error("Failed to load Character Snapshot: {error}", { error });
      return null;
    }
  })();

  if (!storage) {
    inFlightCharacterSnapshots.set(chaId, task);
    void task.finally(() => {
      if (inFlightCharacterSnapshots.get(chaId) === task) {
        inFlightCharacterSnapshots.delete(chaId);
      }
    });
  }

  const result = await task;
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
export async function saveChatSnapshot(
  characterId: string,
  chatId: string,
  legacy: LegacyChat | DomainChatSnapshot,
  storage?: ISqlStorage,
): Promise<void> {
  logger.debug("saving Chat Snapshot: {characterId}/{chatId}", { characterId, chatId });
  const sql = storage ?? (await getSqlStorage());
  const current = await loadChatSnapshot(characterId, chatId, sql);
  const converted =
    "bookmarkNames" in legacy
      ? fromLegacyChat(legacy as LegacyChat, current ?? undefined)
      : (legacy as DomainChatSnapshot);

  const patch: ChatUpdate = {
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
  await sql.chat.update(chatId, patch);

  const existingMessages = current?.message ?? [];
  const nextIds = new Set(
    converted.message.map((m) => m.chatId).filter((id): id is string => Boolean(id)),
  );
  for (const oldMsg of existingMessages) {
    if (oldMsg.chatId && !nextIds.has(oldMsg.chatId)) {
      await sql.message.delete(chatId, oldMsg.chatId);
    }
  }
  for (let i = 0; i < converted.message.length; i++) {
    await sql.message.save(chatId, { ...converted.message[i], position: i });
  }
}

/**
 * Persists a legacy character mutation back into {@link ISqlStorage}.
 *
 * @param chaId - Target character identifier.
 * @param value - Legacy character payload from Plugin V3.
 * @param storage - Optional SQL storage instance.
 */
export async function saveCharacterSnapshot(
  chaId: string,
  value: LegacyCharacter,
  storage?: ISqlStorage,
): Promise<void> {
  logger.debug("saving Character Snapshot: {chaId}", { chaId });
  if (value.type === "group") {
    logger.debug("skipping group character save: {chaId}", { chaId });
    return;
  }
  const sql = storage ?? (await getSqlStorage());
  const patch: CharacterUpdate = {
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
  await sql.character.update(chaId, patch);

  for (const chat of value.chats ?? []) {
    if (chat.id) {
      await saveChatSnapshot(chaId, chat.id, chat, sql);
    }
  }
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

  const created = await sql.character.create(value.name || "New Character");
  const chaId = created.id;

  if (value.type !== "group") {
    const withoutChats: LegacyCharacter = { ...value, chaId, chats: [] };
    await saveCharacterSnapshot(chaId, withoutChats, sql);
    for (const chat of value.chats ?? []) {
      const createdChat = await sql.chat.create(chaId, chat.name || "New Chat");
      await saveChatSnapshot(chaId, createdChat.id, { ...chat, id: createdChat.id }, sql);
    }
  }

  await refreshCharacterList();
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
      logger.warn("Character has no chaId, ignoring: {name}", { name: char.name });
    }
  }
}
