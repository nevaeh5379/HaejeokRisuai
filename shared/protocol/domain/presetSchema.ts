import { z } from "zod";
import {
  GOOGLE_SAFETY_CATEGORIES,
  GOOGLE_SAFETY_THRESHOLDS,
} from "../../chat/googleProvider.ts";
import {
  type SeparateParameters,
  type ProviderModelOverride,
  type DynamicOutput,
  FormatingOrderItemKeys,
} from "./database.ts";
import { customScriptSchema } from "./moduleSchema.ts";
import type { OobaChatCompletionRequestParams } from "./ooba.ts";
import type { PromptItem } from "./promptTypes.ts";
import { LLM_FORMATS as LLMFormat } from "../modelFormat.ts";
import {
  defaultMainPrompt,
  defaultJailbreak,
  defaultAutoSuggestPrompt,
} from "./defaultPrompts.ts";
import { defaultAIN, defaultOoba, defaultNAI } from "./providerDefaults.ts";

/**
 * Prompt assembly and thinking-tag behavior settings.
 * 프롬프트 조합 및 사고 태그 동작 설정.
 */
export const promptSettingsSchema = z.strictObject({
  assistantPrefill: z.string().default(""),
  postEndInnerFormat: z.string().default(""),
  sendChatAsSystem: z.boolean().default(false),
  sendName: z.boolean().default(false),
  utilOverride: z.boolean().default(false),
  customChainOfThought: z.boolean().default(false),
  maxThoughtTagDepth: z.number().default(-1),
  trimStartNewChat: z.boolean().optional(),
});

/**
 * Formatting prefixes and options for text-generation-webui (Ooba).
 * text-generation-webui (Ooba)용 포매팅 접두사 및 옵션.
 */
export const oobaFormattingSchema = z.object({
  header: z.string().default(defaultOoba.formating.header),
  systemPrefix: z.string().default(defaultOoba.formating.systemPrefix),
  userPrefix: z.string().default(defaultOoba.formating.userPrefix),
  assistantPrefix: z.string().default(defaultOoba.formating.assistantPrefix),
  seperator: z.string().default(defaultOoba.formating.seperator),
  useName: z.boolean().default(defaultOoba.formating.useName),
});

/**
 * Generation parameter settings for text-generation-webui (Ooba).
 * text-generation-webui (Ooba)용 생성 매개변수 설정.
 */
export const oobaSettingsSchema = z.strictObject({
  max_new_tokens: z.number().default(defaultOoba.max_new_tokens),
  do_sample: z.boolean().default(defaultOoba.do_sample),
  temperature: z.number().default(defaultOoba.temperature),
  top_p: z.number().default(defaultOoba.top_p),
  typical_p: z.number().default(defaultOoba.typical_p),
  repetition_penalty: z.number().default(defaultOoba.repetition_penalty),
  encoder_repetition_penalty: z
    .number()
    .default(defaultOoba.encoder_repetition_penalty),
  top_k: z.number().default(defaultOoba.top_k),
  min_length: z.number().default(defaultOoba.min_length),
  no_repeat_ngram_size: z.number().default(defaultOoba.no_repeat_ngram_size),
  num_beams: z.number().default(defaultOoba.num_beams),
  penalty_alpha: z.number().default(defaultOoba.penalty_alpha),
  length_penalty: z.number().default(defaultOoba.length_penalty),
  early_stopping: z.boolean().default(defaultOoba.early_stopping),
  seed: z.number().default(defaultOoba.seed),
  add_bos_token: z.boolean().default(defaultOoba.add_bos_token),
  truncation_length: z.number().default(defaultOoba.truncation_length),
  ban_eos_token: z.boolean().default(defaultOoba.ban_eos_token),
  skip_special_tokens: z.boolean().default(defaultOoba.skip_special_tokens),
  top_a: z.number().default(defaultOoba.top_a),
  tfs: z.number().default(defaultOoba.tfs),
  epsilon_cutoff: z.number().default(defaultOoba.epsilon_cutoff),
  eta_cutoff: z.number().default(defaultOoba.eta_cutoff),
  formating: oobaFormattingSchema.prefault({}),
});

