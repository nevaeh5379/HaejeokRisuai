import { z } from "zod";
import {
  legacyCustomScriptSchema,
  legacyLoreBookSchema,
} from "./legacyEntitySchemas";
import {
  defaultArray,
  defaultBoolean,
  defaultNumber,
  defaultObject,
  defaultPicklist,
  defaultString,
  defaultStringArray,
} from "./schemaDefaults";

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

export const llmFormatSchema = z.literal(llmFormatValues).default(0);
export const llmFlagSchema = z.literal(llmFlagValues);
export const llmTokenizerSchema = z.literal(llmTokenizerValues).default(0);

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

export const folderSchema = z.strictObject({
  name: defaultString(),
  data: defaultStringArray(),
  color: defaultString(),
  id: defaultString(),
  imgFile: z.string().optional(),
  img: z.string().optional(),
});

export const loreBookContainerSchema = z.strictObject({
  name: defaultString(),
  data: defaultArray(legacyLoreBookSchema),
});

export const hordeConfigSchema = z.strictObject({
  apiKey: defaultString(),
  model: defaultString(),
  softPrompt: defaultString(),
});

export const blockedRealmCreatorSchema = z.strictObject({
  id: defaultString(),
  name: defaultString(),
});

export const sdConfigSchema = z.strictObject({
  width: defaultNumber(512),
  height: defaultNumber(512),
  sampler_name: defaultString("Euler a"),
  script_name: defaultString(),
  denoising_strength: defaultNumber(0.7),
  enable_hr: defaultBoolean(false),
  hr_scale: defaultNumber(1.25),
  hr_upscaler: defaultString("Latent"),
});

const naiCharCaptionSchema = z.strictObject({
  char_caption: defaultString(),
  centers: defaultArray(z.strictObject({ x: defaultNumber(0), y: defaultNumber(0) })),
});

const naiCaptionSchema = z.strictObject({
  base_caption: defaultString(),
  char_captions: defaultArray(naiCharCaptionSchema),
});

const naiV4PromptSchema = z.strictObject({
  caption: defaultObject(naiCaptionSchema),
  use_coords: defaultBoolean(false),
  use_order: defaultBoolean(true),
});

const naiV4NegativePromptSchema = z.strictObject({
  caption: defaultObject(naiCaptionSchema),
  legacy_uc: defaultBoolean(false),
});

