import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import {
  onStorageChanged,
  storageVersion,
} from "src/ts/storage/sql/storageEvents.svelte";
import { SqlReadCache } from "src/ts/storage/sql/sqlReadCache";
import { isCapacitor } from "src/ts/core/platform";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type {
  DatabaseSettings,
  Message,
} from "@risuai/protocol/domain/database.ts";
import type { CharacterRuntimeFields } from "../character/characterParseFields";
import {
  createPresetSettings,
  type PresetSettings,
} from "@risuai/protocol/domain/presetSchema.ts";
import { normalizeSettingsDefaults } from "../storage/database/databaseDefaults";
import { legacyDatabaseSchema } from "../storage/database/legacyDatabaseSchema";
import type { SettingsState } from "../setting/types";
import { BoundedCache } from "../memory/boundedCache";
import { getImageCacheLimit } from "../memory/imageCacheLimits";
import { getFileSrc, isLiveObjectUrl } from "../core/globalApi.svelte";
import {
  getModuleAssets,
  getModuleLorebooks,
  getModules,
} from "../process/modules/modules";
import type { ActiveChatView } from "../cbs";

export type ParserSettingsView = Pick<
  SettingsState,
  | "hideAllImages"
  | "autoColorAdapt"
  | "colorAdaptEngine"
  | "customQuotes"
  | "customQuotesData"
  | "unformatQuotes"
  | "blockquoteStyling"
  | "assetWidth"
  | "legacyMediaFindings"
  | "assetMaxDifference"
  | "lowSpecMode"
  | "returnCSSError"
  | "chatParserCacheEntries"
  | "language"
  | "jailbreakToggle"
>;

const DEFAULT_PARSER_SETTINGS: ParserSettingsView = {
  ...createPresetSettings(),
  ...normalizeSettingsDefaults({}),
};
const DEFAULT_PARSER_PRESET: PresetSettings = createPresetSettings();

export type ParserModules = Awaited<ReturnType<typeof getModules>>;
export type ParserModuleLorebooks = Awaited<
  ReturnType<typeof getModuleLorebooks>
>;

let activeParserSettings: ParserSettingsView | undefined;
let activeParserPreset: PresetSettings | undefined;
let activeParserCharacter: CharacterRuntimeFields | null = null;
let activeParserChat: ChatFields | ActiveChatView | undefined;
let activeParserMessages: Message[] | undefined;
let activeParserUserName = "User";
let activeParserPersonaPrompt = "";
let activeParserModules: ParserModules = [];
let activeParserModuleLorebooks: ParserModuleLorebooks = [];
let syncedActiveCharacter = $state.raw<
  CharacterRuntimeFields | undefined
>(undefined);
let syncedActiveChat = $state.raw<ActiveChatView | undefined>(undefined);

/**
 * Publishes the active chat screen's already-loaded character, chat metadata,
 * and message list to the CBS parser without issuing duplicate SQL queries.
 * Pass `null` when the chat screen unmounts to release references.
 * 채팅 화면이 이미 불러온 활성 캐릭터, 채팅 메타데이터, 메시지 목록을 중복 SQL
 * 쿼리 없이 CBS 파서에 공유함. 채팅 화면이 언마운트될 때 `null`을 전달해
 * 참조를 해제함.
 *
 * @param room - Active room snapshot or `null` to clear. 활성 방 스냅샷 또는 해제용 `null`.
 */
export function syncActiveParserRoom(
  room: {
    character?: CharacterRuntimeFields | null;
    chat?: ChatFields | null;
    messages?: Message[] | null;
    messageOffset?: number;
  } | null,
): void {
  if (!room) {
    syncedActiveCharacter = undefined;
    syncedActiveChat = undefined;
    return;
  }
  syncedActiveCharacter = room.character ?? undefined;
  syncedActiveChat = room.chat
    ? {
        ...room.chat,
        message: room.messages ?? [],
        messageOffset: room.messageOffset ?? 0,
      }
    : undefined;
}

/**
 * Resolves the synced active chat snapshot for an execution target.
 * 실행 대상에 대응하는 동기화된 활성 채팅 스냅샷을 결정함.
 *
 * @param target - Optional execution target. 선택적 실행 대상.
 * @returns Synced chat view when it matches, otherwise `undefined`. 일치하면 동기화된 채팅 뷰, 아니면 `undefined`.
 */