/**
 * Generation parameter settings for AI Novel (AIN).
 * AI Novel (AIN)용 생성 매개변수 설정.
 */
export const ainSettingsSchema = z.strictObject({
  top_p: z.number().default(defaultAIN.top_p),
  rep_pen: z.number().default(defaultAIN.rep_pen),
  top_a: z.number().default(defaultAIN.top_a),
  rep_pen_slope: z.number().default(defaultAIN.rep_pen_slope),
  rep_pen_range: z.number().default(defaultAIN.rep_pen_range),
  typical_p: z.number().default(defaultAIN.typical_p),
  badwords: z.string().default(defaultAIN.badwords),
  stoptokens: z.string().default(defaultAIN.stoptokens),
  top_k: z.number().default(defaultAIN.top_k),
});

/**
 * Generation parameter settings for NovelAI (NAI).
 * NovelAI (NAI)용 생성 매개변수 설정.
 */
export const naiSettingsSchema = z.strictObject({
  topK: z.number().default(defaultNAI.topK),
  topP: z.number().default(defaultNAI.topP),
  topA: z.number().default(defaultNAI.topA),
  tailFreeSampling: z.number().default(defaultNAI.tailFreeSampling),
  repetitionPenalty: z.number().default(defaultNAI.repetitionPenalty),
  repetitionPenaltyRange: z.number().default(defaultNAI.repetitionPenaltyRange),
  repetitionPenaltySlope: z.number().default(defaultNAI.repetitionPenaltySlope),
  repostitionPenaltyPresence: z
    .number()
    .default(defaultNAI.repostitionPenaltyPresence),
  seperator: z.string().default(defaultNAI.seperator),
  frequencyPenalty: z.number().default(defaultNAI.frequencyPenalty),
  presencePenalty: z.number().default(defaultNAI.presencePenalty),
  typicalp: z.number().default(defaultNAI.typicalp),
  starter: z.string().default(defaultNAI.starter),
  cfg_scale: z.number().default(1),
  mirostat_tau: z.number().default(0),
  mirostat_lr: z.number().default(1),
});

/**
 * Per-task sampling and reasoning parameter overrides.
 * 작업별 샘플링 및 추론 매개변수 재정의 설정.
 */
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
}) satisfies z.ZodType<SeparateParameters>;

const providerModelOverrideSchema = z.strictObject({
  ollamaModel: z.string().optional(),
  ollamaModelName: z.string().optional(),
  ollamaCloudModel: z.string().optional(),
  ollamaCloudModelName: z.string().optional(),
  openrouterRequestModel: z.string().optional(),
  customProxyRequestModel: z.string().optional(),
  nanogptRequestModel: z.string().optional(),
  nanogptRequestModelName: z.string().optional(),
  nanogptProvider: z.string().optional(),
  nanogptUseSubscriptionEndpoint: z.boolean().optional(),
}) satisfies z.ZodType<ProviderModelOverride>;

/**
 * Collection of separate parameter sets for auxiliary models and named overrides.
 * 보조 모델 및 명명된 재정의용 개별 매개변수 세트 모음.
 */
export const separateParameterSetSchema = z.strictObject({
  memory: separateParametersSchema.prefault({}),
  emotion: separateParametersSchema.prefault({}),
  translate: separateParametersSchema.prefault({}),
  otherAx: separateParametersSchema.prefault({}),
  overrides: z.record(z.string(), separateParametersSchema).default(() => ({})),
});

const providerOverridesSchema = z.strictObject({
  memory: providerModelOverrideSchema.prefault({}),
  emotion: providerModelOverrideSchema.prefault({}),
  translate: providerModelOverrideSchema.prefault({}),
  otherAx: providerModelOverrideSchema.prefault({}),
});

/**
 * Auxiliary model identifier mapping per task.
 * 작업별 보조 모델 식별자 매핑.
 */
export const seperateModelsSchema = z.strictObject({
  memory: z.string().default(""),
  emotion: z.string().default(""),
  translate: z.string().default(""),
  otherAx: z.string().default(""),
});

