import { z } from "zod";
import {
  legacyCustomScriptSchema,
  legacyLoreBookSchema,
} from "./legacyEntitySchemas";
import {
  defaultArray,
  defaultBoolean,
  defaultNumber,
  defaultPicklist,
  defaultString,
  defaultStringArray,
} from "./normalization/zodDefaults";

function defaultObject<T extends z.ZodType>(schema: T) {
  return schema.catch(() => schema.parse({}));
}

const llmFormatValues = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11,
  12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23,
] as const;
const llmFlagValues = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14,
  15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28,
] as const;
const llmTokenizerValues = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
] as const;

export const llmFormatSchema = z.literal(llmFormatValues).catch(0);
export const llmFlagSchema = z.literal(llmFlagValues);
export const llmTokenizerSchema = z.literal(llmTokenizerValues).catch(0);

export const formatingOrderItemSchema = z.enum([
  "main",
  "jailbreak",
  "chats",
  "lorebook",
  "globalNote",
  "authorNote",
  "lastChat",
  "description",
  "postEverything",
  "personaPrompt",
]);

export const folderSchema = z.looseObject({
  name: defaultString(),
  data: defaultStringArray(),
  color: defaultString(),
  id: defaultString(),
  imgFile: z.string().optional(),
  img: z.string().optional(),
});

export const loreBookContainerSchema = z.looseObject({
  name: defaultString(),
  data: defaultArray(legacyLoreBookSchema),
});

export const hordeConfigSchema = z.looseObject({
  apiKey: defaultString(),
  model: defaultString(),
  softPrompt: defaultString(),
});

export const blockedRealmCreatorSchema = z.looseObject({
  id: defaultString(),
  name: defaultString(),
});

export const sdConfigSchema = z.looseObject({
  width: defaultNumber(512),
  height: defaultNumber(512),
  sampler_name: defaultString("Euler a"),
  script_name: defaultString(),
  denoising_strength: defaultNumber(0.7),
  enable_hr: defaultBoolean(false),
  hr_scale: defaultNumber(1.25),
  hr_upscaler: defaultString("Latent"),
});

const naiCharCaptionSchema = z.looseObject({
  char_caption: defaultString(),
  centers: defaultArray(z.looseObject({ x: defaultNumber(0), y: defaultNumber(0) })),
});

const naiCaptionSchema = z.looseObject({
  base_caption: defaultString(),
  char_captions: defaultArray(naiCharCaptionSchema),
});

const naiV4PromptSchema = z.looseObject({
  caption: defaultObject(naiCaptionSchema),
  use_coords: defaultBoolean(false),
  use_order: defaultBoolean(true),
});

const naiV4NegativePromptSchema = z.looseObject({
  caption: defaultObject(naiCaptionSchema),
  legacy_uc: defaultBoolean(false),
});

export const naiImgConfigSchema = z.looseObject({
  width: defaultNumber(1024),
  height: defaultNumber(1024),
  sampler: defaultString("k_euler_ancestral"),
  noise_schedule: defaultString("karras"),
  steps: defaultNumber(28),
  scale: defaultNumber(5),
  cfg_rescale: defaultNumber(0),
  sm: defaultBoolean(true),
  sm_dyn: defaultBoolean(false),
  noise: defaultNumber(0),
  strength: defaultNumber(0.6),
  image: defaultString(),
  base64image: defaultString(),
  InfoExtracted: defaultNumber(1),
  autoSmea: defaultBoolean(false),
  use_coords: defaultBoolean(false),
  legacy_uc: defaultBoolean(false),
  v4_prompt: defaultObject(naiV4PromptSchema),
  v4_negative_prompt: defaultObject(naiV4NegativePromptSchema),
  variety_plus: defaultBoolean(false),
  decrisp: defaultBoolean(false),
  reference_mode: defaultString(),
  character_image: defaultString(),
  character_base64image: defaultString(),
  style_aware: defaultBoolean(false),
});