function resolveSyncedChat(
  target?: ChatExecutionTarget,
): ActiveChatView | undefined {
  if (!syncedActiveChat) return undefined;
  if (target?.chatId && syncedActiveChat.id !== target.chatId) return undefined;
  return syncedActiveChat;
}

/**
 * Resolves existing messages for the explicitly provided active chat.
 * 명시적으로 제공된 활성 채팅의 기존 메시지를 결정함.
 *
 * @param synced - Synced chat view. 동기화된 채팅 뷰.
 * @returns Existing messages or an empty list. 기존 메시지 또는 빈 목록.
 */
function resolveExistingMessages(
  chat: ChatFields | ActiveChatView,
  synced: ActiveChatView | undefined,
): Message[] {
  if ("message" in chat && Array.isArray(chat.message)) {
    return chat.message;
  }
  if (synced && synced.id === chat.id) return synced.message;
  return [];
}

/**
 * Builds the active chat view from the explicit parser chat.
 * 명시적 파서 채팅으로 활성 채팅 뷰를 만듦.
 *
 * @param synced - Synced chat view. 동기화된 채팅 뷰.
 * @returns Active chat view. 활성 채팅 뷰.
 */
function buildActiveChatView(
  chat: ChatFields | ActiveChatView,
  synced: ActiveChatView | undefined,
  messages: Message[] | undefined,
): ActiveChatView {
  if (messages === undefined && "message" in chat && Array.isArray(chat.message)) {
    return chat;
  }
  const existingMessages = resolveExistingMessages(chat, synced);
  return {
    ...chat,
    message: messages ?? existingMessages,
  };
}

/**
 * Builds the active chat view from explicitly provided messages.
 * 명시적으로 제공된 메시지로 활성 채팅 뷰를 만듦.
 *
 * @param target - Optional execution target. 선택적 실행 대상.
 * @param synced - Synced chat view. 동기화된 채팅 뷰.
 * @param messages - Explicitly provided messages. 명시적으로 제공된 메시지.
 * @returns Active chat view. 활성 채팅 뷰.
 */
function buildMessagesChatView(
  target: ChatExecutionTarget | undefined,
  synced: ActiveChatView | undefined,
  messages: Message[],
): ActiveChatView {
  if (synced) return { ...synced, message: messages };
  return {
    id: target?.chatId ?? "",
    characterId: target?.characterId ?? "",
    position: 0,
    note: "",
    name: "",
    localLore: [],
    message: messages,
  };
}

/**
 * Resolves the `ActiveChatView` for CBS functions such as `{{lastmessageid}}`,
 * `{{lastmessage}}`, and `{{history}}`. Prefers explicit per-call `chat` /
 * `messages` arguments and falls back to the reactive active chat screen snapshot.
 * `{{lastmessageid}}`, `{{lastmessage}}`, `{{history}}` 같은 CBS 함수가 사용할
 * `ActiveChatView`를 결정함. 호출별 명시적 `chat` / `messages` 인자를 우선하고,
 * 없으면 반응형 활성 채팅 화면 스냅샷으로 폴백함.
 *
 * @param target - Optional chat execution target. 선택적 채팅 실행 대상.
 * @returns Resolved active chat view, or `undefined` if unavailable. 결정된 활성 채팅 뷰이며 없으면 `undefined`.
 */
let cachedActiveChatKey: {
  chat: ChatFields | ActiveChatView | undefined;
  synced: ActiveChatView | undefined;
  messages: Message[] | undefined;
  targetChatId: string | undefined;
  targetCharacterId: string | undefined;
} | undefined;
let cachedActiveChatValue: ActiveChatView | undefined;

function matchesActiveChatCache(
  synced: ActiveChatView | undefined,
  targetChatId: string | undefined,
  targetCharacterId: string | undefined,
): boolean {
  return (
    cachedActiveChatKey !== undefined &&
    cachedActiveChatKey.chat === activeParserChat &&
    cachedActiveChatKey.synced === synced &&
    cachedActiveChatKey.messages === activeParserMessages &&
    cachedActiveChatKey.targetChatId === targetChatId &&
    cachedActiveChatKey.targetCharacterId === targetCharacterId
  );
}