const oobaRequestParamsSchema = z.strictObject({
  mode: z.enum(["instruct", "chat", "chat-instruct"]).default("instruct"),
  turn_template: z.string().optional(),
  name1_instruct: z.string().optional(),
  name2_instruct: z.string().optional(),
  context_instruct: z.string().optional(),
  system_message: z.string().optional(),
  name1: z.string().optional(),
  name2: z.string().optional(),
  context: z.string().optional(),
  greeting: z.string().optional(),
  chat_instruct_command: z.string().optional(),
  preset: z.string().optional(),
  tokenizer: z.string().optional(),
  min_p: z.number().optional(),
  top_k: z.number().optional(),
  repetition_penalty: z.number().optional(),
  repetition_penalty_range: z.number().optional(),
  typical_p: z.number().optional(),
  tfs: z.number().optional(),
  top_a: z.number().optional(),
  epsilon_cutoff: z.number().optional(),
  eta_cutoff: z.number().optional(),
  guidance_scale: z.number().optional(),
  negative_prompt: z.string().optional(),
  penalty_alpha: z.number().optional(),
  mirostat_mode: z.number().optional(),
  mirostat_tau: z.number().optional(),
  mirostat_eta: z.number().optional(),
  temperature_last: z.boolean().optional(),
  do_sample: z.boolean().optional(),
  seed: z.number().optional(),
  encoder_repetition_penalty: z.number().optional(),
  no_repeat_ngram_size: z.number().optional(),
  min_length: z.number().optional(),
  num_beams: z.number().optional(),
  length_penalty: z.number().optional(),
  early_stopping: z.boolean().optional(),
  truncation_length: z.number().optional(),
  max_tokens_second: z.number().optional(),
  custom_token_bans: z.string().optional(),
  auto_max_new_tokens: z.boolean().optional(),
  ban_eos_token: z.boolean().optional(),
  add_bos_token: z.boolean().optional(),
  skip_special_tokens: z.boolean().optional(),
  grammar_string: z.string().optional(),
}) satisfies z.ZodType<OobaChatCompletionRequestParams>;

const promptRoleSchema = z.enum(["user", "bot", "system"]);
const promptItemSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.enum(["plain", "jailbreak", "cot"]),
    type2: z.enum(["normal", "globalNote", "main"]),
    text: z.string(),
    role: promptRoleSchema,
    name: z.string().optional(),
  }),
  z.object({
    type: z.enum([
      "persona",
      "description",
      "lorebook",
      "postEverything",
      "memory",
    ]),
    innerFormat: z
      .string()
      .nullable()
      .transform((value) => value ?? undefined)
      .optional(),
    role2: promptRoleSchema.optional(),
    name: z.string().optional(),
  }),
  z.object({
    type: z.literal("authornote"),
    innerFormat: z
      .string()
      .nullable()
      .transform((value) => value ?? undefined)
      .optional(),
    defaultText: z.string().optional(),
    role2: promptRoleSchema.optional(),
    name: z.string().optional(),
  }),
  z.object({
    type: z.literal("chat"),
    rangeStart: z.number(),
    rangeEnd: z.union([z.number(), z.literal("end")]),
    chatAsOriginalOnSystem: z.boolean().optional(),
    name: z.string().optional(),
  }),
  z.object({
    type: z.literal("chatML"),
    text: z.string(),
    name: z.string().optional(),
  }),
  z.object({
    type: z.literal("cache"),
    name: z.string(),
    depth: z.number(),
    role: z.enum(["user", "assistant", "system", "all"]),
  }),
]) satisfies z.ZodType<PromptItem>;

/**
 * Dynamic output feature flags shared across preset and root setting schemas.
 * 프리셋과 루트 설정 스키마에서 공유하는 동적 출력 기능 플래그.
 */
export const dynamicOutputSchema = z.strictObject({
  autoAdjustSchema: z.boolean().default(false),
  dynamicMessages: z.boolean().default(false),
  dynamicMemory: z.boolean().default(false),
  dynamicResponseTiming: z.boolean().default(false),
  dynamicOutputPrompt: z.boolean().default(false),
  showTypingEffect: z.boolean().default(false),
  dynamicRequest: z.boolean().default(false),
}) satisfies z.ZodType<DynamicOutput>;