export const customTextThemeSchema = z.looseObject({
  FontColorStandard: defaultString("#f8f8f2"),
  FontColorBold: defaultString("#f8f8f2"),
  FontColorItalic: defaultString("#8C8D93"),
  FontColorItalicBold: defaultString("#8C8D93"),
  FontColorQuote1: defaultString("#8BE9FD"),
  FontColorQuote2: defaultString("#FFB86C"),
});

const oobaFormatingSchema = z.looseObject({
  header: defaultString(),
  systemPrefix: defaultString(),
  userPrefix: defaultString(),
  assistantPrefix: defaultString(),
  seperator: defaultString(),
  useName: defaultBoolean(false),
});

export const oobaSettingsSchema = z.looseObject({
  max_new_tokens: defaultNumber(0),
  do_sample: defaultBoolean(false),
  temperature: defaultNumber(0),
  top_p: defaultNumber(0),
  typical_p: defaultNumber(0),
  repetition_penalty: defaultNumber(0),
  encoder_repetition_penalty: defaultNumber(0),
  top_k: defaultNumber(0),
  min_length: defaultNumber(0),
  no_repeat_ngram_size: defaultNumber(0),
  num_beams: defaultNumber(0),
  penalty_alpha: defaultNumber(0),
  length_penalty: defaultNumber(0),
  early_stopping: defaultBoolean(false),
  seed: defaultNumber(0),
  add_bos_token: defaultBoolean(false),
  truncation_length: defaultNumber(0),
  ban_eos_token: defaultBoolean(false),
  skip_special_tokens: defaultBoolean(false),
  top_a: defaultNumber(0),
  tfs: defaultNumber(0),
  epsilon_cutoff: defaultNumber(0),
  eta_cutoff: defaultNumber(0),
  formating: defaultObject(oobaFormatingSchema),
});

export const ainSettingsSchema = z.looseObject({
  top_p: defaultNumber(0),
  rep_pen: defaultNumber(0),
  top_a: defaultNumber(0),
  rep_pen_slope: defaultNumber(0),
  rep_pen_range: defaultNumber(0),
  typical_p: defaultNumber(0),
  badwords: defaultString(),
  stoptokens: defaultString(),
  top_k: defaultNumber(0),
});

export const naiSettingsSchema = z.looseObject({
  topK: defaultNumber(0),
  topP: defaultNumber(0),
  topA: defaultNumber(0),
  tailFreeSampling: defaultNumber(0),
  repetitionPenalty: defaultNumber(0),
  repetitionPenaltyRange: defaultNumber(0),
  repetitionPenaltySlope: defaultNumber(0),
  repostitionPenaltyPresence: defaultNumber(0),
  seperator: defaultString(),
  frequencyPenalty: defaultNumber(0),
  presencePenalty: defaultNumber(0),
  typicalp: defaultNumber(0),
  starter: defaultString(),
});

export const botPresetSchema = z.looseObject({
  mainPrompt: defaultString(),
  jailbreak: defaultString(),
  globalNote: defaultString(),
  temperature: defaultNumber(80),
  maxContext: defaultNumber(4000),
  maxResponse: defaultNumber(500),
  frequencyPenalty: defaultNumber(70),
  PresensePenalty: defaultNumber(70),
  formatingOrder: defaultArray(formatingOrderItemSchema),
  promptPreprocess: defaultBoolean(false),
  bias: defaultArray(z.tuple([z.string(), z.number()])),
  ooba: defaultObject(oobaSettingsSchema),
  ainconfig: defaultObject(ainSettingsSchema),
});

export const pluginSchema = z.looseObject({
  name: defaultString(),
  script: defaultString(),
  arguments: z
    .record(
      z.string(),
      z.union([
        z.literal("int"),
        z.literal("string"),
        z.array(z.string()),
      ]),
    )
    .catch(() => ({})),
  realArg: z
    .record(z.string(), z.union([z.number(), z.string()]))
    .catch(() => ({})),
  customLink: defaultArray(
    z.looseObject({
      link: defaultString(),
      hoverText: z.string().optional(),
    }),
  ),
  argMeta: z.record(z.string(), z.record(z.string(), z.string())).catch(() => ({})),
});