export function resolveActiveChatView(
  target?: ChatExecutionTarget,
): ActiveChatView | undefined {
  const synced = resolveSyncedChat(target);
  const targetChatId = target?.chatId;
  const targetCharacterId = target?.characterId;

  if (matchesActiveChatCache(synced, targetChatId, targetCharacterId)) {
    return cachedActiveChatValue;
  }

  let result: ActiveChatView | undefined;
  if (activeParserChat) {
    result = buildActiveChatView(activeParserChat, synced, activeParserMessages);
  } else if (activeParserMessages) {
    result = buildMessagesChatView(target, synced, activeParserMessages);
  } else {
    result = synced;
  }

  cachedActiveChatKey = {
    chat: activeParserChat,
    synced,
    messages: activeParserMessages,
    targetChatId,
    targetCharacterId,
  };
  cachedActiveChatValue = result;
  return result;
}

/**
 * Returns the parser settings snapshot in use.
 * 현재 사용 중인 파서 설정 스냅샷을 반환함.
 *
 * @returns Settings snapshot. 설정 스냅샷.
 */
export function currentParserSettings(): ParserSettingsView {
  return activeParserSettings ?? DEFAULT_PARSER_SETTINGS;
}

/**
 * Returns CBS-facing settings without plugin metadata.
 * 플러그인 메타데이터를 제외한 CBS용 설정을 반환함.
 *
 * @returns Settings with an empty plugin list. 빈 플러그인 목록이 들어간 설정.
 */
const DEFAULT_CBS_SETTINGS: DatabaseSettings = {
  ...legacyDatabaseSchema.parse({}),
  ...createPresetSettings(),
  ...normalizeSettingsDefaults({}),
  nanogptSubRequestModel: "",
  nanogptSubRequestModelName: "",
  nanogptSubProvider: "",
  nanogptSubUseSubscriptionEndpoint: false,
  ollamaSubModel: "",
  ollamaSubModelName: "",
  ollamaCloudSubModel: "",
  ollamaCloudSubModelName: "",
  personaNote: false,
  sdProvider: "",
};

let cachedCbsSettingsSource: ParserSettingsView | undefined;
let cachedCbsSettingsValue: DatabaseSettings | undefined;

export function currentCbsSettings(): DatabaseSettings {
  const source = currentParserSettings();
  if (cachedCbsSettingsValue && cachedCbsSettingsSource === source) {
    return cachedCbsSettingsValue;
  }
  cachedCbsSettingsSource = source;
  cachedCbsSettingsValue = { ...DEFAULT_CBS_SETTINGS, ...source };
  return cachedCbsSettingsValue;
}

/**
 * Returns the parser preset snapshot in use.
 * 현재 사용 중인 파서 프리셋 스냅샷을 반환함.
 *
 * @returns Preset snapshot. 프리셋 스냅샷.
 */
export function currentParserPreset(): PresetSettings {
  return activeParserPreset ?? DEFAULT_PARSER_PRESET;
}

/**
 * Runs an async parser callback with an explicit context snapshot.
 * 명시적 컨텍스트 스냅샷으로 비동기 파서 콜백을 실행함.
 *
 * @param context - Context fields to override. 재정의할 컨텍스트 필드.
 * @param fn - Async callback to run. 실행할 비동기 콜백.
 * @returns Callback result. 콜백의 반환값.
 */
export async function withParserContext<T>(
  context: {
    userName?: string;
    personaPrompt?: string;
    modules?: ParserModules;
    moduleLorebooks?: ParserModuleLorebooks;
  },
  fn: () => Promise<T>,
): Promise<T> {
  const previousUserName = activeParserUserName;
  const previousPersonaPrompt = activeParserPersonaPrompt;
  const previousModules = activeParserModules;
  const previousModuleLorebooks = activeParserModuleLorebooks;
  if (context.userName !== undefined) activeParserUserName = context.userName;
  if (context.personaPrompt !== undefined) {
    activeParserPersonaPrompt = context.personaPrompt;
  }
  if (context.modules !== undefined) activeParserModules = context.modules;
  if (context.moduleLorebooks !== undefined) {
    activeParserModuleLorebooks = context.moduleLorebooks;
  }
  try {
    return await fn();
  } finally {
    activeParserUserName = previousUserName;
    activeParserPersonaPrompt = previousPersonaPrompt;
    activeParserModules = previousModules;
    activeParserModuleLorebooks = previousModuleLorebooks;
  }
}