export const naiImgConfigSchema = z.strictObject({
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

export const customTextThemeSchema = z.strictObject({
  FontColorStandard: defaultString("#f8f8f2"),
  FontColorBold: defaultString("#f8f8f2"),
  FontColorItalic: defaultString("#8C8D93"),
  FontColorItalicBold: defaultString("#8C8D93"),
  FontColorQuote1: defaultString("#8BE9FD"),
  FontColorQuote2: defaultString("#FFB86C"),
});

const oobaFormatingSchema = z.strictObject({
  header: defaultString(),
  systemPrefix: defaultString(),
  userPrefix: defaultString(),
  assistantPrefix: defaultString(),
  seperator: defaultString(),
  useName: defaultBoolean(false),
});

export const oobaSettingsSchema = z.strictObject({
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

export const ainSettingsSchema = z.strictObject({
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

export const naiSettingsSchema = z.strictObject({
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

export const botPresetSchema = z.strictObject({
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

export const pluginSchema = z.strictObject({
  name: defaultString(),
  displayName: z.string().optional(),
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
    .default(() => ({})),
  realArg: z
    .record(z.string(), z.union([z.number(), z.string()]))
    .default(() => ({})),
  version: z.literal([1, 2, "2.1", "3.0"]).optional(),
  customLink: defaultArray(
    z.strictObject({
      link: defaultString(),
      hoverText: z.string().optional(),
    }),
  ),
  argMeta: z.record(z.string(), z.record(z.string(), z.string())).default(() => ({})),
  versionOfPlugin: z.string().optional(),
  updateURL: z.string().optional(),
  enabled: z.boolean().optional(),
  allowedIPC: z.array(z.string()).optional(),
});

export const personaSchema = z.strictObject({
  personaPrompt: defaultString(),
  name: defaultString(),
  icon: defaultString(),
});

export const moduleSchema = z.strictObject({
  name: defaultString(),
  description: defaultString(),
  id: defaultString(),
});

export const translatorPresetSchema = z.strictObject({
  name: defaultString("New Preset"),
  prompt: defaultString(),
  maxResponse: defaultNumber(1000),
});

export const promptSettingsSchema = z.strictObject({
  assistantPrefill: defaultString(),
  postEndInnerFormat: defaultString(),
  sendChatAsSystem: defaultBoolean(false),
  sendName: defaultBoolean(false),
  utilOverride: defaultBoolean(false),
});

export const oobaRequestArgsSchema = z.strictObject({
  mode: defaultPicklist(
    ["instruct", "chat", "chat-instruct"],
    "instruct",
  ),
});

const comfyWorkflowSchema = z.strictObject({
  id: defaultString(),
  name: defaultString("Workflow"),
  workflow: defaultString(),
});

export const comfyConfigSchema = z.strictObject({
  workflow: defaultString(),
  workflows: defaultArray(comfyWorkflowSchema),
  selectedWorkflowId: defaultString(),
  posNodeID: defaultString(),
  posInputName: defaultString("text"),
  negNodeID: defaultString(),
  negInputName: defaultString("text"),
  timeout: defaultNumber(30),
});

export const separateParametersSchema = z.strictObject({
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
  deepseek_reasoning_effort: defaultPicklist(["high", "max"], "high").optional(),
  outputImageModal: z.boolean().optional(),
  verbosity: z.number().optional(),
});

export const seperateParametersSchema = z.strictObject({
  memory: defaultObject(separateParametersSchema),
  emotion: defaultObject(separateParametersSchema),
  translate: defaultObject(separateParametersSchema),
  otherAx: defaultObject(separateParametersSchema),
  overrides: z.record(z.string(), separateParametersSchema).default(() => ({})),
});

export const hypaV3SettingsSchema = z.strictObject({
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

export const hypaV3PresetSchema = z.strictObject({
  name: defaultString("Default"),
  settings: defaultObject(hypaV3SettingsSchema),
});

export const hotkeySchema = z.strictObject({
  key: defaultString(),
  ctrl: z.boolean().optional(),
  shift: z.boolean().optional(),
  alt: z.boolean().optional(),
  action: defaultString(),
});

export const loadoutSchema = z.strictObject({
  name: defaultString(),
  id: defaultString(),
  lastUsed: defaultNumber(0),
  favorite: defaultBoolean(false),
  characterIds: defaultStringArray(),
  modules: defaultStringArray(),
  globalVariables: z.record(z.string(), z.string()).default(() => ({})),
  presetName: defaultString(),
  personaId: defaultString(),
  icons: z.array(z.string()).optional(),
});

export const customSidebarItemSchema = z.strictObject({
  id: defaultString(),
  type: defaultPicklist(
    ["model", "databaseKey", "loadout", "persona", "preset", "setting"],
    "model",
  ),
  subType: defaultString(),
  label: defaultString(),
});

export const promptDiffPrefsSchema = z.strictObject({
  diffStyle: defaultPicklist(["line", "intraline"], "line"),
  formatStyle: defaultPicklist(["raw", "card"], "raw"),
  viewStyle: defaultPicklist(["unified", "split"], "unified"),
  isGrouped: defaultBoolean(false),
  showOnlyChanges: defaultBoolean(false),
  contextRadius: defaultNumber(3),
});

export const customModelSchema = z.strictObject({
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

export const authRefreshSchema = z.strictObject({
  url: defaultString(),
  tokenUrl: defaultString(),
  refreshToken: defaultString(),
  clientId: defaultString(),
  clientSecret: defaultString(),
});

export const googleSchema = z.strictObject({
  accessToken: defaultString(),
  projectId: defaultString(),
});

export const deeplOptionsSchema = z.strictObject({
  key: defaultString(),
  freeApi: defaultBoolean(false),
});

export const deeplXOptionsSchema = z.strictObject({
  url: defaultString(),
  token: defaultString(),
});

export const openrouterProviderSchema = z.strictObject({
  order: defaultStringArray(),
  only: defaultStringArray(),
  ignore: defaultStringArray(),
});

export const novelaiSchema = z.strictObject({
  token: defaultString(),
  model: defaultString("clio-v1"),
});

export const hypaCustomSettingsSchema = z.strictObject({
  url: defaultString(),
  key: defaultString(),
  model: defaultString(),
});

export const openaiCompatImageSchema = z.strictObject({
  url: defaultString(),
  key: defaultString(),
  model: defaultString(),
  size: defaultString("1024x1024"),
  quality: defaultString("auto"),
});

export const wavespeedImageSchema = z.strictObject({
  key: defaultString(),
  model: defaultString(),
  loras: defaultArray(
    z.strictObject({
      path: defaultString(),
      scale: defaultNumber(1),
    }),
  ),
  reference_mode: defaultString(),
  reference_image: defaultString(),
  reference_base64image: defaultString(),
});

export const staticsSchema = z.strictObject({
  messages: defaultNumber(0),
  imports: defaultNumber(0),
});

export const seperateModelsSchema = z.strictObject({
  memory: defaultString(),
  emotion: defaultString(),
  translate: defaultString(),
  otherAx: defaultString(),
});

export const fallbackModelsSchema = z.strictObject({
  memory: defaultStringArray(),
  emotion: defaultStringArray(),
  translate: defaultStringArray(),
  otherAx: defaultStringArray(),
  model: defaultStringArray(),
});

export const loadoutApplyOptionsSchema = z.strictObject({
  modules: defaultBoolean(true),
  globalVariables: defaultBoolean(true),
  preset: defaultBoolean(true),
  persona: defaultBoolean(true),
});

export const pluginCustomStorageSchema = z
  .record(z.string(), z.unknown())
  .optional();

export { legacyCustomScriptSchema };