export const personaSchema = z.looseObject({
  personaPrompt: defaultString(),
  name: defaultString(),
  icon: defaultString(),
});

export const moduleSchema = z.looseObject({
  name: defaultString(),
  description: defaultString(),
  id: defaultString(),
});

export const translatorPresetSchema = z.looseObject({
  name: defaultString("New Preset"),
  prompt: defaultString(),
  maxResponse: defaultNumber(1000),
});

export const promptSettingsSchema = z.looseObject({
  assistantPrefill: defaultString(),
  postEndInnerFormat: defaultString(),
  sendChatAsSystem: defaultBoolean(false),
  sendName: defaultBoolean(false),
  utilOverride: defaultBoolean(false),
});

export const oobaRequestArgsSchema = z.looseObject({
  mode: defaultPicklist(
    ["instruct", "chat", "chat-instruct"],
    "instruct",
  ),
});

export const comfyConfigSchema = z.looseObject({
  workflow: defaultString(),
  posNodeID: defaultString(),
  posInputName: defaultString("text"),
  negNodeID: defaultString(),
  negInputName: defaultString("text"),
  timeout: defaultNumber(30),
});

export const separateParametersSchema = z.looseObject({
  temperature: z.number().optional(),
  top_k: z.number().optional(),
  repetition_penalty: z.number().optional(),
  min_p: z.number().optional(),
  top_a: z.number().optional(),
  top_p: z.number().optional(),
  frequency_penalty: z.number().optional(),
  presence_penalty: z.number().optional(),
  reasoning_effort: z.number().optional(),
  thinking_tokens: z.number().optional(),
  thinking_type: defaultPicklist(["off", "budget", "adaptive"], "budget").optional(),
  deepseek_thinking_type: defaultPicklist(["off", "enabled"], "off").optional(),
  adaptive_thinking_effort: defaultPicklist(
    ["low", "medium", "high", "xhigh", "max"],
    "high",
  ).optional(),
  deepseek_reasoning_effort: defaultPicklist(["low", "high", "max"], "high").optional(),
  outputImageModal: z.boolean().optional(),
  verbosity: z.number().optional(),
});

export const seperateParametersSchema = z.looseObject({
  memory: defaultObject(separateParametersSchema),
  emotion: defaultObject(separateParametersSchema),
  translate: defaultObject(separateParametersSchema),
  otherAx: defaultObject(separateParametersSchema),
  overrides: z.record(z.string(), separateParametersSchema).catch(() => ({})),
});

export const hypaV3SettingsSchema = z.looseObject({
  summarizationModel: defaultString(),
  summarizationPrompt: defaultString(),
  reSummarizationPrompt: defaultString(),
  memoryTokensRatio: defaultNumber(0),
  extraSummarizationRatio: defaultNumber(0),
  maxChatsPerSummary: defaultNumber(0),
  recentMemoryRatio: defaultNumber(0),
  similarMemoryRatio: defaultNumber(0),
  enableSimilarityCorrection: defaultBoolean(false),
  preserveOrphanedMemory: defaultBoolean(false),
  processRegexScript: defaultBoolean(false),
  doNotSummarizeUserMessage: defaultBoolean(false),
  summaryChunkSeparator: defaultString(),
  useExperimentalImpl: defaultBoolean(false),
  summarizationRequestsPerMinute: defaultNumber(0),
  summarizationMaxConcurrent: defaultNumber(0),
  embeddingRequestsPerMinute: defaultNumber(0),
  embeddingMaxConcurrent: defaultNumber(0),
  alwaysToggleOn: defaultBoolean(false),
  queryChatCount: defaultNumber(0),
});

export const hypaV3PresetSchema = z.looseObject({
  name: defaultString("Default"),
  settings: defaultObject(hypaV3SettingsSchema),
});

