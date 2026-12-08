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
import {
  fromLegacyChat,
  toLegacyCharacter,
  toLegacyChat,
  type DomainChatSnapshot,
  type LegacyCharacter,
} from "./legacyObjects";

export type SnapshotTarget = number | string;

async function resolveCharacterId(
  target: SnapshotTarget,
  sql: ISqlStorage,
): Promise<string | null> {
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
  const sql = storage ?? (await getSqlStorage());
  const chatId = await resolveChatId(character, chat, sql);
  if (!chatId) return null;
  try {
    const [fields, messages] = await Promise.all([
      sql.chat.read(chatId, ...CHAT_READ_KEYS),
      sql.message.list(chatId, { mode: "full" }),
    ]);
    return { ...fields, message: messages };
  } catch {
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
  const sql = storage ?? (await getSqlStorage());
  const chaId = await resolveCharacterId(target, sql);
  if (!chaId) return null;
  try {
    const fields = await sql.character.read(chaId, ...CHARACTER_READ_KEYS);
    const chatCount = await sql.chat.count(chaId);
    const chatRows =
      chatCount > 0
        ? await sql.chat.list(chaId, { offset: 0, limit: chatCount })
        : [];
    const legacyChats: LegacyChat[] = [];
    for (const row of chatRows) {
      const [chatFields, messages] = await Promise.all([
        sql.chat.read(row.id, ...CHAT_READ_KEYS),
        sql.message.list(row.id, { mode: "full" }),
      ]);
      legacyChats.push(toLegacyChat(chatFields, messages));
    }
    return toLegacyCharacter(fields, legacyChats, [], 0);
  } catch {
    return null;
  }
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
  if (value.type === "group") return;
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
  const created = await sql.character.create(value.name || "New Character");
  const chaId = created.chaId;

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
  const sql = storage ?? (await getSqlStorage());
  for (const char of characters) {
    if (char.chaId) {
      await saveCharacterSnapshot(char.chaId, char, sql);
    }
  }
}
