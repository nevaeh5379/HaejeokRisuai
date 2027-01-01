import { z } from "zod";
import {
  imageLoraSchema,
  naiVibeDataSchema,
} from "../src/imageGeneration.ts";
import { customScriptSchema, loreBookSchema } from "./moduleSchema.ts";

const legacyLoreBookWithDefaultsSchema = z.strictObject({
  ...loreBookSchema.shape,
  key: z.string().default(""),
  secondkey: z.string().default(""),
  insertorder: z.number().default(0),
  comment: z.string().default(""),
  content: z.string().default(""),
  mode: z
    .enum(["multiple", "constant", "normal", "child", "folder"])
    .default("normal"),
  alwaysActive: z.boolean().default(false),
  selective: z.boolean().default(false),
});

const legacyCustomScriptWithDefaultsSchema = z.strictObject({
  ...customScriptSchema.shape,
  comment: z.string().default(""),
  in: z.string().default(""),
  out: z.string().default(""),
  type: z.string().default("editdisplay"),
});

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
  name: z.string().default(""),
  data: z.array(z.string()).default(() => []),
  color: z.string().default(""),
  id: z.string().default(""),
  imgFile: z.string().optional(),
  img: z.string().optional(),
});

export const loreBookContainerSchema = z.strictObject({
  name: z.string().default(""),
  data: z.array(legacyLoreBookWithDefaultsSchema).default(() => []),
});

export const hordeConfigSchema = z.strictObject({
  apiKey: z.string().default(""),
  model: z.string().default(""),
  softPrompt: z.string().default(""),
});

export const blockedRealmCreatorSchema = z.strictObject({
  id: z.string().default(""),
  name: z.string().default(""),
});

export const sdConfigSchema = z.strictObject({
  width: z.number().default(512),
  height: z.number().default(512),
  sampler_name: z.string().default("Euler a"),
  script_name: z.string().default(""),
  denoising_strength: z.number().default(0.7),
  enable_hr: z.boolean().default(false),
  hr_scale: z.number().default(1.25),
  hr_upscaler: z.string().default("Latent"),
});

const naiCharCaptionSchema = z.strictObject({
  char_caption: z.string().default(""),
  centers: z
    .array(
      z.strictObject({
        x: z.number().default(0),
        y: z.number().default(0),
      }),
    )
    .default(() => []),
});

const naiCaptionSchema = z.strictObject({
  base_caption: z.string().default(""),
  char_captions: z.array(naiCharCaptionSchema).default(() => []),
});

const naiV4PromptSchema = z.strictObject({
  caption: naiCaptionSchema.prefault({}),
  use_coords: z.boolean().default(false),
  use_order: z.boolean().default(true),
});

const naiV4NegativePromptSchema = z.strictObject({
  caption: naiCaptionSchema.prefault({}),
  legacy_uc: z.boolean().default(false),
});

export const naiImgConfigSchema = z.strictObject({
  width: z.number().default(1024),
  height: z.number().default(1024),
  sampler: z.string().default("k_euler_ancestral"),
  noise_schedule: z.string().default("karras"),
  steps: z.number().default(28),
  scale: z.number().default(5),
  cfg_rescale: z.number().default(0),
  sm: z.boolean().default(true),
  sm_dyn: z.boolean().default(false),
  noise: z.number().default(0),
  strength: z.number().default(0.6),
  image: z.string().default(""),
  base64image: z.string().default(""),
  InfoExtracted: z.number().default(1),
  autoSmea: z.boolean().default(false),
  use_coords: z.boolean().default(false),
  legacy_uc: z.boolean().default(false),
  v4_prompt: naiV4PromptSchema.prefault({}),
  v4_negative_prompt: naiV4NegativePromptSchema.prefault({}),
  reference_image_multiple: z.array(z.string()).optional(),
  reference_strength_multiple: z.array(z.number()).optional(),
  vibe_data: naiVibeDataSchema.optional(),
  vibe_model_selection: z.string().optional(),
  variety_plus: z.boolean().default(false),
  decrisp: z.boolean().default(false),
  reference_mode: z.string().default(""),
  character_image: z.string().default(""),
  character_base64image: z.string().default(""),
  style_aware: z.boolean().default(false),
});