/**
 * Runs a synchronous parser callback with an explicit settings snapshot.
 * 명시적 설정 스냅샷으로 동기 파서 콜백을 실행함.
 *
 * @param settings - Settings snapshot to use during the callback. 콜백 동안 사용할 설정 스냅샷.
 * @param fn - Synchronous callback to run. 실행할 동기 콜백.
 * @returns Callback result. 콜백의 반환값.
 */
export function withParserSettings<T>(
  settings: ParserSettingsView | undefined,
  fn: () => T,
): T {
  const previous = activeParserSettings;
  if (settings) activeParserSettings = settings;
  try {
    return fn();
  } finally {
    activeParserSettings = previous;
  }
}

const PARSER_SETTING_KEYS = [
  "hideAllImages",
  "autoColorAdapt",
  "colorAdaptEngine",
  "customQuotes",
  "customQuotesData",
  "unformatQuotes",
  "blockquoteStyling",
  "assetWidth",
  "legacyMediaFindings",
  "assetMaxDifference",
  "lowSpecMode",
  "returnCSSError",
  "chatParserCacheEntries",
] as const;

const parserSettingsCache = new SqlReadCache<string, ParserSettingsView>({
  maxEntries: 2,
});

onStorageChanged("setting", () => {
  parserSettingsCache.invalidatePrefix("setting:");
});

/**
 * Loads parser-relevant settings directly from SQL storage with defaults,
 * coalescing concurrent reads via singleflight until settings change.
 * 기본값과 함께 파서 관련 설정을 SQL 저장소에서 직접 불러오며, 설정이
 * 바뀔 때까지 동시 조회를 단일 비행(singleflight)으로 병합함.
 *
 * @returns Complete parser settings snapshot. 완성된 파서 설정 스냅샷.
 */
export async function loadParserSettings(): Promise<ParserSettingsView> {
  return parserSettingsCache.get("parser-settings", {
    tags: ["setting:parser-settings"],
    load: async () => {
      const sql = await getSqlStorage();
      const loaded = await sql.setting.getMany(PARSER_SETTING_KEYS);
      return { ...DEFAULT_PARSER_SETTINGS, ...loaded };
    },
  });
}

/**
 * Saved parser context fields used by snapshot/restore pairs.
 * 스냅샷/복원 쌍에서 사용하는 저장된 파서 컨텍스트 필드.
 */
export type ParserContextSnapshot = {
  settings: ParserSettingsView | undefined;
  preset: PresetSettings | undefined;
  character: CharacterRuntimeFields | null;
  chat: ChatFields | ActiveChatView | undefined;
  messages: Message[] | undefined;
  userName: string;
  personaPrompt: string;
  modules: ParserModules;
  moduleLorebooks: ParserModuleLorebooks;
};

/**
 * Captures every mutable parser context field.
 * 변경 가능한 모든 파서 컨텍스트 필드를 캡처함.
 *
 * @returns Snapshot of the current context. 현재 컨텍스트의 스냅샷.
 */
export function snapshotParserContext(): ParserContextSnapshot {
  return {
    settings: activeParserSettings,
    preset: activeParserPreset,
    character: activeParserCharacter,
    chat: activeParserChat,
    messages: activeParserMessages,
    userName: activeParserUserName,
    personaPrompt: activeParserPersonaPrompt,
    modules: activeParserModules,
    moduleLorebooks: activeParserModuleLorebooks,
  };
}

/**
 * Restores parser context fields from a snapshot.
 * 스냅샷에서 파서 컨텍스트 필드를 복원함.
 *
 * @param snapshot - Previously captured snapshot. 이전에 캡처한 스냅샷.
 */