export const hotkeySchema = z.looseObject({
  key: defaultString(),
  action: defaultString(),
});

export const loadoutSchema = z.looseObject({
  name: defaultString(),
  id: defaultString(),
  lastUsed: defaultNumber(0),
  favorite: defaultBoolean(false),
  characterIds: defaultStringArray(),
  modules: defaultStringArray(),
  globalVariables: z.record(z.string(), z.string()).catch(() => ({})),
  presetName: defaultString(),
  personaId: defaultString(),
});

export const customSidebarItemSchema = z.looseObject({
  id: defaultString(),
  type: defaultPicklist(
    ["model", "databaseKey", "loadout", "persona", "preset", "setting"],
    "model",
  ),
  subType: defaultString(),
  label: defaultString(),
});

export const promptDiffPrefsSchema = z.looseObject({
  diffStyle: defaultPicklist(["line", "intraline"], "line"),
  formatStyle: defaultPicklist(["raw", "card"], "raw"),
  viewStyle: defaultPicklist(["unified", "split"], "unified"),
  isGrouped: defaultBoolean(false),
  showOnlyChanges: defaultBoolean(false),
  contextRadius: defaultNumber(3),
});

export const customModelSchema = z.looseObject({
  id: defaultString(),
  internalId: defaultString(),
  url: defaultString(),
  format: llmFormatSchema,
  tokenizer: llmTokenizerSchema,
  key: defaultString(),
  name: defaultString(),
  params: defaultString(),
  flags: defaultArray(llmFlagSchema),
});

export const authRefreshSchema = z.looseObject({
  url: defaultString(),
  tokenUrl: defaultString(),
  refreshToken: defaultString(),
  clientId: defaultString(),
  clientSecret: defaultString(),
});

export const googleSchema = z.looseObject({
  accessToken: defaultString(),
  projectId: defaultString(),
});

export const deeplOptionsSchema = z.looseObject({
  key: defaultString(),
  freeApi: defaultBoolean(false),
});

export const deeplXOptionsSchema = z.looseObject({
  url: defaultString(),
  token: defaultString(),
});

export const openrouterProviderSchema = z.looseObject({
  order: defaultStringArray(),
  only: defaultStringArray(),
  ignore: defaultStringArray(),
});

export const novelaiSchema = z.looseObject({
  token: defaultString(),
  model: defaultString("clio-v1"),
});

export const hypaCustomSettingsSchema = z.looseObject({
  url: defaultString(),
  key: defaultString(),
  model: defaultString(),
});

export const openaiCompatImageSchema = z.looseObject({
  url: defaultString(),
  key: defaultString(),
  model: defaultString(),
  size: defaultString("1024x1024"),
  quality: defaultString("auto"),
});

export const wavespeedImageSchema = z.looseObject({
  key: defaultString(),
  model: defaultString(),
  loras: defaultArray(
    z.looseObject({
      path: defaultString(),
      scale: defaultNumber(1),
    }),
  ),
  reference_mode: defaultString(),
  reference_image: defaultString(),
  reference_base64image: defaultString(),
});

export const staticsSchema = z.looseObject({
  messages: defaultNumber(0),
  imports: defaultNumber(0),
});

export const seperateModelsSchema = z.looseObject({
  memory: defaultString(),
  emotion: defaultString(),
  translate: defaultString(),
  otherAx: defaultString(),
});

export const fallbackModelsSchema = z.looseObject({
  memory: defaultStringArray(),
  emotion: defaultStringArray(),
  translate: defaultStringArray(),
  otherAx: defaultStringArray(),
  model: defaultStringArray(),
});

export const loadoutApplyOptionsSchema = z.looseObject({
  modules: defaultBoolean(true),
  globalVariables: defaultBoolean(true),
  preset: defaultBoolean(true),
  persona: defaultBoolean(true),
});

export const pluginCustomStorageSchema = z
  .record(z.string(), z.union([z.json(), z.undefined()]))
  .catch(() => ({}));

export { legacyCustomScriptSchema };