export const customTextThemeSchema = z.strictObject({
  FontColorStandard: z.string().default("#f8f8f2"),
  FontColorBold: z.string().default("#f8f8f2"),
  FontColorItalic: z.string().default("#8C8D93"),
  FontColorItalicBold: z.string().default("#8C8D93"),
  FontColorQuote1: z.string().default("#8BE9FD"),
  FontColorQuote2: z.string().default("#FFB86C"),
});

const oobaFormatingSchema = z.strictObject({
  header: z.string().default(""),
  systemPrefix: z.string().default(""),
  userPrefix: z.string().default(""),
  assistantPrefix: z.string().default(""),
  seperator: z.string().default(""),
  useName: z.boolean().default(false),
});

export const oobaSettingsSchema = z.strictObject({
  max_new_tokens: z.number().default(0),
  do_sample: z.boolean().default(false),
  temperature: z.number().default(0),
  top_p: z.number().default(0),
  typical_p: z.number().default(0),
  repetition_penalty: z.number().default(0),
  encoder_repetition_penalty: z.number().default(0),
  top_k: z.number().default(0),
  min_length: z.number().default(0),
  no_repeat_ngram_size: z.number().default(0),
  num_beams: z.number().default(0),
  penalty_alpha: z.number().default(0),
  length_penalty: z.number().default(0),
  early_stopping: z.boolean().default(false),
  seed: z.number().default(0),
  add_bos_token: z.boolean().default(false),
  truncation_length: z.number().default(0),
  ban_eos_token: z.boolean().default(false),
  skip_special_tokens: z.boolean().default(false),
  top_a: z.number().default(0),
  tfs: z.number().default(0),
  epsilon_cutoff: z.number().default(0),
  eta_cutoff: z.number().default(0),
  formating: oobaFormatingSchema.prefault({}),
});

export const ainSettingsSchema = z.strictObject({
  top_p: z.number().default(0),
  rep_pen: z.number().default(0),
  top_a: z.number().default(0),
  rep_pen_slope: z.number().default(0),
  rep_pen_range: z.number().default(0),
  typical_p: z.number().default(0),
  badwords: z.string().default(""),
  stoptokens: z.string().default(""),
  top_k: z.number().default(0),
});

export const naiSettingsSchema = z.strictObject({
  topK: z.number().default(0),
  topP: z.number().default(0),
  topA: z.number().default(0),
  tailFreeSampling: z.number().default(0),
  repetitionPenalty: z.number().default(0),
  repetitionPenaltyRange: z.number().default(0),
  repetitionPenaltySlope: z.number().default(0),
  repostitionPenaltyPresence: z.number().default(0),
  seperator: z.string().default(""),
  frequencyPenalty: z.number().default(0),
  presencePenalty: z.number().default(0),
  typicalp: z.number().default(0),
  starter: z.string().default(""),
});

export const botPresetSchema = z.strictObject({
  mainPrompt: z.string().default(""),
  jailbreak: z.string().default(""),
  globalNote: z.string().default(""),
  temperature: z.number().default(80),
  maxContext: z.number().default(4000),
  maxResponse: z.number().default(500),
  frequencyPenalty: z.number().default(70),
  PresensePenalty: z.number().default(70),
  formatingOrder: z.array(formatingOrderItemSchema).default(() => []),
  promptPreprocess: z.boolean().default(false),
  bias: z.array(z.tuple([z.string(), z.number()])).default(() => []),
  ooba: oobaSettingsSchema.prefault({}),
  ainconfig: ainSettingsSchema.prefault({}),
});

export const pluginSchema = z.strictObject({
  name: z.string().default(""),
  displayName: z.string().optional(),
  script: z.string().default(""),
  arguments: z
    .record(
      z.string(),
      z.union([z.literal("int"), z.literal("string"), z.array(z.string())]),
    )
    .default(() => ({})),
  realArg: z
    .record(z.string(), z.union([z.number(), z.string()]))
    .default(() => ({})),
  version: z.literal([1, 2, "2.1", "3.0"]).optional(),
  customLink: z
    .array(
      z.strictObject({
        link: z.string().default(""),
        hoverText: z.string().optional(),
      }),
    )
    .default(() => []),
  argMeta: z
    .record(z.string(), z.record(z.string(), z.string()))
    .default(() => ({})),
  versionOfPlugin: z.string().optional(),
  updateURL: z.string().optional(),
  enabled: z.boolean().optional(),
  allowedIPC: z.array(z.string()).optional(),
});

