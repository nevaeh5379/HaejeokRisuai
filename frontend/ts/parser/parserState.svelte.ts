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
import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import type { CharacterRuntimeFields } from "../character/characterParseFields";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import {
  createPresetSettings,
  PRESET_SETTING_KEYS,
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

type ParserContextFrame = {
  userName?: string;
  personaPrompt?: string;
  modules?: ParserModules;
  moduleLorebooks?: ParserModuleLorebooks;
};

const EMPTY_PARSER_MODULES: ParserModules = [];
const EMPTY_PARSER_MODULE_LOREBOOKS: ParserModuleLorebooks = [];

let activeParserSettings: ParserSettingsView | undefined;
let activeParserPreset: PresetSettings | undefined;
let activeParserCharacter: CharacterRuntimeFields | null = null;
let activeParserChat: ChatFields | ActiveChatView | undefined;
let activeParserMessages: Message[] | undefined;
let activeParserUserName: string | undefined;
let activeParserPersonaPrompt: string | undefined;
let activeParserModules: ParserModules | undefined;
let activeParserModuleLorebooks: ParserModuleLorebooks | undefined;
const activeParserContextFrames: ParserContextFrame[] = [];
interface SyncedParserRoom {
  character?: CharacterRuntimeFields;
  chat?: ActiveChatView;
  userName?: string;
  personaPrompt?: string;
  preset?: PresetSettings;
  settings?: ParserSettingsView;
  customModels?: SettingFields["customModels"];
}

let syncedParserRoom = $state.raw<SyncedParserRoom | null>(null);

const ALL_PARSER_PRESET_KEYS: [
  keyof PresetFields,
  ...(keyof PresetFields)[],
] = ["id", ...PRESET_SETTING_KEYS];

/**
 * Loads the active preset settings from SQL storage for component-scoped
 * `createSqlQuery` subscriptions so `{{model}}` and `{{axmodel}}` reflect the
 * active preset without maintaining a permanent global cache.
 * 컴포넌트 범위의 `createSqlQuery` 구독에서 활성 프리셋 설정을 SQL 저장소로부터
 * 불러와 영구 전역 캐시 없이도 `{{model}}`, `{{axmodel}}`이 활성 프리셋을
 * 반영하도록 함.
 *
 * @returns Active preset settings snapshot. 활성 프리셋 설정 스냅샷.
 */
export async function loadActiveParserPreset(): Promise<PresetSettings> {
  const sql = await getSqlStorage();
  const active = await sql.preset.active.get();
  let targetId: string | null = active?.id ?? null;
  if (!targetId) {
    const first = await sql.preset.list({ offset: 0, limit: 1 });
    targetId = first[0]?.id ?? null;
  }
  if (!targetId) return DEFAULT_PARSER_PRESET;
  const raw = await sql.preset.read(targetId, ...ALL_PARSER_PRESET_KEYS);
  return createPresetSettings(raw);
}

/**
 * Publishes the active chat screen's already-loaded character, chat metadata,
 * message list, and active persona fields to the CBS parser without issuing
 * duplicate SQL queries. Pass `null` when the chat screen unmounts to release
 * references.
 * 채팅 화면이 이미 불러온 활성 캐릭터, 채팅 메타데이터, 메시지 목록, 활성
 * 페르소나 필드를 중복 SQL 쿼리 없이 CBS 파서에 공유함. 채팅 화면이 언마운트될
 * 때 `null`을 전달해 참조를 해제함.
 *
 * @param room - Active room snapshot or `null` to clear. 활성 방 스냅샷 또는 해제용 `null`.
 */
/**
 * Builds an active chat view from synced room fields.
 * 동기화된 방 필드로부터 활성 채팅 뷰를 생성함.
 */
function toSyncedChatView(
  chat: ChatFields | null | undefined,
  messages: Message[] | null | undefined,
  messageOffset: number | undefined,
): ActiveChatView | undefined {
  if (!chat) return undefined;
  return {
    ...chat,
    message: messages ?? [],
    messageOffset: messageOffset ?? 0,
  };
}

export function syncActiveParserRoom(
  room: {
    character?: CharacterRuntimeFields | null;
    chat?: ChatFields | null;
    messages?: Message[] | null;
    messageOffset?: number;
    userName?: string | null;
    personaPrompt?: string | null;
    preset?: PresetSettings | null;
    settings?: ParserSettingsView | null;
    customModels?: SettingFields["customModels"] | null;
  } | null,
): void {
  if (!room) {
    syncedParserRoom = null;
    return;
  }
  syncedParserRoom = {
    character: room.character ?? undefined,
    chat: toSyncedChatView(room.chat, room.messages, room.messageOffset),
    userName: room.userName ?? undefined,
    personaPrompt: room.personaPrompt ?? undefined,
    preset: room.preset ?? undefined,
    settings: room.settings ?? undefined,
    customModels: room.customModels ?? undefined,
  };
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
  const syncedChat = syncedParserRoom?.chat;
  if (!syncedChat) return undefined;
  if (target?.chatId && syncedChat.id !== target.chatId) return undefined;
  return syncedChat;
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
  return (
    activeParserSettings ??
    syncedParserRoom?.settings ??
    DEFAULT_PARSER_SETTINGS
  );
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
  return (
    activeParserPreset ?? syncedParserRoom?.preset ?? DEFAULT_PARSER_PRESET
  );
}

/**
 * Returns the room-scoped custom models list synced from `DefaultChatScreen`.
 * `DefaultChatScreen`에서 동기화된 채팅방 범위의 커스텀 모델 목록을 반환함.
 *
 * @returns Custom models list or `undefined` when no room is active. 커스텀 모델 목록 또는 활성 방이 없으면 `undefined`.
 */
export function currentParserCustomModels():
  | SettingFields["customModels"]
  | undefined {
  return syncedParserRoom?.customModels;
}

/**
 * Finds the most recently pushed context frame value for a given field.
 * 주어진 필드에 대해 가장 최근에 푸시된 컨텍스트 프레임 값을 찾음.
 *
 * @param key - Context frame field key. 컨텍스트 프레임 필드 키.
 * @returns Latest defined field value, or `undefined` when absent. 가장 최근의 정의된 필드 값이며 없으면 `undefined`.
 */
function findLatestFrameField<K extends keyof ParserContextFrame>(
  key: K,
): ParserContextFrame[K] {
  for (let i = activeParserContextFrames.length - 1; i >= 0; i--) {
    const value = activeParserContextFrames[i][key];
    if (value !== undefined) return value;
  }
  return undefined;
}

/**
 * Runs an async parser callback with an explicit context snapshot.
 * Tracks active frames per invocation so overlapping async calls completing
 * out of order never leak stale values into module state.
 * 명시적 컨텍스트 스냅샷으로 비동기 파서 콜백을 실행함.
 * 호출별 활성 프레임을 추적하므로 겹치는 비동기 호출이 역순으로 종료되어도
 * 오래된 값이 모듈 상태에 잔류하지 않음.
 *
 * @param context - Context fields to override. 재정의할 컨텍스트 필드.
 * @param fn - Async callback to run. 실행할 비동기 콜백.
 * @returns Callback result. 콜백의 반환값.
 */
export async function withParserContext<T>(
  context: ParserContextFrame,
  fn: () => Promise<T>,
): Promise<T> {
  const frame: ParserContextFrame = { ...context };
  activeParserContextFrames.push(frame);
  try {
    return await fn();
  } finally {
    const index = activeParserContextFrames.lastIndexOf(frame);
    if (index !== -1) activeParserContextFrames.splice(index, 1);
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
  "language",
  "jailbreakToggle",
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
  userName: string | undefined;
  personaPrompt: string | undefined;
  modules: ParserModules | undefined;
  moduleLorebooks: ParserModuleLorebooks | undefined;
};

/**
 * Captures every mutable parser context field.
 * 변경 가능한 모든 파서 컨텍스트 필드를 캡처함.
 *
 * @returns Snapshot of the current context. 현재 컨텍스트의 스냅샷.
 */
/**
 * Swaps only `activeParserUserName` and returns the previous value so hot
 * per-call `{ userName }` overrides avoid allocating snapshot/override objects.
 * `activeParserUserName`만 교체하고 이전 값을 반환해, 호출별 `{ userName }`
 * 재정의 시 스냅샷·재정의 객체 할당을 피함.
 *
 * @param userName - New active user name override or `undefined`. 새 활성 사용자 이름 또는 `undefined`.
 * @returns Previous `activeParserUserName` value. 이전 `activeParserUserName` 값.
 */
export function swapParserUserName(
  userName: string | undefined,
): string | undefined {
  const prev = activeParserUserName;
  activeParserUserName = userName;
  return prev;
}

/**
 * Captures the current parser context fields into a snapshot.
 * 현재 파서 컨텍스트 필드를 스냅샷으로 캡처함.
 *
 * @returns Context snapshot. 컨텍스트 스냅샷.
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
  return activeParserCharacter ?? syncedParserRoom?.character ?? null;
}

/**
 * Returns the parser user name.
 * 파서 사용자 이름을 반환함.
 *
 * @returns User name. 사용자 이름.
 */
export function currentParserUserName(): string {
  return (
    activeParserUserName ??
    findLatestFrameField("userName") ??
    syncedParserRoom?.userName ??
    "User"
  );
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
  return (
    activeParserPersonaPrompt ??
    findLatestFrameField("personaPrompt") ??
    syncedParserRoom?.personaPrompt ??
    ""
  );
}

/**
 * Returns the parser module list.
 * 파서 모듈 목록을 반환함.
 *
 * @returns Modules. 모듈 목록.
 */
export function currentParserModules(): ParserModules {
  return (
    activeParserModules ??
    findLatestFrameField("modules") ??
    EMPTY_PARSER_MODULES
  );
}

/**
 * Returns the parser module lorebook list.
 * 파서 모듈 북마크 목록을 반환함.
 *
 * @returns Module lorebooks. 모듈 북마크 목록.
 */
export function currentParserModuleLorebooks(): ParserModuleLorebooks {
  return (
    activeParserModuleLorebooks ??
    findLatestFrameField("moduleLorebooks") ??
    EMPTY_PARSER_MODULE_LOREBOOKS
  );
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

let lastAssetsSignature = "";

/**
 * Builds a compact signature for character, emotion, and module asset lists so
 * unchanged character updates never wipe `fileSrcCache`.
 * 변경되지 않은 캐릭터 업데이트가 `fileSrcCache`를 비우지 않도록 캐릭터·감정·
 * 모듈 에셋 목록의 간결한 시그니처를 생성함.
 */
function buildAssetsSignature(
  charAssets: string[][],
  emoAssets: string[][],
  moduleAssets: string[][],
): string {
  const encode = (rows: string[][]) =>
    rows.map((row) => row.join("\x1f")).join("\x1e");
  return `${encode(charAssets)}\x1d${encode(emoAssets)}\x1d${encode(moduleAssets)}`;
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
  const signature = buildAssetsSignature(charAssets, emoAssets, moduleAssets);
  if (assetsCache && emoAssetsCache && signature === lastAssetsSignature) {
    return;
  }
  const assetPaths: AssetPaths = {};
  const charEmoPaths: AssetPaths = {};

  getAssetSrc(charAssets, assetPaths);
  getAssetSrc(moduleAssets, assetPaths);
  getEmoSrc(emoAssets, charEmoPaths);

  assetsCache = assetPaths;
  emoAssetsCache = charEmoPaths;
  lastAssetsSignature = signature;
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

const syncedParserCharacter = $derived(syncedParserRoom?.character);

$effect.root(() => {
  $effect(() => {
    const chaId = activeSelection.chaId;
    void storageVersion.character;
    const synced = syncedParserCharacter;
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
        const moduleAssets = await getModuleAssets(
          synced && synced.chaId === chaId ? synced : undefined,
          undefined,
          syncedActiveChat,
        );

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