import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import {
  messagesQueryCache,
  type CachedUserPersona,
} from "src/ts/storage/sql/chatScreenQueryCaches";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { loadChatMessages } from "src/ts/storage/sql/messagePersistence";
import { preLoadChat } from "src/ts/process/coldstorage/coldstorage.svelte";
import { onboardingModalStore } from "src/ts/core/stores.svelte";
import type {
  CharacterFields,
  CharacterUpdate,
} from "@risuai/protocol/domain/character.ts";
import type {
  ChatFields,
  ExactChatUpdate,
} from "@risuai/protocol/domain/chat.ts";
import type { PersonaFields } from "@risuai/protocol/domain/persona.ts";
import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import type { ISqlStorage, SqlMessagePage } from "@risuai/storage-core/sqlStorage";
import type { Message } from "@risuai/protocol/domain/database.ts";
import {
  ALL_CHARACTER_READ_KEYS,
  CHAT_READ_KEYS,
} from "./chatHelpers";

/** Settings keys read by the default chat screen. */
/** 기본 채팅 화면이 읽는 설정 키. */
export const DEFAULT_CHAT_SETTINGS_KEYS = [
  "lowSpecMode",
  "chatEdgeFadeSize",
  "chatEdgeFadeCurve",
  "useSayNothing",
  "useAutoTranslateInput",
  "newMessageButtonStyle",
  "showChatTabs",
  "chatEdgeFade",
  "fixedChatTextarea",
  "chatEdgeFadeFromBottom",
  "fixedChatTextareaBottomCover",
  "useChatSticker",
  "sendWithEnter",
  "useLiquidLoadingSpinner",
  "waitingMinigame",
  "useAutoSuggestions",
  "showMenuChatList",
  "enableRisuaiProTools",
  "showMenuHypaMemoryModal",
  "supaModelType",
  "hypav2",
  "hypaV3",
  "translator",
  "sideMenuRerollButton",
  "chatLoadInitialPages",
  "chatLoadAdditionalPages",
  "hotkeys",
  "longPressToPopupEditor",
] as const;

/** Default values for chat-screen settings. */
/** 채팅 화면 설정의 기본값. */
export const DEFAULT_CHAT_SETTINGS = {
  useSayNothing: false,
  useAutoTranslateInput: false,
  showChatTabs: true,
  fixedChatTextarea: false,
  useChatSticker: false,
  sendWithEnter: false,
  longPressToPopupEditor: false,
  useAutoSuggestions: false,
  showMenuHypaMemoryModal: false,
  supaModelType: "none",
  hypav2: false,
  hypaV3: false,
  translator: "",
};

/** Union of setting keys required by the default chat screen. */
/** 기본 채팅 화면에 필요한 설정 키의 유니온. */
export type DefaultChatSettingKey =
  (typeof DEFAULT_CHAT_SETTINGS_KEYS)[number];

/**
 * Merges persisted chat-screen settings with component defaults.
 * 저장된 채팅 화면 설정을 컴포넌트 기본값과 병합함.
 *
 * @param data - Persisted partial settings. 저장된 부분 설정.
 * @returns Settings object with defaults applied. 기본값이 적용된 설정 객체.
 */
export function mergeDefaultChatSettings(
  data?: Partial<Pick<SettingFields, DefaultChatSettingKey>>,
) {
  return {
    ...DEFAULT_CHAT_SETTINGS,
    ...(data ?? {}),
  };
}

/** Concrete settings shape consumed by the default chat screen. */
/** 기본 채팅 화면이 사용하는 구체적인 설정 형태. */
export type DefaultChatSettings = ReturnType<typeof mergeDefaultChatSettings>;

/** Persona fields required to render user message identity. */
/** 사용자 메시지 신원을 렌더링하는 데 필요한 페르소나 필드. */
export interface PersonaDisplayFields {
  name: string;
  icon: string;
  personaPrompt: string;
  largePortrait?: boolean;
}

/**
 * Updates fields on the active character.
 * 활성 캐릭터의 필드를 갱신함.
 *
 * @param patch - Character update patch. 캐릭터 갱신 패치.
 * @param storage - Optional storage instance. 선택적 저장소 인스턴스.
 */
