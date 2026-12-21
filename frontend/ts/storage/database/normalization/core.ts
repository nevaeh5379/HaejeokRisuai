import {
  defaultJailbreak,
  defaultMainPrompt,
} from "@risuai/protocol/domain/defaultPrompts.ts";
import type { DatabaseSettings as Database } from "@risuai/protocol/domain/database.ts";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";
import { normalizePromptTemplate } from "../../presets/promptTemplateNormalization";
import {
  defaultBoolean,
  defaultNumber,
  defaultPicklist,
  defaultString,
  parseDefaults,
} from "@risuai/protocol/domain/valibotDefaults.ts";

const coreScalarDefaults = {
  apiType: defaultString("gemini-3-flash-preview"),
  openAIKey: defaultString(),
  mainPrompt: defaultString(defaultMainPrompt),
  jailbreak: defaultString(defaultJailbreak),
  globalNote: defaultString(),
  temperature: defaultNumber(80),
  maxContext: defaultNumber(4000),
  maxResponse: defaultNumber(500),
  frequencyPenalty: defaultNumber(70),
  PresensePenalty: defaultNumber(70),
  aiModel: defaultString("gemini-3-flash-preview"),
  jailbreakToggle: defaultBoolean(false),
  loreBookDepth: defaultNumber(5),
  loreBookToken: defaultNumber(800),
  additionalPrompt: defaultString(
    "The assistant must act as {{char}}. user is {{user}}.",
  ),
  descriptionPrefix: defaultString("description of {{char}}: "),
  forceReplaceUrl: defaultString(),
  language: defaultString("en"),
  swipe: defaultBoolean(true),
  translator: defaultString(),
  translatorMaxResponse: defaultNumber(1000),
  currentPluginProvider: defaultString(),
  zoomsize: defaultNumber(100),
  customBackground: defaultString(),
  textgenWebUIStreamURL: defaultString("wss://localhost/api/"),
  textgenWebUIBlockingURL: defaultString("https://localhost/api/"),
  autoTranslate: defaultBoolean(false),
  fullScreen: defaultBoolean(false),
  playMessage: defaultBoolean(false),
  iconsize: defaultNumber(100),
  theme: defaultString(),
  uiTheme: defaultString("default"),
  autoHideAndroidNavigationBar: defaultBoolean(false),
  autoHideAndroidNavigationBarInSidebar: defaultBoolean(false),
  linuxWindowDecoration: defaultPicklist(["ssd", "csd"], "ssd"),
  linuxCsdSidebarOpacity: defaultNumber(94),
  macosSidebarTransparency: defaultBoolean(true),
  macosNativeSidebarBlur: defaultBoolean(false),
  macosSidebarOpacity: defaultNumber(0),
  subModel: defaultString("gemini-3-flash-preview"),
  waifuWidth: defaultNumber(100),
  waifuWidth2: defaultNumber(100),
  emotionPrompt: defaultString(),
  proxyKey: defaultString(),
};

const coreScalarKeys = [
  "apiType",
  "openAIKey",
  "mainPrompt",
  "jailbreak",
  "globalNote",
  "temperature",
  "maxContext",
  "maxResponse",
  "frequencyPenalty",
  "PresensePenalty",
  "aiModel",
  "jailbreakToggle",
  "loreBookDepth",
  "loreBookToken",
  "additionalPrompt",
  "descriptionPrefix",
  "forceReplaceUrl",
  "language",
  "swipe",
  "translator",
  "translatorMaxResponse",
  "currentPluginProvider",
  "zoomsize",
  "customBackground",
  "textgenWebUIStreamURL",
  "textgenWebUIBlockingURL",
  "autoTranslate",
  "fullScreen",
  "playMessage",
  "iconsize",
  "theme",
  "uiTheme",
  "autoHideAndroidNavigationBar",
  "autoHideAndroidNavigationBarInSidebar",
  "linuxWindowDecoration",
  "linuxCsdSidebarOpacity",
  "macosSidebarTransparency",
  "macosNativeSidebarBlur",
  "macosSidebarOpacity",
  "subModel",
  "waifuWidth",
  "waifuWidth2",
  "emotionPrompt",
  "proxyKey",
] as const;

export type CoreValidatedDefaults = Required<
  Pick<Database, keyof typeof coreScalarDefaults | "characterOrder">
>;

type CoreDatabaseTarget = {
  [K in keyof typeof coreScalarDefaults]?: unknown;
} & {
  characterOrder?: unknown;
  formatingOrder?: unknown;
  pluginCustomStorage?: unknown;
  promptTemplate?: unknown;
  autoHideAndroidNavigationBarInSidebar?: unknown;
  autoHideAndroidNavigationBar?: unknown;
};

type CoreScalarDefaults = ReturnType<typeof parseDefaults<typeof coreScalarDefaults>>;

function applyCoreScalarDefaults(
  data: CoreDatabaseTarget,
  parsed: CoreScalarDefaults,
): void {
  for (const key of coreScalarKeys) {
    data[key] = parsed[key];
  }
}

export function normalizeCoreDatabaseSettings(
  data: CoreDatabaseTarget,
): void {
  const hadSidebarNavigationBarSetting =
    typeof data.autoHideAndroidNavigationBarInSidebar === "boolean";
  const legacyNavigationBarSetting = data.autoHideAndroidNavigationBar;
  const parsed = parseDefaults(coreScalarDefaults, data);
  applyCoreScalarDefaults(data, parsed);
  if (objectProperty(data, "characterOrder") == null) data.characterOrder = [];
  if (!hadSidebarNavigationBarSetting && legacyNavigationBarSetting === true) {
    data.autoHideAndroidNavigationBarInSidebar = true;
  }

  if (objectProperty(data, "formatingOrder") == null) {
    data.formatingOrder = [
      "main",
      "description",
      "personaPrompt",
      "chats",
      "lastChat",
      "jailbreak",
      "lorebook",
      "globalNote",
      "authorNote",
    ];
  }
  if (objectProperty(data, "pluginCustomStorage") == null) {
    data.pluginCustomStorage = {};
  }
  if (Array.isArray(data.promptTemplate)) {
    data.promptTemplate = normalizePromptTemplate(data.promptTemplate) ?? [];
  } else data.promptTemplate = [];
}