export function restoreParserContext(snapshot: ParserContextSnapshot): void {
  activeParserSettings = snapshot.settings;
  activeParserPreset = snapshot.preset;
  activeParserCharacter = snapshot.character;
  activeParserChat = snapshot.chat;
  activeParserMessages = snapshot.messages;
  activeParserUserName = snapshot.userName;
  activeParserPersonaPrompt = snapshot.personaPrompt;
  activeParserModules = snapshot.modules;
  activeParserModuleLorebooks = snapshot.moduleLorebooks;
}

/**
 * Applies the chara override when an object character is provided.
 * 객체 캐릭터가 제공되면 chara 재정의 값을 적용함.
 *
 * @param chara - Candidate character value. 후보 캐릭터 값.
 */
function applyCharaOverride(
  chara: string | CharacterRuntimeFields | null | undefined,
): void {
  if (chara && typeof chara !== "string") {
    activeParserCharacter = chara;
  }
}

/**
 * Applies per-call parser context overrides.
 * 호출별 파서 컨텍스트 재정의 값을 적용함.
 *
 * @param overrides - Override fields to apply. 적용할 재정의 필드.
 */
export function overrideParserContext(overrides: {
  db?: ParserSettingsView;
  presetSettings?: PresetSettings;
  chara?: string | CharacterRuntimeFields | null;
  chat?: ChatFields | ActiveChatView;
  messages?: Message[];
  userName?: string;
  personaPrompt?: string;
  modules?: ParserModules;
  moduleLorebooks?: ParserModuleLorebooks;
}): void {
  if (overrides.db) activeParserSettings = overrides.db;
  if (overrides.presetSettings) activeParserPreset = overrides.presetSettings;
  applyCharaOverride(overrides.chara);
  if (overrides.chat) activeParserChat = overrides.chat;
  if (overrides.messages) activeParserMessages = overrides.messages;
  if (overrides.userName !== undefined) {
    activeParserUserName = overrides.userName;
  }
  if (overrides.personaPrompt !== undefined) {
    activeParserPersonaPrompt = overrides.personaPrompt;
  }
  if (overrides.modules !== undefined) activeParserModules = overrides.modules;
  if (overrides.moduleLorebooks !== undefined) {
    activeParserModuleLorebooks = overrides.moduleLorebooks;
  }
}

/**
 * Returns the character visible to CBS callbacks.
 * CBS 콜백에 보이는 캐릭터를 반환함.
 *
 * @returns Active or synced character. 활성 또는 동기화된 캐릭터.
 */
export function currentParserCharacter(): CharacterRuntimeFields | null {
  return activeParserCharacter ?? syncedActiveCharacter ?? null;
}

/**
 * Returns the parser user name.
 * 파서 사용자 이름을 반환함.
 *
 * @returns User name. 사용자 이름.
 */
export function currentParserUserName(): string {
  return activeParserUserName;
}

/**
 * Returns the parser message list.
 * 파서 메시지 목록을 반환함.
 *
 * @returns Messages or `undefined`. 메시지 또는 `undefined`.
 */
export function currentParserMessages(): Message[] | undefined {
  return activeParserMessages;
}

/**
 * Returns the parser persona prompt.
 * 파서 페르소나 프롬프트를 반환함.
 *
 * @returns Persona prompt. 페르소나 프롬프트.
 */
export function currentParserPersonaPrompt(): string {
  return activeParserPersonaPrompt;
}

/**
 * Returns the parser module list.
 * 파서 모듈 목록을 반환함.
 *
 * @returns Modules. 모듈 목록.
 */
export function currentParserModules(): ParserModules {
  return activeParserModules;
}

/**
 * Returns the parser module lorebook list.
 * 파서 모듈 북마크 목록을 반환함.
 *
 * @returns Module lorebooks. 모듈 북마크 목록.
 */
export function currentParserModuleLorebooks(): ParserModuleLorebooks {
  return activeParserModuleLorebooks;
}

export type AssetPathEntry = {
  srcPaths: string[];
  ext?: string;
};

export type AssetPaths = {
  [key: string]: AssetPathEntry | undefined;
};