export async function updateActiveCharacter(
  patch: CharacterUpdate,
  storage?: ISqlStorage,
): Promise<void> {
  const chaId = activeSelection.chaId;
  if (!chaId) return;
  const sql = storage ?? (await getSqlStorage());
  await sql.character.update(chaId, patch);
}

/**
 * Updates fields on the active chat.
 * 활성 채팅의 필드를 갱신함.
 *
 * @param patch - Chat update patch. 채팅 갱신 패치.
 * @param storage - Optional storage instance. 선택적 저장소 인스턴스.
 */
export async function updateActiveChat<T extends ExactChatUpdate<T>>(
  patch: T,
  storage?: ISqlStorage,
): Promise<void> {
  const chatId = activeSelection.chatId;
  if (!chatId) return;
  const sql = storage ?? (await getSqlStorage());
  await sql.chat.update(chatId, patch);
}

/**
 * Loads the active persona or the first available persona.
 * 활성 페르소나 또는 첫 번째 사용 가능한 페르소나를 불러옴.
 *
 * @param storage - Optional storage instance. 선택적 저장소 인스턴스.
 * @returns Persona display fields, or null when none exists. 페르소나 표시 필드 또는 없으면 null.
 */
export async function loadActivePersona(
  storage?: ISqlStorage,
): Promise<PersonaDisplayFields | null> {
  const sql = storage ?? (await getSqlStorage());
  const active = await sql.persona.active.get();
  if (active) return active.get();
  const first = await sql.persona.list(
    { offset: 0, limit: 1 },
    "name",
    "icon",
    "personaPrompt",
    "note",
    "largePortrait",
  );
  return first.at(0) ?? null;
}

/**
 * Loads one persona by identifier, returning null when unavailable.
 * 식별자로 페르소나 하나를 불러오며 사용할 수 없으면 null을 반환함.
 *
 * @param id - Persona identifier. 페르소나 식별자.
 * @param storage - Optional storage instance. 선택적 저장소 인스턴스.
 * @returns Persona fields, or null on failure. 페르소나 필드 또는 실패 시 null.
 */
export async function loadPersonaById(
  id: string,
  storage?: ISqlStorage,
): Promise<PersonaFields | null> {
  const sql = storage ?? (await getSqlStorage());
  try {
    return await sql.persona.read(id);
  } catch {
    return null;
  }
}

/**
 * Reads all persisted fields for the active character.
 * 활성 캐릭터의 모든 영속 필드를 읽음.
 *
 * @returns Character fields, or null when no character is active. 캐릭터 필드 또는 활성 캐릭터가 없으면 null.
 */
export async function readActiveCharacter(): Promise<CharacterFields | null> {
  const chaId = activeSelection.chaId;
  if (!chaId) return null;
  const sql = await getSqlStorage();
  return sql.character.read(chaId, ...ALL_CHARACTER_READ_KEYS);
}

/**
 * Reads all persisted fields for the active chat.
 * 활성 채팅의 모든 영속 필드를 읽음.
 *
 * @returns Chat fields, or null when no chat is active. 채팅 필드 또는 활성 채팅이 없으면 null.
 */
export async function readActiveChat(): Promise<ChatFields | null> {
  const chatId = activeSelection.chatId;
  if (!chatId) return null;
  const sql = await getSqlStorage();
  return sql.chat.read(chatId, ...CHAT_READ_KEYS);
}

/** Empty paged message snapshot used before a chat is loaded. */
/** 채팅을 불러오기 전에 사용하는 빈 페이지 메시지 스냅샷. */
export const EMPTY_MESSAGE_PAGE: SqlMessagePage = {
  messages: [],
  offset: 0,
  total: 0,
  hasMore: false,
};

/**
 * Reads either the full active message history or the latest paged window.
 * 전체 활성 메시지 이력 또는 최신 페이지 단위 메시지 창을 조회함.
 *
 * @param chatId - Active chat identifier, or null when unselected. 활성 채팅 식별자 또는 미선택 시 null.
 * @param needsFullHistory - True when full history is required. 전체 이력이 필요하면 true.
 * @param pageLimit - Maximum number of recent messages to load. 불러올 최대 최근 메시지 수.
 * @returns Paged message snapshot. 페이지 단위 메시지 스냅샷.
 */
