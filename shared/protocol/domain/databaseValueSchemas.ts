import { z } from "zod";
import {
  comfyConfigSchema as baseComfyConfigSchema,
  comfyWorkflowSchema as baseComfyWorkflowSchema,
  imageLoraSchema,
  naiImgConfigSchema as baseNaiImgConfigSchema,
  naiImgConfigV4CaptionSchema as baseNaiCaptionSchema,
  naiImgConfigV4CharCaptionSchema as baseNaiCharCaptionSchema,
  naiImgConfigV4NegativePromptSchema as baseNaiV4NegativePromptSchema,
  naiImgConfigV4PromptSchema as baseNaiV4PromptSchema,
  sdConfigSchema as baseSdConfigSchema,
} from "../src/imageGeneration.ts";
import {
  customScriptWithDefaultsSchema,
  loreBookWithDefaultsSchema,
} from "./moduleSchema.ts";
import {
  ainSettingsSchema,
  fallbackModelsSchema,
  formattingOrderItemSchema,
  llmFlagSchema,
  naiSettingsSchema,
  oobaSettingsSchema,
  promptSettingsSchema,
  separateParameterSetSchema,
  separateParametersSchema,
  seperateModelsSchema,
} from "./presetSchema.ts";
import { translatorPresetValueSchema } from "./translatorPresets.ts";

const llmFormatValues = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11,
  12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23,
] as const;
const llmTokenizerValues = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
] as const;

/**
 * Valid LLM provider format enum values without a default fallback.
 * 기본 폴백이 없는 유효한 LLM 제공자 포맷 열거 값 스키마.
 */
export const llmFormatValueSchema = z.literal(llmFormatValues);

/**
 * Valid LLM tokenizer enum values without a default fallback.
 * 기본 폴백이 없는 유효한 LLM 토크나이저 열거 값 스키마.
 */
export const llmTokenizerValueSchema = z.literal(llmTokenizerValues);

export const llmFormatSchema = llmFormatValueSchema.default(0);
export const llmTokenizerSchema = llmTokenizerValueSchema.default(0);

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
  data: z.array(loreBookWithDefaultsSchema).default(() => []),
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
  ...baseSdConfigSchema.shape,
  width: baseSdConfigSchema.shape.width.default(512),
  height: baseSdConfigSchema.shape.height.default(512),
  sampler_name: baseSdConfigSchema.shape.sampler_name.default("Euler a"),
  script_name: baseSdConfigSchema.shape.script_name.default(""),
  denoising_strength: baseSdConfigSchema.shape.denoising_strength.default(0.7),
  enable_hr: baseSdConfigSchema.shape.enable_hr.default(false),
  hr_scale: baseSdConfigSchema.shape.hr_scale.default(1.25),
  hr_upscaler: baseSdConfigSchema.shape.hr_upscaler.default("Latent"),
});

const naiCharCaptionSchema = z.strictObject({
  ...baseNaiCharCaptionSchema.shape,
  char_caption: baseNaiCharCaptionSchema.shape.char_caption.default(""),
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
  ...baseNaiCaptionSchema.shape,
  base_caption: baseNaiCaptionSchema.shape.base_caption.default(""),
  char_captions: z.array(naiCharCaptionSchema).default(() => []),
});

const naiV4PromptSchema = z.strictObject({
  ...baseNaiV4PromptSchema.shape,
  caption: naiCaptionSchema.prefault({}),
  use_coords: baseNaiV4PromptSchema.shape.use_coords.default(false),
  use_order: baseNaiV4PromptSchema.shape.use_order.default(true),
});

const naiV4NegativePromptSchema = z.strictObject({
  ...baseNaiV4NegativePromptSchema.shape,
  caption: naiCaptionSchema.prefault({}),
  legacy_uc: baseNaiV4NegativePromptSchema.shape.legacy_uc.default(false),
});

