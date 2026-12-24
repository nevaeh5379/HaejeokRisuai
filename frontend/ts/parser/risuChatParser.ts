import { get } from "svelte/store";
import {
  createCbsEngine,
  hasCbsMarkup,
  type CbsCharacterEntry,
  type CbsContextOverrides,
  type CbsEngine,
  type CbsLoreBook,
  type CbsModule,
  type FunctionBlock,
  type RisuChatParserArg as StandaloneRisuChatParserArg,
} from "@risuai/cbs";
import type { ActiveChatView } from "../cbs";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { Message } from "@risuai/protocol/domain/database.ts";
import type { PresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
import { isNodeServer, isTauri } from "src/ts/core/platform";
import type { CharacterRuntimeFields } from "../character/characterParseFields";
import { appVer } from "../core/appVersion";
import { CurrentTriggerIdStore, selectedCharID } from "../core/stores.svelte";
import { getModelInfo } from "../model/modellist";
import { getChatVar, getGlobalChatVar, setChatVar } from "./chatVar.svelte";
import {
  currentCbsSettings,
  currentParserCharacter,
  currentParserMessages,
  currentParserModuleLorebooks,
  currentParserModules,
  currentParserPersonaPrompt,
  currentParserPreset,
  currentParserUserName,
  overrideParserContext,
  resolveActiveChatView,
  restoreParserContext,
  snapshotParserContext,
  swapParserUserName,
  type CbsConditions,
  type ParserModuleLorebooks,
  type ParserModules,
  type ParserSettingsView,
} from "./parserState.svelte";

export type { FunctionBlock };

export type RisuChatParserArg = {
  authorNoteContent?: string;
  chatID?: number;
  db?: ParserSettingsView;
  chara?: string | CharacterRuntimeFields | null;
  rmVar?: boolean;
  var?: { [key: string]: string };
  tokenizeAccurate?: boolean;
  consistantChar?: boolean;
  visualize?: boolean;
  role?: string;
  runVar?: boolean;
  functions?: Map<string, FunctionBlock>;
  callStack?: number;
  cbsConditions?: CbsConditions;
  chatTarget?: ChatExecutionTarget;
  triggerId?: string;
  presetSettings?: PresetSettings;
  chat?: ChatFields | ActiveChatView;
  messages?: Message[];
  userName?: string;
  personaPrompt?: string;
  modules?: ParserModules;
  moduleLorebooks?: ParserModuleLorebooks;
};

let cachedCharacterRef: ReturnType<typeof currentParserCharacter> = null;
let cachedCharacterList: readonly CbsCharacterEntry[] = [];
const EMPTY_CHARACTER_LIST: readonly CbsCharacterEntry[] = [];

function getCachedCharacters(): readonly CbsCharacterEntry[] {
  const char = currentParserCharacter();
  if (!char) {
    cachedCharacterRef = null;
    cachedCharacterList = EMPTY_CHARACTER_LIST;
    return EMPTY_CHARACTER_LIST;
  }
  if (char !== cachedCharacterRef) {
    cachedCharacterRef = char;
    cachedCharacterList = [char];
  }
  return cachedCharacterList;
}

function hasCharaObjectOverride(
  chara: RisuChatParserArg["chara"],
): boolean {
  return chara !== undefined && chara !== null && typeof chara !== "string";
}

function hasFullParserContextOverrides(arg: RisuChatParserArg): boolean {
  return (
    arg.db !== undefined ||
    arg.presetSettings !== undefined ||
    hasCharaObjectOverride(arg.chara) ||
    arg.chat !== undefined ||
    arg.messages !== undefined ||
    arg.personaPrompt !== undefined ||
    arg.modules !== undefined ||
    arg.moduleLorebooks !== undefined
  );
}

let frontendEngine: CbsEngine | null = null;

function getFrontendCbsEngine(): CbsEngine {
  if (frontendEngine) return frontendEngine;
  frontendEngine = createCbsEngine({
    getSettings: () => currentCbsSettings(),
    getPresetSettings: () => currentParserPreset(),
    getCharacters: getCachedCharacters,
    getActiveChat: (target) => resolveActiveChatView(target),
    getCurrentCharacter: () => currentParserCharacter(),
    getCurrentMessages: () => currentParserMessages(),
    getUserName: () => currentParserUserName(),
    getPersonaPrompt: () => currentParserPersonaPrompt(),
    getChatVar: (key, target) => getChatVar(key, target),
    setChatVar: (key, value, target) => setChatVar(key, value, target),
    getGlobalChatVar: (key, target) => getGlobalChatVar(key, target),
    getModules: (): readonly CbsModule[] => currentParserModules(),
    getModuleLorebooks: (): readonly CbsLoreBook[] =>
      currentParserModuleLorebooks(),
    getSelectedCharID: () => get(selectedCharID),
    getModelInfo: (model) => getModelInfo(model),
    callInternalFunction: () => "",
    getTriggerId: () => get(CurrentTriggerIdStore),
    getScreenWidth: () =>
      typeof window !== "undefined" ? window.innerWidth : 0,
    getScreenHeight: () =>
      typeof window !== "undefined" ? window.innerHeight : 0,
    getBrowserLanguage: () =>
      typeof navigator !== "undefined" ? navigator.language : "",
    isTauri,
    isNodeServer,
    isMobile: false,
    appVer,
    // Context overrides are managed directly by `risuChatParser` using `parserState.svelte.ts`.
    withOverrides: <T>(_overrides: CbsContextOverrides, fn: () => T): T => fn(),
  });
  return frontendEngine;
}

/**
 * Parses Risu CBS markup (`{{...}}`, `{{#block}}`, functions) into display text
 * using the frontend parser context and SQL-backed chat variables.
 * 프론트엔드 파서 컨텍스트와 SQL 기반 채팅 변수를 사용해
 * Risu CBS 마크업(`{{...}}`, `{{#block}}`, 함수)을 표시 텍스트로 파싱함.
 *
 * @param da - Raw markup text. 원본 마크업 텍스트.
 * @param arg - Optional parsing context options. 선택적 파싱 컨텍스트 옵션.
 * @returns Parsed text. 파싱된 텍스트.
 */
export function risuChatParser(
  da: string,
  arg: RisuChatParserArg = {},
): string {
  if (!da || !hasCbsMarkup(da)) return da;
  const engine = getFrontendCbsEngine();
  const engineArg: StandaloneRisuChatParserArg = arg;
  if (!hasFullParserContextOverrides(arg)) {
    if (arg.userName === undefined) {
      return engine.parse(da, engineArg);
    }
    const prevUserName = swapParserUserName(arg.userName);
    try {
      return engine.parse(da, engineArg);
    } finally {
      swapParserUserName(prevUserName);
    }
  }
  const snapshot = snapshotParserContext();
  overrideParserContext({
    db: arg.db,
    presetSettings: arg.presetSettings,
    chara: arg.chara,
    chat: arg.chat,
    messages: arg.messages,
    userName: arg.userName,
    personaPrompt: arg.personaPrompt,
    modules: arg.modules,
    moduleLorebooks: arg.moduleLorebooks,
  });
  try {
    return engine.parse(da, engineArg);
  } finally {
    restoreParserContext(snapshot);
  }
}