/**
 * Valid prompt formatting order entry key.
 * 유효한 프롬프트 포매팅 순서 항목 키.
 */
export const formattingOrderItemSchema = z.enum(FormatingOrderItemKeys);

/**
 * Numeric LLM capability flag literal schema.
 * 숫자형 LLM 기능 플래그 리터럴 스키마.
 */
export const llmFlagSchema = z.literal([
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21,
  22, 23, 24, 25, 26, 27, 28,
]);

/**
 * Fallback model identifier lists per task category.
 * 작업 카테고리별 대체 모델 식별자 목록.
 */
export const fallbackModelsSchema = z.strictObject({
  memory: z.array(z.string()).default(() => []),
  emotion: z.array(z.string()).default(() => []),
  translate: z.array(z.string()).default(() => []),
  otherAx: z.array(z.string()).default(() => []),
  model: z.array(z.string()).default(() => []),
});

/**
 * Base field schemas for `PresetSettings` without top-level defaults so partial
 * patch schemas validate only provided keys instead of synthesizing defaults.
 * 부분 패치 스키마가 기본값을 합성하지 않고 전달된 키만 검증하도록 최상위 기본값이 없는 `PresetSettings` 기본 필드 스키마.
 */
export const presetFieldShape = {
  apiType: z.string(),
  localNetworkMode: z.boolean(),
  localNetworkTimeoutSec: z.number(),
  mainPrompt: z.string(),
  jailbreak: z.string(),
  globalNote: z.string(),
  temperature: z.number(),
  maxContext: z.number(),
  maxResponse: z.number(),
  frequencyPenalty: z.number(),
  PresensePenalty: z.number(),
  formatingOrder: z.array(formattingOrderItemSchema),
  aiModel: z.string(),
  subModel: z.string(),
  googleSafetySettings: z.partialRecord(
    z.enum(GOOGLE_SAFETY_CATEGORIES),
    z.enum(GOOGLE_SAFETY_THRESHOLDS),
  ),
  currentPluginProvider: z.string(),
  textgenWebUIStreamURL: z.string(),
  textgenWebUIBlockingURL: z.string(),
  forceReplaceUrl: z.string(),
  promptPreprocess: z.boolean(),
  bias: z.array(z.tuple([z.string(), z.number()])),
  koboldURL: z.string(),
  proxyKey: z.string(),
  ooba: oobaSettingsSchema,
  ainconfig: ainSettingsSchema,
  openrouterRequestModel: z.string(),
  openrouterSubRequestModel: z.string(),
  proxyRequestModel: z.string(),
  NAISettings: naiSettingsSchema,
  autoSuggestPrompt: z.string(),
  autoSuggestPrefix: z.string(),
  autoSuggestClean: z.boolean(),
  promptTemplate: z.array(promptItemSchema).nullable(),
  NAIadventure: z.boolean(),
  NAIappendName: z.boolean(),
  localStopStrings: z.array(z.string()).optional(),
  customProxyRequestModel: z.string(),
  customProxySubRequestModel: z.string(),
  reverseProxyOobaArgs: oobaRequestParamsSchema,
  top_p: z.number(),
  promptSettings: promptSettingsSchema,
  repetition_penalty: z.number().optional(),
  min_p: z.number().optional(),
  top_a: z.number().optional(),
  openrouterProvider: z
    .strictObject({
      order: z.array(z.string()).default(() => []),
      only: z.array(z.string()).default(() => []),
      ignore: z.array(z.string()).default(() => []),
    })
    .optional(),
  useInstructPrompt: z.boolean(),
  customPromptTemplateToggle: z.string(),
  templateDefaultVariables: z.string(),
  moduleIntergration: z.string(),
  top_k: z.number(),
  instructChatTemplate: z.string(),
  JinjaTemplate: z.string(),
  jsonSchemaEnabled: z.boolean(),
  jsonSchema: z.string(),
  strictJsonSchema: z.boolean(),
  extractJson: z.string(),
  groupOtherBotRole: z.string(),
  groupTemplate: z.string(),
  seperateParametersEnabled: z.boolean(),
  customAPIFormat: z.enum(LLMFormat),
  systemContentReplacement: z.string(),
  systemRoleReplacement: z.enum(["user", "assistant"]),
  customFlags: z.array(llmFlagSchema),
  enableCustomFlags: z.boolean(),
  regex: z.array(customScriptSchema),
  reasonEffort: z.number(),
  thinkingTokens: z.number().nullable(),
  thinkingType: z.enum(["off", "budget", "adaptive"]),
  deepseekThinkingType: z.enum(["off", "enabled"]),
  adaptiveThinkingEffort: z.enum(["low", "medium", "high", "xhigh", "max"]),
  deepseekReasoningEffort: z.enum(["high", "max"]),
  outputImageModal: z.boolean(),
  seperateModelsForAxModels: z.boolean(),
  seperateModels: seperateModelsSchema,
  providerModelOverrides: providerOverridesSchema,
  fallbackModels: fallbackModelsSchema,
  fallbackWhenBlankResponse: z.boolean(),
  seperateParameters: separateParameterSetSchema,
  modelTools: z.array(z.string()),
  verbosity: z.number(),
  dynamicOutput: dynamicOutputSchema
    .nullable()
    .transform((value) => value ?? undefined)
    .optional(),
};