export const naiImgConfigSchema = z.strictObject({
  ...baseNaiImgConfigSchema.shape,
  width: baseNaiImgConfigSchema.shape.width.default(1024),
  height: baseNaiImgConfigSchema.shape.height.default(1024),
  sampler: baseNaiImgConfigSchema.shape.sampler.default("k_euler_ancestral"),
  noise_schedule: baseNaiImgConfigSchema.shape.noise_schedule.default("karras"),
  steps: baseNaiImgConfigSchema.shape.steps.default(28),
  scale: baseNaiImgConfigSchema.shape.scale.default(5),
  cfg_rescale: baseNaiImgConfigSchema.shape.cfg_rescale.default(0),
  sm: baseNaiImgConfigSchema.shape.sm.default(true),
  sm_dyn: baseNaiImgConfigSchema.shape.sm_dyn.default(false),
  noise: baseNaiImgConfigSchema.shape.noise.default(0),
  strength: baseNaiImgConfigSchema.shape.strength.default(0.6),
  image: baseNaiImgConfigSchema.shape.image.default(""),
  base64image: baseNaiImgConfigSchema.shape.base64image.default(""),
  InfoExtracted: baseNaiImgConfigSchema.shape.InfoExtracted.default(1),
  autoSmea: baseNaiImgConfigSchema.shape.autoSmea.default(false),
  use_coords: baseNaiImgConfigSchema.shape.use_coords.default(false),
  legacy_uc: baseNaiImgConfigSchema.shape.legacy_uc.default(false),
  v4_prompt: naiV4PromptSchema.prefault({}),
  v4_negative_prompt: naiV4NegativePromptSchema.prefault({}),
  variety_plus: baseNaiImgConfigSchema.shape.variety_plus.default(false),
  decrisp: baseNaiImgConfigSchema.shape.decrisp.default(false),
  reference_mode: baseNaiImgConfigSchema.shape.reference_mode.default(""),
  character_image: baseNaiImgConfigSchema.shape.character_image.default(""),
  character_base64image:
    baseNaiImgConfigSchema.shape.character_base64image.default(""),
  style_aware: baseNaiImgConfigSchema.shape.style_aware.default(false),
});

export const customTextThemeSchema = z.strictObject({
  FontColorStandard: z.string().default("#f8f8f2"),
  FontColorBold: z.string().default("#f8f8f2"),
  FontColorItalic: z.string().default("#8C8D93"),
  FontColorItalicBold: z.string().default("#8C8D93"),
  FontColorQuote1: z.string().default("#8BE9FD"),
  FontColorQuote2: z.string().default("#FFB86C"),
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
  formatingOrder: z.array(formattingOrderItemSchema).default(() => []),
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
  name: translatorPresetValueSchema.shape.name.default("New Preset"),
  prompt: translatorPresetValueSchema.shape.prompt.default(""),
  maxResponse: translatorPresetValueSchema.shape.maxResponse.default(1000),
});

export const oobaRequestArgsSchema = z.strictObject({
  mode: z.enum(["instruct", "chat", "chat-instruct"]).default("instruct"),
});

const comfyWorkflowSchema = z.strictObject({
  ...baseComfyWorkflowSchema.shape,
  id: baseComfyWorkflowSchema.shape.id.default(""),
  name: baseComfyWorkflowSchema.shape.name.default("Workflow"),
  workflow: baseComfyWorkflowSchema.shape.workflow.default(""),
});

export const comfyConfigSchema = z.strictObject({
  ...baseComfyConfigSchema.shape,
  workflow: baseComfyConfigSchema.shape.workflow.default(""),
  workflows: z.array(comfyWorkflowSchema).default(() => []),
  selectedWorkflowId: baseComfyConfigSchema.shape.selectedWorkflowId
    .unwrap()
    .default(""),
  posNodeID: baseComfyConfigSchema.shape.posNodeID.default(""),
  posInputName: baseComfyConfigSchema.shape.posInputName.default("text"),
  negNodeID: baseComfyConfigSchema.shape.negNodeID.default(""),
  negInputName: baseComfyConfigSchema.shape.negInputName.default("text"),
  timeout: baseComfyConfigSchema.shape.timeout.default(30),
});

export {
  hypaCustomSettingsSchema,
  hypaV3PresetSchema,
  hypaV3SettingsSchema,
} from "./hypaMemory.ts";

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

export const staticsSchema = z.object({
  messages: z.number(),
  imports: z.number(),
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
  ainSettingsSchema,
  customScriptWithDefaultsSchema as legacyCustomScriptSchema,
  fallbackModelsSchema,
  formattingOrderItemSchema as formatingOrderItemSchema,
  llmFlagSchema,
  loreBookWithDefaultsSchema as legacyLoreBookSchema,
  naiSettingsSchema,
  oobaSettingsSchema,
  promptSettingsSchema,
  separateParameterSetSchema as seperateParametersSchema,
  separateParametersSchema,
  seperateModelsSchema,
};
