import type {
  ActiveChatView,
  CbsCharacter,
  CbsCharacterEntry,
  CbsChatFields,
  CbsChatTarget,
  CbsLoreBook,
  CbsMessage,
  CbsModelInfo,
  CbsModule,
  PresetState,
  SettingsState,
} from "../types";
import {
  DEFAULT_CBS_MODEL_INFO,
  DEFAULT_CBS_PRESET,
  DEFAULT_CBS_SETTINGS,
} from "../types";

export type CbsContextOverrides = {
  db?: SettingsState;
  presetSettings?: PresetState;
  chara?: string | CbsCharacterEntry | null;
  chat?: CbsChatFields | ActiveChatView;
  messages?: readonly CbsMessage[];
  userName?: string;
  personaPrompt?: string;
  modules?: readonly CbsModule[];
  moduleLorebooks?: readonly CbsLoreBook[];
};

export type CbsRuntimeHost = {
  getSettings: () => SettingsState;
  getPresetSettings: () => PresetState;
  getCharacters: () => readonly CbsCharacterEntry[];
  getActiveChat: (target?: CbsChatTarget) => ActiveChatView | undefined;
  getCurrentCharacter: () => CbsCharacterEntry | null;
  getCurrentMessages: () => readonly CbsMessage[] | undefined;
  getUserName: (target?: CbsChatTarget) => string;
  getPersonaPrompt: (target?: CbsChatTarget) => string;
  getChatVar: (key: string, target?: CbsChatTarget) => string;
  setChatVar: (key: string, value: string, target?: CbsChatTarget) => void;
  getGlobalChatVar: (key: string, target?: CbsChatTarget) => string;
  getModules: (character?: CbsCharacterEntry) => readonly CbsModule[];
  getModuleLorebooks: (
    character?: CbsCharacterEntry,
    overrideIds?: string[],
    chat?: CbsChatFields | ActiveChatView,
  ) => readonly CbsLoreBook[];
  getSelectedCharID: () => number;
  getModelInfo: (model: string) => CbsModelInfo;
  callInternalFunction: (args: string[]) => string;
  getTriggerId: () => string | null;
  getScreenWidth: () => number;
  getScreenHeight: () => number;
  getBrowserLanguage: () => string;
  isTauri: boolean;
  isNodeServer: boolean;
  isMobile: boolean;
  appVer: string;
  withOverrides?: <T>(overrides: CbsContextOverrides, fn: () => T) => T;
};

export type CbsHostOptions = Partial<CbsRuntimeHost> & {
  initialChatVars?: Record<string, string>;
  initialGlobalVars?: Record<string, string>;
};

/**
 * Checks whether a chat value already includes a `message` array.
 * 채팅 객체에 `message` 배열이 이미 포함되어 있는지 확인함.
 *
 * @param chat - Candidate chat object. 확인할 채팅 객체.
 * @returns `true` if `chat` is an `ActiveChatView`. `ActiveChatView`이면 `true`.
 */
function hasMessages(
  chat: CbsChatFields | ActiveChatView,
): ActiveChatView | null {
  return "message" in chat && Array.isArray(chat.message) ? chat : null;
}

/**
 * Builds an active character list from a nullable character entry.
 * null 가능한 캐릭터 항목에서 캐릭터 목록 배열을 생성함.
 *
 * @param chara - Active character or `null`. 활성 캐릭터 또는 `null`.
 * @returns Single-element or empty array. 단일 원소 배열 또는 빈 배열.
 */
function toCharacterList(
  chara: CbsCharacterEntry | null,
): readonly CbsCharacterEntry[] {
  return chara ? [chara] : [];
}

/**
 * Extracts a character object from an override value when present.
 * 재정의 값에 캐릭터 객체가 있으면 추출함.
 *
 * @param chara - Override character value. 재정의 캐릭터 값.
 * @returns Character entry or `undefined`. 캐릭터 항목 또는 `undefined`.
 */
function extractOverrideCharacter(
  chara: CbsContextOverrides["chara"],
): CbsCharacterEntry | undefined {
  return chara !== undefined && chara !== null && typeof chara !== "string"
    ? chara
    : undefined;
}

/**
 * Creates a standalone, in-memory `CbsRuntimeHost` that works with zero configuration
 * and supports per-call scoped overrides without mutating global state.
 * 별도 설정 없이 즉시 동작하며 전역 상태를 오염시키지 않고 호출 단위 컨텍스트 재정의를 지원하는
 * 독립형 인메모리 `CbsRuntimeHost`를 생성함.
 *
 * @param options - Optional host callbacks and initial variable maps. 선택적 호스트 콜백 및 초기 변수 맵.
 * @returns Complete `CbsRuntimeHost` instance. 완성된 `CbsRuntimeHost` 인스턴스.
 */