/**
 * Partial `PresetSettings` patch schema without top-level default synthesis.
 * 최상위 기본값 합성이 없는 부분 `PresetSettings` 패치 스키마.
 */
export const presetPatchSchema = z.strictObject(presetFieldShape).partial();

export const presetSchema = z.strictObject({
  ...presetFieldShape,
  apiType: presetFieldShape.apiType.default("gemini-3-flash-preview"),
  localNetworkMode: presetFieldShape.localNetworkMode.default(false),
  localNetworkTimeoutSec: presetFieldShape.localNetworkTimeoutSec.default(600),
  mainPrompt: presetFieldShape.mainPrompt.default(defaultMainPrompt),
  jailbreak: presetFieldShape.jailbreak.default(defaultJailbreak),
  globalNote: presetFieldShape.globalNote.default(""),
  temperature: presetFieldShape.temperature.default(80),
  maxContext: presetFieldShape.maxContext.default(4000),
  maxResponse: presetFieldShape.maxResponse.default(300),
  frequencyPenalty: presetFieldShape.frequencyPenalty.default(70),
  PresensePenalty: presetFieldShape.PresensePenalty.default(70),
  formatingOrder: presetFieldShape.formatingOrder.default(() => [
    ...FormatingOrderItemKeys,
  ]),
  aiModel: presetFieldShape.aiModel.default("gemini-3-flash-preview"),
  subModel: presetFieldShape.subModel.default("gemini-3-flash-preview"),
  googleSafetySettings: presetFieldShape.googleSafetySettings.default(
    () => ({}),
  ),
  currentPluginProvider: presetFieldShape.currentPluginProvider.default(""),
  textgenWebUIStreamURL: presetFieldShape.textgenWebUIStreamURL.default(""),
  textgenWebUIBlockingURL: presetFieldShape.textgenWebUIBlockingURL.default(""),
  forceReplaceUrl: presetFieldShape.forceReplaceUrl.default(""),
  promptPreprocess: presetFieldShape.promptPreprocess.default(false),
  bias: presetFieldShape.bias.default(() => []),
  koboldURL: presetFieldShape.koboldURL.default(""),
  proxyKey: presetFieldShape.proxyKey.default(""),
  ooba: presetFieldShape.ooba.prefault({}),
  ainconfig: presetFieldShape.ainconfig.prefault({}),
  openrouterRequestModel: presetFieldShape.openrouterRequestModel.default(
    "openai/gpt-3.5-turbo",
  ),
  openrouterSubRequestModel: presetFieldShape.openrouterSubRequestModel.default(
    "openai/gpt-3.5-turbo",
  ),
  proxyRequestModel: presetFieldShape.proxyRequestModel.default(""),
  NAISettings: presetFieldShape.NAISettings.prefault({}),
  autoSuggestPrompt: presetFieldShape.autoSuggestPrompt.default(
    defaultAutoSuggestPrompt,
  ),
  autoSuggestPrefix: presetFieldShape.autoSuggestPrefix.default(""),
  autoSuggestClean: presetFieldShape.autoSuggestClean.default(true),
  promptTemplate: presetFieldShape.promptTemplate.default(null),
  NAIadventure: presetFieldShape.NAIadventure.default(false),
  NAIappendName: presetFieldShape.NAIappendName.default(false),
  customProxyRequestModel: presetFieldShape.customProxyRequestModel.default(""),
  customProxySubRequestModel:
    presetFieldShape.customProxySubRequestModel.default(""),
  reverseProxyOobaArgs: presetFieldShape.reverseProxyOobaArgs.prefault({}),
  top_p: presetFieldShape.top_p.default(1),
  promptSettings: presetFieldShape.promptSettings.prefault({}),
  useInstructPrompt: presetFieldShape.useInstructPrompt.default(false),
  customPromptTemplateToggle:
    presetFieldShape.customPromptTemplateToggle.default(""),
  templateDefaultVariables:
    presetFieldShape.templateDefaultVariables.default(""),
  moduleIntergration: presetFieldShape.moduleIntergration.default(""),
  top_k: presetFieldShape.top_k.default(0),
  instructChatTemplate: presetFieldShape.instructChatTemplate.default("chatml"),
  JinjaTemplate: presetFieldShape.JinjaTemplate.default(""),
  jsonSchemaEnabled: presetFieldShape.jsonSchemaEnabled.default(false),
  jsonSchema: presetFieldShape.jsonSchema.default(""),
  strictJsonSchema: presetFieldShape.strictJsonSchema.default(true),
  extractJson: presetFieldShape.extractJson.default(""),
  groupOtherBotRole: presetFieldShape.groupOtherBotRole.default("user"),
  groupTemplate: presetFieldShape.groupTemplate.default(""),
  seperateParametersEnabled:
    presetFieldShape.seperateParametersEnabled.default(false),
  customAPIFormat: presetFieldShape.customAPIFormat.default(
    LLMFormat.OpenAICompatible,
  ),
  systemContentReplacement:
    presetFieldShape.systemContentReplacement.default(""),
  systemRoleReplacement:
    presetFieldShape.systemRoleReplacement.default("user"),
  customFlags: presetFieldShape.customFlags.default(() => []),
  enableCustomFlags: presetFieldShape.enableCustomFlags.default(false),
  regex: presetFieldShape.regex.default(() => []),
  reasonEffort: presetFieldShape.reasonEffort.default(0),
  thinkingTokens: presetFieldShape.thinkingTokens.default(null),
  thinkingType: presetFieldShape.thinkingType.default("budget"),
  deepseekThinkingType: presetFieldShape.deepseekThinkingType.default("off"),
  adaptiveThinkingEffort:
    presetFieldShape.adaptiveThinkingEffort.default("high"),
  deepseekReasoningEffort:
    presetFieldShape.deepseekReasoningEffort.default("high"),
  outputImageModal: presetFieldShape.outputImageModal.default(false),
  seperateModelsForAxModels:
    presetFieldShape.seperateModelsForAxModels.default(false),
  seperateModels: presetFieldShape.seperateModels.prefault({}),
  providerModelOverrides: presetFieldShape.providerModelOverrides.prefault({}),
  fallbackModels: presetFieldShape.fallbackModels.prefault({}),
  fallbackWhenBlankResponse:
    presetFieldShape.fallbackWhenBlankResponse.default(false),
  seperateParameters: presetFieldShape.seperateParameters.prefault({}),
  modelTools: presetFieldShape.modelTools.default(() => []),
  verbosity: presetFieldShape.verbosity.default(1),
});

export type PresetSettings = z.infer<typeof presetSchema>;
export type PresetSettingKey = keyof PresetSettings;
const [firstPresetSettingKey, ...restPresetSettingKeys] =
  presetSchema.keyof().options;
export const PRESET_SETTING_KEYS: readonly [
  PresetSettingKey,
  ...PresetSettingKey[],
] = Object.freeze([firstPresetSettingKey, ...restPresetSettingKeys]);
