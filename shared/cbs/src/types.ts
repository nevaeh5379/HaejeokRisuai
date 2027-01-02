import { calcString } from "./calc";
import {
  dateTimeFormat,
  makeArray,
  parseArray,
  parseDict,
  pickHashRand,
  safeStructuredClone,
  type CbsArray,
  type CbsDict,
} from "./utils";

export type { CbsArray, CbsDict, CbsPrimitive } from "./utils";

export const CBS_MODEL_FORMAT = {
  OpenAICompatible: 0,
  Anthropic: 2,
  AnthropicLegacy: 3,
} as const;

export const CBS_MODEL_FLAGS = {
  hasPrefill: 4,
} as const;

export type CbsConditions = {
  firstmsg?: boolean;
  chatRole?: string;
};

export interface CbsChatTarget {
  characterId: string;
  chatId: string;
  authorNoteContent?: string;
  globalVariables?: Record<string, string>;
}

export type CbsMessage = {
  role: string;
  data: string;
  saying?: string;
  time?: number;
  chatId?: string;
};

export interface CbsLoreBook {
  key: string;
  secondkey: string;
  insertorder: number;
  comment: string;
  content: string;
  mode: "multiple" | "constant" | "normal" | "child" | "folder";
  alwaysActive: boolean;
  selective: boolean;
  extentions?: {
    risu_case_sensitive: boolean;
  };
  activationPercent?: number;
  loreCache?: {
    key: string;
    data: string[];
  };
  useRegex?: boolean;
  bookVersion?: number;
  id?: string;
  folder?: string;
}

export type CbsAssetTuple = readonly [string, string, ...string[]];

export type CbsCharacter = {
  type?: "character";
  chaId: string;
  name: string;
  nickname?: string;
  desc: string;
  personality: string;
  scenario: string;
  exampleMessage: string;
  firstMessage: string;
  alternateGreetings: readonly string[];
  globalLore: readonly CbsLoreBook[];
  emotionImages: readonly [string, string][];
  additionalAssets?: readonly CbsAssetTuple[];
  prebuiltAssetCommand?: boolean;
  prebuiltAssetExclude?: readonly string[];
};

export type CbsGroupCharacter = {
  type: "group";
  chaId: string;
  name: string;
};

export type CbsCharacterEntry = CbsCharacter | CbsGroupCharacter;

export type CbsChatFields = {
  id?: string;
  position?: number;
  fmIndex?: number;
  note?: string;
  globalAuthorNoteId?: string;
  localLore?: readonly CbsLoreBook[];
};

export type ActiveChatView = CbsChatFields & {
  message: readonly CbsMessage[];
  messageOffset?: number;
};

export type CbsModule = {
  namespace?: string;
  assets?: readonly CbsAssetTuple[];
};

export type CbsPromptTemplateItem = {
  type: string;
  defaultText?: string;
};

export type SettingsState = {
  language: string;
  jailbreakToggle?: boolean;
};

export type PresetState = {
  aiModel: string;
  subModel: string;
  maxContext: number;
  mainPrompt: string;
  jailbreak: string;
  globalNote: string;
  promptTemplate?: readonly CbsPromptTemplateItem[] | null;
};

export type CbsModelInfo = {
  id: string;
  name: string;
  shortName?: string;
  internalID?: string;
  provider: number;
  flags: readonly number[];
  format: number;
  tokenizer: number;
};

export type matcherArg = {
  authorNoteContent?: string;
  chatID: number;
  db: SettingsState;
  chara: CbsCharacter | string | null;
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
  chatTarget?: CbsChatTarget;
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
  getCharacters: () => readonly CbsCharacterEntry[];
  getActiveChat: (target?: CbsChatTarget) => ActiveChatView | undefined;
  getUserName: (target?: CbsChatTarget) => string;
  getPersonaPrompt: (target?: CbsChatTarget) => string;
  risuChatParser: (text: string, arg: matcherArg) => string;
  makeArray: (arr: CbsArray) => string;
  safeStructuredClone: <T>(obj: T) => T;
  parseArray: (str: string) => CbsArray;
  parseDict: (str: string) => CbsDict;
  getChatVar: (key: string, target?: CbsChatTarget) => string;
  setChatVar: (key: string, value: string, target?: CbsChatTarget) => void;
  getGlobalChatVar: (key: string, target?: CbsChatTarget) => string;
  calcString: (str: string) => number;
  dateTimeFormat: (format: string, timestamp?: number) => string;
  getModules: (character?: CbsCharacterEntry) => readonly CbsModule[];
  getModuleLorebooks: (
    character?: CbsCharacterEntry,
    overrideIds?: string[],
    chat?: CbsChatFields | ActiveChatView,
  ) => readonly CbsLoreBook[];
  pickHashRand: (seed: number, hash: string) => number;
  getSelectedCharID: () => number;
  getModelInfo: (model: string) => CbsModelInfo;
  callInternalFunction: (args: string[]) => string;
  getTriggerId?: () => string | null | undefined;
  getScreenWidth?: () => number;
  getScreenHeight?: () => number;
  getBrowserLanguage?: () => string;
  isTauri: boolean;
  isNodeServer: boolean;
  isMobile: boolean;
  appVer: string;
};

export const DEFAULT_CBS_SETTINGS: SettingsState = {
  language: "en",
  jailbreakToggle: false,
};

export const DEFAULT_CBS_PRESET: PresetState = {
  aiModel: "",
  subModel: "",
  maxContext: 4000,
  mainPrompt: "",
  jailbreak: "",
  globalNote: "",
};

export const DEFAULT_CBS_MODEL_INFO: CbsModelInfo = {
  id: "placeholder",
  name: "Placeholder Model",
  shortName: "Placeholder",
  internalID: "placeholder",
  format: CBS_MODEL_FORMAT.OpenAICompatible,
  provider: 0,
  tokenizer: 0,
  flags: [],
};

export const defaultCBSRegisterArg: CBSRegisterArg = {
  registerFunction: () => {
    throw new Error("registerFunction not implemented");
  },
  getSettings: () => DEFAULT_CBS_SETTINGS,
  getPresetSettings: () => DEFAULT_CBS_PRESET,
  getCharacters: () => [],
  getActiveChat: () => undefined,
  getUserName: () => "User",
  getPersonaPrompt: () => "",
  risuChatParser: (text: string) => text,
  makeArray: makeArray,
  safeStructuredClone: safeStructuredClone,
  parseArray,
  parseDict,
  getChatVar: () => "",
  setChatVar: () => {},
  getGlobalChatVar: () => "",
  calcString: calcString,
  dateTimeFormat: dateTimeFormat,
  getModules: () => [],
  getModuleLorebooks: () => [],
  pickHashRand: pickHashRand,
  getSelectedCharID: () => 0,
  callInternalFunction: () => "",
  getTriggerId: () => null,
  getScreenWidth: () => 0,
  getScreenHeight: () => 0,
  getBrowserLanguage: () => "",
  isTauri: false,
  isNodeServer: false,
  isMobile: false,
  appVer: "0.0.0",
  getModelInfo: () => DEFAULT_CBS_MODEL_INFO,
};