export const personaSchema = z.strictObject({
  personaPrompt: z.string().default(""),
  name: z.string().default(""),
  icon: z.string().default(""),
});

export const moduleSchema = z.strictObject({
  name: z.string().default(""),
  description: z.string().default(""),
  id: z.string().default(""),
});

export const translatorPresetSchema = z.strictObject({
  name: z.string().default("New Preset"),
  prompt: z.string().default(""),
  maxResponse: z.number().default(1000),
});

export const promptSettingsSchema = z.strictObject({
  assistantPrefill: z.string().default(""),
  postEndInnerFormat: z.string().default(""),
  sendChatAsSystem: z.boolean().default(false),
  sendName: z.boolean().default(false),
  utilOverride: z.boolean().default(false),
});

export const oobaRequestArgsSchema = z.strictObject({
  mode: z.enum(["instruct", "chat", "chat-instruct"]).default("instruct"),
});

const comfyWorkflowSchema = z.strictObject({
  id: z.string().default(""),
  name: z.string().default("Workflow"),
  workflow: z.string().default(""),
});

export const comfyConfigSchema = z.strictObject({
  workflow: z.string().default(""),
  workflows: z.array(comfyWorkflowSchema).default(() => []),
  selectedWorkflowId: z.string().default(""),
  posNodeID: z.string().default(""),
  posInputName: z.string().default("text"),
  negNodeID: z.string().default(""),
  negInputName: z.string().default("text"),
  timeout: z.number().default(30),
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
  thinking_type: z.enum(["off", "budget", "adaptive"]).optional(),
  deepseek_thinking_type: z.enum(["off", "enabled"]).optional(),
  adaptive_thinking_effort: z
    .enum(["low", "medium", "high", "xhigh", "max"])
    .optional(),
  deepseek_reasoning_effort: z.enum(["high", "max"]).optional(),
  outputImageModal: z.boolean().optional(),
  verbosity: z.number().optional(),
});

export const seperateParametersSchema = z.strictObject({
  memory: separateParametersSchema.prefault({}),
  emotion: separateParametersSchema.prefault({}),
  translate: separateParametersSchema.prefault({}),
  otherAx: separateParametersSchema.prefault({}),
  overrides: z.record(z.string(), separateParametersSchema).default(() => ({})),
});

export const hypaV3SettingsSchema = z.strictObject({
  summarizationModel: z.string().default(""),
  summarizationPrompt: z.string().default(""),
  reSummarizationPrompt: z.string().default(""),
  memoryTokensRatio: z.number().default(0),
  extraSummarizationRatio: z.number().default(0),
  maxChatsPerSummary: z.number().default(0),
  recentMemoryRatio: z.number().default(0),
  similarMemoryRatio: z.number().default(0),
  enableSimilarityCorrection: z.boolean().default(false),
  preserveOrphanedMemory: z.boolean().default(false),
  processRegexScript: z.boolean().default(false),
  doNotSummarizeUserMessage: z.boolean().default(false),
  summaryChunkSeparator: z.string().default(""),
  useExperimentalImpl: z.boolean().default(false),
  summarizationRequestsPerMinute: z.number().default(0),
  summarizationMaxConcurrent: z.number().default(0),
  embeddingRequestsPerMinute: z.number().default(0),
  embeddingMaxConcurrent: z.number().default(0),
  alwaysToggleOn: z.boolean().default(false),
  queryChatCount: z.number().default(0),
});

export const hypaV3PresetSchema = z.strictObject({
  name: z.string().default("Default"),
  settings: hypaV3SettingsSchema.prefault({}),
});

export const hotkeySchema = z.strictObject({
  key: z.string().default(""),
  ctrl: z.boolean().optional(),
  shift: z.boolean().optional(),
  alt: z.boolean().optional(),
  action: z.string().default(""),
});