export function createDefaultCbsHost(
  options: CbsHostOptions = {},
): CbsRuntimeHost {
  const chatVars = new Map<string, string>(
    Object.entries(options.initialChatVars ?? {}),
  );
  const globalVars = new Map<string, string>(
    Object.entries(options.initialGlobalVars ?? {}),
  );
  const overrideStack: CbsContextOverrides[] = [];

  const findOverride = <K extends keyof CbsContextOverrides>(
    key: K,
  ): CbsContextOverrides[K] | undefined => {
    for (let i = overrideStack.length - 1; i >= 0; i--) {
      const value = overrideStack[i][key];
      if (value !== undefined) return value;
    }
    return undefined;
  };

  const baseGetSettings =
    options.getSettings ?? (() => DEFAULT_CBS_SETTINGS);
  const baseGetPreset =
    options.getPresetSettings ?? (() => DEFAULT_CBS_PRESET);
  const baseGetCurrentCharacter =
    options.getCurrentCharacter ??
    (() => options.getCharacters?.().at(0) ?? null);
  const baseGetCharacters =
    options.getCharacters ?? (() => toCharacterList(baseGetCurrentCharacter()));
  const baseGetActiveChat = options.getActiveChat ?? (() => undefined);
  const baseGetCurrentMessages =
    options.getCurrentMessages ?? (() => baseGetActiveChat()?.message);
  const baseGetUserName = options.getUserName ?? (() => "User");
  const baseGetPersonaPrompt = options.getPersonaPrompt ?? (() => "");
  const baseGetChatVar =
    options.getChatVar ?? ((key: string) => chatVars.get(key) ?? "");
  const baseSetChatVar =
    options.setChatVar ??
    ((key: string, value: string) => {
      chatVars.set(key, value);
    });
  const baseGetGlobalChatVar =
    options.getGlobalChatVar ??
    ((key: string, target?: CbsChatTarget) =>
      target?.globalVariables?.[key] ?? globalVars.get(key) ?? "");
  const baseGetModules = options.getModules ?? (() => []);
  const baseGetModuleLorebooks = options.getModuleLorebooks ?? (() => []);
  const baseGetSelectedCharID = options.getSelectedCharID ?? (() => 0);
  const baseGetModelInfo =
    options.getModelInfo ?? (() => DEFAULT_CBS_MODEL_INFO);
  const baseCallInternalFunction = options.callInternalFunction ?? (() => "");
  const baseGetTriggerId = options.getTriggerId ?? (() => null);
  const baseGetScreenWidth = options.getScreenWidth ?? (() => 0);
  const baseGetScreenHeight = options.getScreenHeight ?? (() => 0);
  const baseGetBrowserLanguage = options.getBrowserLanguage ?? (() => "");

  const getCurrentCharacter = (): CbsCharacterEntry | null => {
    for (let i = overrideStack.length - 1; i >= 0; i--) {
      const chara = extractOverrideCharacter(overrideStack[i].chara);
      if (chara) return chara;
    }
    return baseGetCurrentCharacter();
  };

  const getActiveChat = (target?: CbsChatTarget): ActiveChatView | undefined => {
    const overrideChat = findOverride("chat");
    const overrideMessages = findOverride("messages");
    if (overrideChat) {
      const existingView = hasMessages(overrideChat);
      if (overrideMessages) {
        return { ...overrideChat, message: overrideMessages };
      }
      if (existingView) return existingView;
      return { ...overrideChat, message: baseGetCurrentMessages() ?? [] };
    }
    if (overrideMessages) {
      const base = baseGetActiveChat(target);
      return base
        ? { ...base, message: overrideMessages }
        : { message: overrideMessages };
    }
    return baseGetActiveChat(target);
  };

  const getCurrentMessages = (): readonly CbsMessage[] | undefined => {
    const overrideMessages = findOverride("messages");
    if (overrideMessages !== undefined) return overrideMessages;
    const overrideChat = findOverride("chat");
    if (overrideChat) {
      const view = hasMessages(overrideChat);
      if (view) return view.message;
    }
    return baseGetCurrentMessages();
  };

  const host: CbsRuntimeHost = {
    getSettings: () => findOverride("db") ?? baseGetSettings(),
    getPresetSettings: () => findOverride("presetSettings") ?? baseGetPreset(),
    getCharacters: () => {
      const overrideChar = getCurrentCharacter();
      if (overrideStack.length > 0 && overrideChar) {
        return toCharacterList(overrideChar);
      }
      return baseGetCharacters();
    },
    getActiveChat,
    getCurrentCharacter,
    getCurrentMessages,
    getUserName: (target) =>
      findOverride("userName") ?? baseGetUserName(target),
    getPersonaPrompt: (target) =>
      findOverride("personaPrompt") ?? baseGetPersonaPrompt(target),
    getChatVar: baseGetChatVar,
    setChatVar: baseSetChatVar,
    getGlobalChatVar: baseGetGlobalChatVar,
    getModules: (character) =>
      findOverride("modules") ?? baseGetModules(character),
    getModuleLorebooks: (character, overrideIds, chat) =>
      findOverride("moduleLorebooks") ??
      baseGetModuleLorebooks(character, overrideIds, chat),
    getSelectedCharID: baseGetSelectedCharID,
    getModelInfo: baseGetModelInfo,
    callInternalFunction: baseCallInternalFunction,
    getTriggerId: baseGetTriggerId,
    getScreenWidth: baseGetScreenWidth,
    getScreenHeight: baseGetScreenHeight,
    getBrowserLanguage: baseGetBrowserLanguage,
    isTauri: options.isTauri ?? false,
    isNodeServer: options.isNodeServer ?? false,
    isMobile: options.isMobile ?? false,
    appVer: options.appVer ?? "0.0.0",
    withOverrides:
      options.withOverrides ??
      (<T>(overrides: CbsContextOverrides, fn: () => T): T => {
        overrideStack.push(overrides);
        try {
          return fn();
        } finally {
          overrideStack.pop();
        }
      }),
  };

  return host;
}

/**
 * Resolves a character's display name (nickname or name) from a character entry.
 * 캐릭터 항목에서 표시 이름(별명 또는 이름)을 추출함.
 *
 * @param chara - Character entry or `null`. 캐릭터 항목 또는 `null`.
 * @returns Character name or `"botname"`. 캐릭터 이름 또는 `"botname"`.
 */
export function resolveCharacterDisplayName(
  chara: CbsCharacterEntry | CbsCharacter | string | null | undefined,
): string {
  if (!chara) return "botname";
  if (typeof chara === "string") return chara;
  if (chara.type === "group") return chara.name || "botname";
  return chara.nickname || chara.name || "botname";
}
