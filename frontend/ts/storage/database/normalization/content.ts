import { IMAGE_PROVIDER_IDS } from "@risuai/protocol/src/imageGeneration.ts";
import { defaultAutoSuggestPrompt } from "@risuai/protocol/domain/defaultPrompts.ts";
import type { Database } from "@risuai/protocol/domain/legacy/database.ts";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";
import {
  defaultBoolean,
  defaultNumber,
  defaultPicklist,
  defaultString,
  mergeDefaults,
  parseDefaults,
} from "@risuai/protocol/domain/valibotDefaults.ts";

const contentScalarDefaults = {
  sdProvider: defaultPicklist(["", ...IMAGE_PROVIDER_IDS], ""),
  webUiUrl: defaultString("http://127.0.0.1:7860/"),
  sdSteps: defaultNumber(30),
  sdCFG: defaultNumber(7),
  NAIImgUrl: defaultString("https://image.novelai.net/ai/generate-image"),
  NAIApiKey: defaultString(),
  NAIImgModel: defaultString("nai-diffusion-4-5-full"),
  NAII2I: defaultBoolean(false),
  NAIREF: defaultBoolean(false),
  textTheme: defaultString("standard"),
  emotionPrompt2: defaultString(),
  requestRetrys: defaultNumber(2),
  useSayNothing: defaultBoolean(true),
  showUnrecommended: defaultBoolean(false),
  elevenLabKey: defaultString(),
  voicevoxUrl: defaultString(),
  supaMemoryPrompt: defaultString(),
  showMemoryLimit: defaultBoolean(false),
  showFirstMessagePages: defaultBoolean(false),
  supaMemoryKey: defaultString(),
  hypaMemoryKey: defaultString(),
  voyageApiKey: defaultString(),
  supaModelType: defaultString("none"),
  askRemoval: defaultBoolean(true),
  sendWithEnter: defaultBoolean(true),
  autoSuggestPrompt: defaultString(defaultAutoSuggestPrompt),
  autoSuggestPrefix: defaultString(),
  OAIPrediction: defaultString(),
  autoSuggestClean: defaultBoolean(true),
  imageCompression: defaultBoolean(true),
  enableBlockPartialEdit: defaultBoolean(false),
  enableDragPartialEdit: defaultBoolean(false),
};

const sdConfigDefaults = {
  width: defaultNumber(512),
  height: defaultNumber(512),
  sampler_name: defaultString("Euler a"),
  script_name: defaultString(),
  denoising_strength: defaultNumber(0.7),
  enable_hr: defaultBoolean(false),
  hr_scale: defaultNumber(1.25),
  hr_upscaler: defaultString("Latent"),
};

const textThemeDefaults = {
  FontColorStandard: defaultString("#f8f8f2"),
  FontColorBold: defaultString("#f8f8f2"),
  FontColorItalic: defaultString("#8C8D93"),
  FontColorItalicBold: defaultString("#8C8D93"),
  FontColorQuote1: defaultString("#8BE9FD"),
  FontColorQuote2: defaultString("#FFB86C"),
};

const hordeConfigDefaults = {
  apiKey: defaultString(),
  model: defaultString(),
  softPrompt: defaultString(),
};

const novelAiDefaults = {
  token: defaultString(),
  model: defaultString("clio-v1"),
};

export type ContentValidatedDefaults = Required<
  Pick<
    Database,
    | keyof typeof contentScalarDefaults
    | "sdConfig"
    | "customTextTheme"
    | "hordeConfig"
    | "novelai"
  >
>;

type ContentDatabaseTarget = {
  [K in keyof typeof contentScalarDefaults]?: unknown;
} & {
  bias?: unknown;
  sdConfig?: unknown;
  NAIImgConfig?: unknown;
  customTextTheme?: unknown;
  hordeConfig?: unknown;
  novelai?: unknown;
  loreBook?: unknown;
  loreBookPage?: unknown;
  formatingOrder?: unknown;
  globalscript?: unknown;
};

function createNovelAiV4Prompt() {
  return {
    caption: {
      base_caption: "",
      char_captions: [],
    },
    use_coords: false,
    use_order: true,
  };
}

function createNovelAiV4NegativePrompt() {
  return {
    caption: {
      base_caption: "",
      char_captions: [],
    },
    legacy_uc: false,
  };
}