export async function readActiveChatMessagePage(
  chatId: string | null,
  needsFullHistory: boolean,
  pageLimit: number,
): Promise<SqlMessagePage> {
  if (!chatId) return EMPTY_MESSAGE_PAGE;
  const sql = await getSqlStorage();
  if (needsFullHistory) {
    const messages = await loadChatMessages(sql, chatId);
    return { messages, offset: 0, total: messages.length, hasMore: false };
  }
  return sql.message.page(chatId, undefined, pageLimit);
}

/**
 * Reads a cached message page tagged with its owning `chatId` so chat screens
 * never render stale messages across chat switches.
 * 채팅 전환 시 오래된 메시지를 렌더링하지 않도록 소유 `chatId`가 포함된
 * 캐시 메시지 페이지를 조회함.
 *
 * @param chatId - Active chat identifier, or null when unselected. 활성 채팅 식별자 또는 미선택 시 null.
 * @param needsFullHistory - True when full history is required. 전체 이력이 필요하면 true.
 * @param pageLimit - Maximum number of recent messages to load. 불러올 최대 최근 메시지 수.
 * @returns Chat identifier paired with its paged message snapshot. 채팅 식별자와 페이지 단위 메시지 스냅샷 쌍.
 */
export async function readCachedActiveChatMessagePage(
  chatId: string | null,
  needsFullHistory: boolean,
  pageLimit: number,
): Promise<{ chatId: string | null; page: SqlMessagePage }> {
  const windowKey = needsFullHistory ? "full" : `page:${pageLimit}`;
  const keyChatId = chatId ?? "";
  const page = await messagesQueryCache.get(`${keyChatId}:${windowKey}`, {
    tags: [`message:${keyChatId}`, `branch:${keyChatId}`],
    load: () => readActiveChatMessagePage(chatId, needsFullHistory, pageLimit),
  });
  return { chatId, page };
}

/**
 * Returns the full message list when only a recent page is currently loaded.
 * 최근 페이지만 로드된 상태일 때 전체 메시지 목록을 조회해 반환함.
 *
 * @param chatId - Active chat identifier. 활성 채팅 식별자.
 * @param loadedMessages - Currently resident message slice. 현재 메모리에 상주한 메시지 슬라이스.
 * @param hasOlderMessages - Whether older unloaded messages exist in SQL. SQL에 미로드 이전 메시지가 있는지 여부.
 * @returns Complete active branch message array. 전체 활성 브랜치 메시지 배열.
 */
export async function loadFullMessagesIfPaged(
  chatId: string,
  loadedMessages: Message[],
  hasOlderMessages: boolean,
): Promise<Message[]> {
  if (!hasOlderMessages) return loadedMessages;
  const sql = await getSqlStorage();
  return loadChatMessages(sql, chatId);
}

/**
 * Reads the active preset model routing fields.
 * 활성 프리셋의 모델 라우팅 필드를 읽음.
 *
 * @returns Preset fields with identifier, or null when no preset exists. 식별자가 포함된 프리셋 필드 또는 프리셋이 없으면 null.
 */
export async function readActivePreset(): Promise<{
  id: string;
  subModel: string;
  autoSuggestClean: boolean;
} | null> {
  const sql = await getSqlStorage();
  const active = await sql.preset.active.get();
  let targetId = active?.id ?? null;
  if (!targetId) {
    const first = await sql.preset.list({ offset: 0, limit: 1 });
    targetId = first.at(0)?.id ?? null;
  }
  if (!targetId) return null;
  const fields = await sql.preset.read(
    targetId,
    "subModel",
    "autoSuggestClean",
  );
  return { ...fields, id: targetId };
}

/**
 * Reads the identifier of the active preset.
 * 활성 프리셋의 식별자를 읽음.
 *
 * @returns Preset identifier, or null when none is active. 프리셋 식별자 또는 활성 프리셋이 없으면 null.
 */