export const loadoutSchema = z.strictObject({
  name: z.string().default(""),
  id: z.string().default(""),
  lastUsed: z.number().default(0),
  favorite: z.boolean().default(false),
  characterIds: z.array(z.string()).default(() => []),
  modules: z.array(z.string()).default(() => []),
  globalVariables: z.record(z.string(), z.string()).default(() => ({})),
  presetName: z.string().default(""),
  personaId: z.string().default(""),
  icons: z.array(z.string()).optional(),
});

export const customSidebarItemSchema = z.strictObject({
  id: z.string().default(""),
  type: z
    .enum(["model", "databaseKey", "loadout", "persona", "preset", "setting"])
    .default("model"),
  subType: z.string().default(""),
  label: z.string().default(""),
});

export const promptDiffPrefsSchema = z.strictObject({
  diffStyle: z.enum(["line", "intraline"]).default("line"),
  formatStyle: z.enum(["raw", "card"]).default("raw"),
  viewStyle: z.enum(["unified", "split"]).default("unified"),
  isGrouped: z.boolean().default(false),
  showOnlyChanges: z.boolean().default(false),
  contextRadius: z.number().default(3),
});

export const customModelSchema = z.strictObject({
  id: z.string().default(""),
  internalId: z.string().default(""),
  url: z.string().default(""),
  format: llmFormatSchema,
  tokenizer: llmTokenizerSchema,
  key: z.string().default(""),
  name: z.string().default(""),
  params: z.string().default(""),
  flags: z.array(llmFlagSchema).default(() => []),
});

export const authRefreshSchema = z.strictObject({
  url: z.string().default(""),
  tokenUrl: z.string().default(""),
  refreshToken: z.string().default(""),
  clientId: z.string().default(""),
  clientSecret: z.string().default(""),
});

export const googleSchema = z.strictObject({
  accessToken: z.string().default(""),
  projectId: z.string().default(""),
});

export const deeplOptionsSchema = z.strictObject({
  key: z.string().default(""),
  freeApi: z.boolean().default(false),
});

export const deeplXOptionsSchema = z.strictObject({
  url: z.string().default(""),
  token: z.string().default(""),
});

export const openrouterProviderSchema = z.strictObject({
  order: z.array(z.string()).default(() => []),
  only: z.array(z.string()).default(() => []),
  ignore: z.array(z.string()).default(() => []),
});

export const novelaiSchema = z.strictObject({
  token: z.string().default(""),
  model: z.string().default("clio-v1"),
});

export const hypaCustomSettingsSchema = z.strictObject({
  url: z.string().default(""),
  key: z.string().default(""),
  model: z.string().default(""),
});

export const openaiCompatImageSchema = z.strictObject({
  url: z.string().default(""),
  key: z.string().default(""),
  model: z.string().default(""),
  size: z.string().default("1024x1024"),
  quality: z.string().default("auto"),
});

export const wavespeedImageSchema = z.strictObject({
  key: z.string().default(""),
  model: z.string().default(""),
  loras: z
    .array(
      z.strictObject({
        path: imageLoraSchema.shape.path.default(""),
        scale: imageLoraSchema.shape.scale.default(1),
      }),
    )
    .default(() => []),
  reference_mode: z.string().default(""),
  reference_image: z.string().default(""),
  reference_base64image: z.string().default(""),
});

export const staticsSchema = z.strictObject({
  messages: z.number().default(0),
  imports: z.number().default(0),
});

export const seperateModelsSchema = z.strictObject({
  memory: z.string().default(""),
  emotion: z.string().default(""),
  translate: z.string().default(""),
  otherAx: z.string().default(""),
});

export const fallbackModelsSchema = z.strictObject({
  memory: z.array(z.string()).default(() => []),
  emotion: z.array(z.string()).default(() => []),
  translate: z.array(z.string()).default(() => []),
  otherAx: z.array(z.string()).default(() => []),
  model: z.array(z.string()).default(() => []),
});

export const loadoutApplyOptionsSchema = z.strictObject({
  modules: z.boolean().default(true),
  globalVariables: z.boolean().default(true),
  preset: z.boolean().default(true),
  persona: z.boolean().default(true),
});

export const pluginCustomStorageSchema = z
  .record(z.string(), z.string())
  .optional();

export {
  legacyCustomScriptWithDefaultsSchema as legacyCustomScriptSchema,
  legacyLoreBookWithDefaultsSchema as legacyLoreBookSchema,
};
