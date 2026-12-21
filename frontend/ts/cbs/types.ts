import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type {
  DatabaseSettings,
  groupChat,
  loreBook,
  Message,
} from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type { RisuModule } from "@risuai/protocol/domain/modules.ts";
import type { PresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
import { LLMFormat, LLMProvider, LLMTokenizer, type LLMModel } from "../model/types";
import type { CbsConditions } from "../parser/parser.svelte";
import { safeStructuredClone } from "../util/polyfill";
import type { ChatExecutionTarget } from "../process/request/requestContracts";
import { parseJsonObject, parseJsonValue } from "@risuai/protocol/jsonValue.ts";

export type ActiveChatView = ChatFields & { message: Message[] };

export type SettingsState = DatabaseSettings & {
  language: string;
  jailbreakToggle?: boolean;
};

export type PresetState = PresetSettings;

export type matcherArg = {
  authorNoteContent?: string;
  chatID: number;
  db: SettingsState;
  chara: CharacterFields | character | string | null;
  rmVar: boolean;
  var?: { [key: string]: string };
  tokenizeAccurate?: boolean;
  consistantChar?: boolean;
  displaying?: boolean;
  role?: string;
  runVar?: boolean;
  funcName?: string;
  text?: string;
  recursiveCount?: number;
  lowLevelAccess?: boolean;
  cbsConditions: CbsConditions;
  triggerId?: string;
  chatTarget?: ChatExecutionTarget;
  getNested?: () => string[];
  setNestedRoot?: (val: string) => void;
};

export type RegisterCallbackResult =
  | {
      text: string;
      var: { [key: string]: string };
    }
  | string
  | null;

export type RegisterCallback = (
  str: string,
  matcherArg: matcherArg,
  args: string[],
  vars: { [key: string]: string } | null,
) => RegisterCallbackResult;

export type CBSDeprecatedInfo = {
  message: string;
  since?: string;
  replacement?: string;
};

export type CBSRegisterEntry = {
  name: string;
  callback: RegisterCallback | "doc_only";
  alias: string[];
  description: string;
  deprecated?: CBSDeprecatedInfo;
  internalOnly?: boolean;
};

export type CBSRegisterArg = {
  registerFunction: (arg: CBSRegisterEntry) => void | Promise<void>;
  getSettings: () => SettingsState;
  getPresetSettings: () => PresetState;
  getCharacters: () => (CharacterFields | character | groupChat)[];
  getActiveChat: (target?: ChatExecutionTarget) => ActiveChatView | undefined;
  getUserName: (target?: ChatExecutionTarget) => string;
  getPersonaPrompt: (target?: ChatExecutionTarget) => string;
  risuChatParser: (text: string, arg: matcherArg) => string;
  makeArray: (arr: JsonValue[]) => string;
  safeStructuredClone: <T>(obj: T) => T;
  parseArray: (str: string) => JsonValue[];
  parseDict: (str: string) => JsonObject;
  getChatVar: (key: string, target?: ChatExecutionTarget) => string;
  setChatVar: (
    key: string,
    value: string,
    target?: ChatExecutionTarget,
  ) => void;
  getGlobalChatVar: (key: string, target?: ChatExecutionTarget) => string;
  calcString: (str: string) => number;
  dateTimeFormat: (format: string, timestamp?: number) => string;
  getModules: (
    character?: CharacterFields | character | groupChat,
  ) => RisuModule[];
  getModuleLorebooks: (
    character?: CharacterFields | character | groupChat,
    overrideIds?: string[],
    chat?: ChatFields | ActiveChatView,
  ) => loreBook[];
  pickHashRand: (seed: number, hash: string) => number;
  getSelectedCharID: () => number;
  getModelInfo: (model: string) => LLMModel;
  callInternalFunction: (args: string[]) => string;
  isTauri: boolean;
  isNodeServer: boolean;
  isMobile: boolean;
  appVer: string;
};

export const defaultCBSRegisterArg: CBSRegisterArg = {
  registerFunction: () => {
    throw new Error("registerFunction not implemented");
  },
  getSettings: () => {
    throw new Error("getSettings not implemented");
  },
  getPresetSettings: () => {
    throw new Error("getPresetSettings not implemented");
  },
  getCharacters: () => [],
  getActiveChat: () => undefined,
  getUserName: () => "placeholder_user",
  getPersonaPrompt: () => "placeholder_persona",
  risuChatParser: (text: string) => text,
  makeArray: (arr: JsonValue[]) => JSON.stringify(arr),
  safeStructuredClone: safeStructuredClone,
  parseArray: (str: string) => {
    try {
      const parsed: unknown = JSON.parse(str);
      const value = parseJsonValue(parsed);
      return Array.isArray(value) ? value : [];
    } catch {
      return [];
    }
  },
  parseDict: (str: string) => {
    try {
      const parsed: unknown = JSON.parse(str);
      return parseJsonObject(parsed) ?? {};
    } catch {
      return {};
    }
  },
  getChatVar: () => "",
  setChatVar: () => {},
  getGlobalChatVar: () => "",
  calcString: () => 0,
  dateTimeFormat: (_format: string, timestamp?: number) => {
    const date = timestamp ? new Date(timestamp * 1000) : new Date();
    return date.toISOString();
  },
  getModules: () => [],
  getModuleLorebooks: () => [],
  pickHashRand: () => Math.random(),
  getSelectedCharID: () => 0,
  callInternalFunction: () => "",
  isTauri: false,
  isNodeServer: false,
  isMobile: false,
  appVer: "0.0.0",
  getModelInfo: (): LLMModel => ({
    id: "placeholder",
    name: "Placeholder Model",
    shortName: "Placeholder",
    internalID: "placeholder",
    format: LLMFormat.OpenAICompatible,
    provider: LLMProvider.OpenAI,
    tokenizer: LLMTokenizer.Unknown,
    flags: [],
    parameters: [],
  }),
};
