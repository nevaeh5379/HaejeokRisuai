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

function hasMessages(
  chat: CbsChatFields | ActiveChatView,
): ActiveChatView | null {
  return "message" in chat && Array.isArray(chat.message) ? chat : null;
}

function toCharacterList(
  chara: CbsCharacterEntry | null,
): readonly CbsCharacterEntry[] {
  return chara ? [chara] : [];
}

function extractOverrideCharacter(
  chara: CbsContextOverrides["chara"],
): CbsCharacterEntry | undefined {
  return chara !== undefined && chara !== null && typeof chara !== "string"
    ? chara
    : undefined;
}

function findOverride<K extends keyof CbsContextOverrides>(
  stack: readonly CbsContextOverrides[],
  key: K,
): CbsContextOverrides[K] | undefined {
  for (let i = stack.length - 1; i >= 0; i--) {
    const value = stack[i][key];
    if (value !== undefined) return value;
  }
  return undefined;
}

/**
 * Finds the nearest object-character override on the override stack.
 * 재정의 스택에서 가장 가까운 객체 캐릭터 재정의 항목을 찾음.
 *
 * @param stack - Active context override stack. 활성 컨텍스트 재정의 스택.
 * @returns Overridden character entry, or `undefined` when absent. 재정의된 캐릭터 항목, 없으면 `undefined`.
 */
function findOverrideCharacter(
  stack: readonly CbsContextOverrides[],
): CbsCharacterEntry | undefined {
  for (let i = stack.length - 1; i >= 0; i--) {
    const chara = extractOverrideCharacter(stack[i].chara);
    if (chara) return chara;
  }
  return undefined;
}

function createVarStoreHost(options: CbsHostOptions): Pick<
  CbsRuntimeHost,
  "getChatVar" | "setChatVar" | "getGlobalChatVar"
> {
  const chatVars = new Map<string, string>(
    Object.entries(options.initialChatVars ?? {}),
  );
  const globalVars = new Map<string, string>(
    Object.entries(options.initialGlobalVars ?? {}),
  );
  return {
    getChatVar: options.getChatVar ?? ((key) => chatVars.get(key) ?? ""),
    setChatVar:
      options.setChatVar ??
      ((key, value) => {
        chatVars.set(key, value);
      }),
    getGlobalChatVar:
      options.getGlobalChatVar ??
      ((key, target) =>
        target?.globalVariables?.[key] ?? globalVars.get(key) ?? ""),
  };
}

const DEFAULT_STATIC_HOST_FIELDS: Omit<
  CbsRuntimeHost,
  | "getCharacters"
  | "getCurrentCharacter"
  | "getCurrentMessages"
  | "getChatVar"
  | "setChatVar"
  | "getGlobalChatVar"
  | "withOverrides"
> = {
  getSettings: () => DEFAULT_CBS_SETTINGS,
  getPresetSettings: () => DEFAULT_CBS_PRESET,
  getActiveChat: () => undefined,
  getUserName: () => "User",
  getPersonaPrompt: () => "",
  getModules: () => [],
  getModuleLorebooks: () => [],
  getSelectedCharID: () => 0,
  getModelInfo: () => DEFAULT_CBS_MODEL_INFO,
  callInternalFunction: () => "",
  getTriggerId: () => null,
  getScreenWidth: () => 0,
  getScreenHeight: () => 0,
  getBrowserLanguage: () => "",
  isTauri: false,
  isNodeServer: false,
  isMobile: false,
  appVer: "0.0.0",
};

function pickDefinedHostOptions(
  options: CbsHostOptions,
): Partial<CbsRuntimeHost> {
  const result: Partial<CbsRuntimeHost> = {};
  if (options.getSettings) result.getSettings = options.getSettings;
  if (options.getPresetSettings) result.getPresetSettings = options.getPresetSettings;
  if (options.getActiveChat) result.getActiveChat = options.getActiveChat;
  if (options.getUserName) result.getUserName = options.getUserName;
  if (options.getPersonaPrompt) result.getPersonaPrompt = options.getPersonaPrompt;
  if (options.getModules) result.getModules = options.getModules;
  if (options.getModuleLorebooks) result.getModuleLorebooks = options.getModuleLorebooks;
  if (options.getSelectedCharID) result.getSelectedCharID = options.getSelectedCharID;
  return result;
}

function pickDefinedRuntimeOptions(
  options: CbsHostOptions,
): Partial<CbsRuntimeHost> {
  const result: Partial<CbsRuntimeHost> = {};
  if (options.getModelInfo) result.getModelInfo = options.getModelInfo;
  if (options.callInternalFunction) result.callInternalFunction = options.callInternalFunction;
  if (options.getTriggerId) result.getTriggerId = options.getTriggerId;
  if (options.getScreenWidth) result.getScreenWidth = options.getScreenWidth;
  if (options.getScreenHeight) result.getScreenHeight = options.getScreenHeight;
  if (options.getBrowserLanguage) result.getBrowserLanguage = options.getBrowserLanguage;
  return result;
}