const contentScalarKeys = [
  "sdProvider",
  "webUiUrl",
  "sdSteps",
  "sdCFG",
  "NAIImgUrl",
  "NAIApiKey",
  "NAIImgModel",
  "NAII2I",
  "NAIREF",
  "textTheme",
  "emotionPrompt2",
  "requestRetrys",
  "useSayNothing",
  "showUnrecommended",
  "elevenLabKey",
  "voicevoxUrl",
  "supaMemoryPrompt",
  "showMemoryLimit",
  "showFirstMessagePages",
  "supaMemoryKey",
  "hypaMemoryKey",
  "voyageApiKey",
  "supaModelType",
  "askRemoval",
  "sendWithEnter",
  "autoSuggestPrompt",
  "autoSuggestPrefix",
  "OAIPrediction",
  "autoSuggestClean",
  "imageCompression",
  "enableBlockPartialEdit",
  "enableDragPartialEdit",
] as const;

type ContentScalarDefaults = ReturnType<
  typeof parseDefaults<typeof contentScalarDefaults>
>;

function applyContentScalarDefaults(
  data: ContentDatabaseTarget,
  parsed: ContentScalarDefaults,
): void {
  for (const key of contentScalarKeys) {
    data[key] = parsed[key];
  }
}

function migrateNovelAiV4Config(data: ContentDatabaseTarget): void {
  const rawConfig = objectProperty(data, "NAIImgConfig");
  if (
    rawConfig === null ||
    typeof rawConfig !== "object" ||
    Array.isArray(rawConfig)
  ) {
    return;
  }
  if (objectProperty(rawConfig, "v4_prompt") != null) return;
  data.NAIImgConfig = {
    ...rawConfig,
    autoSmea: false,
    use_coords: false,
    legacy_uc: false,
    v4_prompt: createNovelAiV4Prompt(),
    v4_negative_prompt: createNovelAiV4NegativePrompt(),
  };
}

function normalizeLoreBookState(data: ContentDatabaseTarget): void {
  if (objectProperty(data, "loreBook") == null) {
    data.loreBookPage = 0;
    data.loreBook = [{ name: "My First LoreBook", data: [] }];
  }
  const loreBook = objectProperty(data, "loreBook");
  const loreBookPage = objectProperty(data, "loreBookPage");
  if (
    loreBookPage == null ||
    (Array.isArray(loreBook) && loreBook.length < Number(loreBookPage))
  ) {
    data.loreBookPage = 0;
  }
}

function normalizePersonaPromptFormatting(
  data: ContentDatabaseTarget,
): void {
  const order = objectProperty(data, "formatingOrder");
  if (!Array.isArray(order)) return;
  if (!order.includes("personaPrompt")) {
    order.splice(order.indexOf("main"), 0, "personaPrompt");
  }
}

export function normalizeContentDatabaseSettings(
  data: ContentDatabaseTarget,
): void {
  const parsed = parseDefaults(contentScalarDefaults, data);
  applyContentScalarDefaults(data, parsed);
  if (objectProperty(data, "bias") == null) data.bias = [];
  const sdConfig = mergeDefaults(sdConfigDefaults, data.sdConfig);
  data.sdConfig = sdConfig;
  if (objectProperty(data, "NAIImgConfig") == null) {
    data.NAIImgConfig = {
      width: 1024,
      height: 1024,
      sampler: "k_euler_ancestral",
      noise_schedule: "karras",
      steps: 28,
      scale: 5,
      cfg_rescale: 0,
      sm: true,
      sm_dyn: false,
      noise: 0.0,
      strength: 0.6,
      image: "",
      base64image: "",
      InfoExtracted: 1,
      //add 4
      autoSmea: false,
      legacy_uc: false,
      use_coords: false,
      v4_prompt: createNovelAiV4Prompt(),
      v4_negative_prompt: createNovelAiV4NegativePrompt(),
      variety_plus: false,
      decrisp: false,
      reference_mode: "",
      character_image: "",
      character_base64image: "",
      style_aware: false,
    };
  }
  migrateNovelAiV4Config(data);
  const customTextTheme = mergeDefaults(
    textThemeDefaults,
    data.customTextTheme,
  );
  data.customTextTheme = customTextTheme;
  const hordeConfig = mergeDefaults(hordeConfigDefaults, data.hordeConfig);
  data.hordeConfig = hordeConfig;
  const novelai = mergeDefaults(novelAiDefaults, data.novelai);
  data.novelai = novelai;
  normalizeLoreBookState(data);
  if (objectProperty(data, "globalscript") == null) data.globalscript = [];
  normalizePersonaPromptFormatting(data);
}