export async function readActivePresetId(): Promise<string | null> {
  const sql = await getSqlStorage();
  const active = await sql.preset.active.get();
  return active?.id ?? null;
}

/**
 * Reads user persona display fields bound to the active chat.
 * 활성 채팅에 바인딩된 사용자 페르소나 표시 필드를 읽음.
 *
 * @returns Chat identifier plus current username, portrait mode, and icon path. 채팅 식별자와 현재 사용자 이름, 초상화 모드, 아이콘 경로.
 */
export async function readUserPersona(): Promise<CachedUserPersona> {
  const chatId = activeSelection.chatId;
  const sql = await getSqlStorage();
  const chat = chatId ? await sql.chat.read(chatId, "bindedPersona") : null;
  const binded = await loadBoundPersona(chat, sql);
  const persona = binded ?? (await loadActivePersona(sql));
  if (!persona) {
    return {
      chatId,
      currentUsername: "User",
      personaPrompt: "",
      userIconPortrait: false,
      userIcon: "",
    };
  }
  return {
    chatId,
    currentUsername: persona.name,
    personaPrompt: persona.personaPrompt,
    userIconPortrait: persona.largePortrait ?? false,
    userIcon: persona.icon,
  };
}

/**
 * Loads the persona bound to a chat when present.
 * 채팅에 바인딩된 페르소나가 있으면 불러옴.
 *
 * @param chat - Chat projection containing bindedPersona. bindedPersona를 포함한 채팅 투영.
 * @param sql - SQL storage instance. SQL 저장소 인스턴스.
 * @returns Bound persona fields, or null when absent. 바인딩된 페르소나 필드 또는 없으면 null.
 */
async function loadBoundPersona(
  chat: { bindedPersona?: string } | null,
  sql: ISqlStorage,
): Promise<PersonaFields | null> {
  if (!chat?.bindedPersona) return null;
  return await loadPersonaById(chat.bindedPersona, sql);
}

/**
 * Opens the onboarding modal for the active character and chat.
 * 활성 캐릭터와 채팅에 대한 온보딩 모달을 엶.
 *
 * @param refreshMessages - Callback that refreshes chat messages. 채팅 메시지를 새로고침하는 콜백.
 */
export async function openActiveOnboarding(
  refreshMessages: () => void,
): Promise<void> {
  const chaId = activeSelection.chaId;
  const chatId = activeSelection.chatId;
  if (!chaId || !chatId) return;
  const target = { characterId: chaId, chatId };
  await preLoadChat();
  refreshMessages();
  onboardingModalStore.target = target;
  onboardingModalStore.open = true;
}

/** Gradient stop list for the linear edge fade. */
/** 선형 가장자리 페이드의 그라디언트 정지점 목록. */
const LINEAR_FADE_STOPS = [
  "var(--color-bgcolor) 0%",
  "color-mix(in srgb, var(--color-bgcolor) 80%, transparent) 20%",
  "color-mix(in srgb, var(--color-bgcolor) 60%, transparent) 40%",
  "color-mix(in srgb, var(--color-bgcolor) 40%, transparent) 60%",
  "color-mix(in srgb, var(--color-bgcolor) 20%, transparent) 80%",
  "color-mix(in srgb, var(--color-bgcolor) 0%, transparent) 100%",
] as const;

/** Gradient stop list for the ease-out edge fade. */
/** 이즈아웃 가장자리 페이드의 그라디언트 정지점 목록. */
const EASE_OUT_FADE_STOPS = [
  "var(--color-bgcolor) 0%",
  "color-mix(in srgb, var(--color-bgcolor) 95%, transparent) 15%",
  "color-mix(in srgb, var(--color-bgcolor) 85%, transparent) 30%",
  "color-mix(in srgb, var(--color-bgcolor) 70%, transparent) 48%",
  "color-mix(in srgb, var(--color-bgcolor) 50%, transparent) 65%",
  "color-mix(in srgb, var(--color-bgcolor) 30%, transparent) 80%",
  "color-mix(in srgb, var(--color-bgcolor) 12%, transparent) 92%",
  "color-mix(in srgb, var(--color-bgcolor) 0%, transparent) 100%",
] as const;