function pickDefinedEnvOptions(
  options: CbsHostOptions,
): Partial<CbsRuntimeHost> {
  const result: Partial<CbsRuntimeHost> = {};
  if (options.isTauri !== undefined) result.isTauri = options.isTauri;
  if (options.isNodeServer !== undefined) result.isNodeServer = options.isNodeServer;
  if (options.isMobile !== undefined) result.isMobile = options.isMobile;
  if (options.appVer !== undefined) result.appVer = options.appVer;
  return result;
}

function createBaseHost(options: CbsHostOptions): CbsRuntimeHost {
  const getCurrentCharacter =
    options.getCurrentCharacter ??
    (() => options.getCharacters?.().at(0) ?? null);
  const getActiveChat =
    options.getActiveChat ?? DEFAULT_STATIC_HOST_FIELDS.getActiveChat;
  return {
    ...DEFAULT_STATIC_HOST_FIELDS,
    ...pickDefinedHostOptions(options),
    ...pickDefinedRuntimeOptions(options),
    ...pickDefinedEnvOptions(options),
    ...createVarStoreHost(options),
    getCharacters:
      options.getCharacters ?? (() => toCharacterList(getCurrentCharacter())),
    getCurrentCharacter,
    getCurrentMessages:
      options.getCurrentMessages ?? (() => getActiveChat()?.message),
    withOverrides: options.withOverrides,
  };
}

function resolveOverriddenActiveChat(
  stack: readonly CbsContextOverrides[],
  base: CbsRuntimeHost,
  target?: CbsChatTarget,
): ActiveChatView | undefined {
  const overrideChat = findOverride(stack, "chat");
  const overrideMessages = findOverride(stack, "messages");
  if (overrideChat) {
    if (overrideMessages) return { ...overrideChat, message: overrideMessages };
    const existingView = hasMessages(overrideChat);
    if (existingView) return existingView;
    return { ...overrideChat, message: base.getCurrentMessages() ?? [] };
  }
  if (overrideMessages) {
    const baseChat = base.getActiveChat(target);
    return baseChat
      ? { ...baseChat, message: overrideMessages }
      : { message: overrideMessages };
  }
  return base.getActiveChat(target);
}

function resolveOverriddenCharacter(
  stack: readonly CbsContextOverrides[],
  base: CbsRuntimeHost,
): CbsCharacterEntry | null {
  return findOverrideCharacter(stack) ?? base.getCurrentCharacter();
}

function resolveOverriddenMessages(
  stack: readonly CbsContextOverrides[],
  base: CbsRuntimeHost,
): readonly CbsMessage[] | undefined {
  const overrideMessages = findOverride(stack, "messages");
  if (overrideMessages !== undefined) return overrideMessages;
  const overrideChat = findOverride(stack, "chat");
  const view = overrideChat ? hasMessages(overrideChat) : null;
  return view ? view.message : base.getCurrentMessages();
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
  const base = createBaseHost(options);
  const stack: CbsContextOverrides[] = [];

  return {
    ...base,
    getSettings: () => findOverride(stack, "db") ?? base.getSettings(),
    getPresetSettings: () =>
      findOverride(stack, "presetSettings") ?? base.getPresetSettings(),
    getCharacters: () => {
      const overrideChar = findOverrideCharacter(stack);
      return overrideChar
        ? toCharacterList(overrideChar)
        : base.getCharacters();
    },
    getActiveChat: (target) => resolveOverriddenActiveChat(stack, base, target),
    getCurrentCharacter: () => resolveOverriddenCharacter(stack, base),
    getCurrentMessages: () => resolveOverriddenMessages(stack, base),
    getUserName: (target) =>
      findOverride(stack, "userName") ?? base.getUserName(target),
    getPersonaPrompt: (target) =>
      findOverride(stack, "personaPrompt") ?? base.getPersonaPrompt(target),
    getModules: (character) =>
      findOverride(stack, "modules") ?? base.getModules(character),
    getModuleLorebooks: (character, overrideIds, chat) =>
      findOverride(stack, "moduleLorebooks") ??
      base.getModuleLorebooks(character, overrideIds, chat),
    withOverrides:
      base.withOverrides ??
      (<T>(overrides: CbsContextOverrides, fn: () => T): T => {
        stack.push(overrides);
        try {
          return fn();
        } finally {
          stack.pop();
        }
      }),
  };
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

/**
 * Resolves the display name for the active character or a per-call override.
 * 활성 캐릭터 또는 호출별 재정의의 표시 이름을 결정함.
 *
 * @param host - Active CBS runtime host. 활성 CBS 런타임 호스트.
 * @param consistantChar - Whether consistent character mode is enabled. 일관 캐릭터 모드 활성화 여부.
 * @param chara - Optional character override. 선택적 캐릭터 재정의.
 * @returns Resolved display name. 결정된 표시 이름.
 */
export function resolveCbsCharacterName(
  host: CbsRuntimeHost,
  consistantChar: boolean | undefined,
  chara: CbsCharacterEntry | string | null | undefined,
): string {
  if (consistantChar) return "botname";
  if (chara) return resolveCharacterDisplayName(chara);
  return resolveCharacterDisplayName(host.getCurrentCharacter());
}