function getAssetSrc(assetArr: string[][], assetPaths: AssetPaths): void {
  for (const asset of assetArr) {
    const key = asset[0].toLocaleLowerCase();
    const entry = (assetPaths[key] ??= {
      srcPaths: [],
      ext: asset[2],
    });
    if (entry.ext === asset[2]) {
      entry.srcPaths.push(asset[1]);
    }
  }
}

function getEmoSrc(emoArr: string[][], emoPaths: AssetPaths): void {
  for (const emo of emoArr) {
    emoPaths[emo[0].toLocaleLowerCase()] = {
      srcPaths: [emo[1]],
    };
  }
}

const fileSrcCache = new BoundedCache<string, string>({
  maxEntries: () =>
    getImageCacheLimit(
      currentParserSettings(),
      "chatParserCacheEntries",
      isCapacitor,
    ),
});

let assetsCache: AssetPaths | null = null;
let emoAssetsCache: AssetPaths | null = null;

/**
 * Resolves a file source through the bounded cache, reloading revoked blobs.
 * 제한된 캐시를 통해 파일 소스를 해결하고 폐기된 블롭을 다시 불러옴.
 *
 * @param path - File path. 파일 경로.
 * @returns Cached or freshly loaded source. 캐시된 또는 새로 불러온 소스.
 */
export async function getFileSrcCached(path: string): Promise<string> {
  const cached = fileSrcCache.get(path);
  if (cached && isLiveObjectUrl(cached)) return cached;

  if (cached) {
    // Blob was revoked by asset cache eviction; reload from storage.
    fileSrcCache.delete(path);
  }

  const src = await getFileSrc(path);
  fileSrcCache.set(path, src);
  return src;
}

/**
 * Resets the character/module/emotion asset caches.
 * 캐릭터/모듈/감정 에셋 캐시를 재설정함.
 *
 * @param charAssets - Character additional assets. 캐릭터 추가 에셋.
 * @param emoAssets - Character emotion images. 캐릭터 감정 이미지.
 * @param moduleAssets - Module assets. 모듈 에셋.
 */
export function resetAssetsCache(
  charAssets: string[][],
  emoAssets: string[][],
  moduleAssets: string[][],
): void {
  const assetPaths: AssetPaths = {};
  const charEmoPaths: AssetPaths = {};

  getAssetSrc(charAssets, assetPaths);
  getAssetSrc(moduleAssets, assetPaths);
  getEmoSrc(emoAssets, charEmoPaths);

  assetsCache = assetPaths;
  emoAssetsCache = charEmoPaths;
  fileSrcCache.clear();
}

/**
 * Returns the current asset path caches.
 * 현재 에셋 경로 캐시를 반환함.
 *
 * @returns Asset and emotion path maps. 에셋 및 감정 경로 맵.
 */
export function currentAssetCaches(): {
  assets: AssetPaths;
  emos: AssetPaths;
} {
  return { assets: assetsCache ?? {}, emos: emoAssetsCache ?? {} };
}

/**
 * Checks whether both asset caches are populated.
 * 두 에셋 캐시가 모두 채워져 있는지 확인함.
 *
 * @returns `true` when both caches exist. 두 캐시가 모두 있으면 `true`.
 */
export function hasAssetCaches(): boolean {
  return !!assetsCache && !!emoAssetsCache;
}

$effect.root(() => {
  $effect(() => {
    const chaId = activeSelection.chaId;
    void storageVersion.character;
    const synced = syncedActiveCharacter;
    if (!chaId) return;
    void (async () => {
      try {
        let charAssets: [string, string, string][] = [];
        let emoAssets: [string, string][] = [];
        if (synced && synced.chaId === chaId && synced.type !== "group") {
          charAssets = synced.additionalAssets ?? [];
          emoAssets = synced.emotionImages;
        } else {
          const sql = await getSqlStorage();
          const char = await sql.character.read(
            chaId,
            "additionalAssets",
            "emotionImages",
          );
          charAssets = char.additionalAssets ?? [];
          emoAssets = char.emotionImages;
        }
        const moduleAssets = await getModuleAssets();

        resetAssetsCache(charAssets, emoAssets, moduleAssets);
      } catch {
        // Ignore transient character read failures while switching selection.
      }
    })();
  });
});

export type CbsConditions = {
  firstmsg?: boolean;
  chatRole?: string;
};