/** Gradient stop list for the buffered edge fade. */
/** 버퍼드 가장자리 페이드의 그라디언트 정지점 목록. */
const BUFFERED_FADE_STOPS = [
  "var(--color-bgcolor) 0%",
  "var(--color-bgcolor) 12%",
  "color-mix(in srgb, var(--color-bgcolor) 96%, transparent) 22%",
  "color-mix(in srgb, var(--color-bgcolor) 85%, transparent) 35%",
  "color-mix(in srgb, var(--color-bgcolor) 68%, transparent) 50%",
  "color-mix(in srgb, var(--color-bgcolor) 48%, transparent) 65%",
  "color-mix(in srgb, var(--color-bgcolor) 28%, transparent) 78%",
  "color-mix(in srgb, var(--color-bgcolor) 12%, transparent) 89%",
  "color-mix(in srgb, var(--color-bgcolor) 0%, transparent) 100%",
] as const;

/** Gradient stop list for the cosine edge fade. */
/** 코사인 가장자리 페이드의 그라디언트 정지점 목록. */
const COSINE_FADE_STOPS = [
  "var(--color-bgcolor) 0%",
  "color-mix(in srgb, var(--color-bgcolor) 98%, transparent) 8%",
  "color-mix(in srgb, var(--color-bgcolor) 93%, transparent) 17%",
  "color-mix(in srgb, var(--color-bgcolor) 82%, transparent) 28%",
  "color-mix(in srgb, var(--color-bgcolor) 65%, transparent) 40%",
  "color-mix(in srgb, var(--color-bgcolor) 45%, transparent) 53%",
  "color-mix(in srgb, var(--color-bgcolor) 25%, transparent) 67%",
  "color-mix(in srgb, var(--color-bgcolor) 9%, transparent) 81%",
  "color-mix(in srgb, var(--color-bgcolor) 2%, transparent) 92%",
  "color-mix(in srgb, var(--color-bgcolor) 0%, transparent) 100%",
] as const;

/**
 * Joins gradient direction and stops into a CSS gradient.
 * 그라디언트 방향과 정지점을 CSS 그라디언트로 결합함.
 *
 * @param direction - Gradient direction. 그라디언트 방향.
 * @param stops - Gradient stop declarations. 그라디언트 정지점 선언.
 * @returns CSS linear-gradient value. CSS linear-gradient 값.
 */
function formatLinearGradient(
  direction: "to bottom" | "to top",
  stops: readonly string[],
): string {
  return `linear-gradient(${direction}, ${stops.join(", ")})`;
}

/**
 * Builds the CSS gradient used for chat edge fades.
 * 채팅 가장자리 페이드에 사용할 CSS 그라디언트를 생성함.
 *
 * @param direction - Gradient direction. 그라디언트 방향.
 * @param curve - Fade curve name. 페이드 커브 이름.
 * @returns CSS linear-gradient value. CSS linear-gradient 값.
 */
export function getEdgeFadeGradient(
  direction: "to bottom" | "to top",
  curve: string,
): string {
  if (curve === "linear") {
    return formatLinearGradient(direction, LINEAR_FADE_STOPS);
  }
  if (curve === "ease-out") {
    return formatLinearGradient(direction, EASE_OUT_FADE_STOPS);
  }
  if (curve === "buffered") {
    return formatLinearGradient(direction, BUFFERED_FADE_STOPS);
  }
  return formatLinearGradient(direction, COSINE_FADE_STOPS);
}

/**
 * Svelte action that mirrors trusted plugin HTML into an element.
 * 신뢰된 플러그인 HTML을 요소에 반영하는 Svelte 액션.
 *
 * @param node - Target element. 대상 요소.
 * @param html - Initial HTML string. 초기 HTML 문자열.
 * @returns Action update handle. 액션 갱신 핸들.
 */
export function htmlContentAction(
  node: HTMLElement,
  html: string,
): { update: (nextHtml: string) => void } {
  node.innerHTML = html;
  return {
    update(nextHtml) {
      node.innerHTML = nextHtml;
    },
  };
}
