import { z } from "zod";
import {
  GOOGLE_SAFETY_CATEGORIES,
  GOOGLE_SAFETY_THRESHOLDS,
} from "../../chat/googleProvider.ts";
import rfdc from "rfdc";
import {
  type customscript,
  type SeparateParameters,
  type ProviderModelOverride,
  type DynamicOutput,
  FormatingOrderItemKeys,
} from "./database.ts";
import type { OobaChatCompletionRequestParams } from "./ooba.ts";
import type { PromptItem } from "./promptTypes.ts";
import { LLM_FORMATS as LLMFormat } from "../modelFormat.ts";
import {
  defaultMainPrompt,
  defaultJailbreak,
  defaultAutoSuggestPrompt,
} from "./defaultPrompts.ts";
import { defaultAIN, defaultOoba, defaultNAI } from "./providerDefaults.ts";

const clone = rfdc();

const promptSettingsSchema = z.strictObject({
  assistantPrefill: z.string().default(""),
  postEndInnerFormat: z.string().default(""),
  sendChatAsSystem: z.boolean().default(false),
  sendName: z.boolean().default(false),
  utilOverride: z.boolean().default(false),
  customChainOfThought: z.boolean().default(false),
  maxThoughtTagDepth: z.number().default(-1),
  trimStartNewChat: z.boolean().optional(),
});

const oobaFormattingSchema = z.strictObject({
  header: z.string().default(defaultOoba.formating.header),
  systemPrefix: z.string().default(defaultOoba.formating.systemPrefix),
  userPrefix: z.string().default(defaultOoba.formating.userPrefix),
  assistantPrefix: z.string().default(defaultOoba.formating.assistantPrefix),
  seperator: z.string().default(defaultOoba.formating.seperator),
  useName: z.boolean().default(defaultOoba.formating.useName),
});

const oobaSettingsSchema = z.strictObject({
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

const ainSettingsSchema = z.strictObject({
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

const naiSettingsSchema = z.strictObject({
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

const separateParametersSchema = z.strictObject({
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

const separateParameterSetSchema = z.strictObject({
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

const seperateModelsSchema = z.strictObject({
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

const customScriptSchema = z.strictObject({
  comment: z.string(),
  in: z.string(),
  out: z.string(),
  type: z.string(),
  flag: z.string().optional(),
  ableFlag: z.boolean().optional(),
}) satisfies z.ZodType<customscript>;

const promptRoleSchema = z.enum(["user", "bot", "system"]);
const promptItemSchema = z.union([
  z.strictObject({
    type: z.enum(["plain", "jailbreak", "cot"]),
    type2: z.enum(["normal", "globalNote", "main"]),
    text: z.string(),
    role: promptRoleSchema,
    name: z.string().optional(),
  }),
  z.strictObject({
    type: z.enum([
      "persona",
      "description",
      "lorebook",
      "postEverything",
      "memory",
    ]),
    innerFormat: z.string().optional(),
    role2: promptRoleSchema.optional(),
    name: z.string().optional(),
  }),
  z.strictObject({
    type: z.literal("authornote"),
    innerFormat: z.string().optional(),
    defaultText: z.string().optional(),
    role2: promptRoleSchema.optional(),
    name: z.string().optional(),
  }),
  z.strictObject({
    type: z.literal("chat"),
    rangeStart: z.number(),
    rangeEnd: z.union([z.number(), z.literal("end")]),
    chatAsOriginalOnSystem: z.boolean().optional(),
    name: z.string().optional(),
  }),
  z.strictObject({
    type: z.literal("chatML"),
    text: z.string(),
    name: z.string().optional(),
  }),
  z.strictObject({
    type: z.literal("cache"),
    name: z.string(),
    depth: z.number(),
    role: z.enum(["user", "assistant", "system", "all"]),
  }),
]) satisfies z.ZodType<PromptItem>;

const dynamicOutputSchema = z.strictObject({
  autoAdjustSchema: z.boolean().default(false),
  dynamicMessages: z.boolean().default(false),
  dynamicMemory: z.boolean().default(false),
  dynamicResponseTiming: z.boolean().default(false),
  dynamicOutputPrompt: z.boolean().default(false),
  showTypingEffect: z.boolean().default(false),
  dynamicRequest: z.boolean().default(false),
}) satisfies z.ZodType<DynamicOutput>;

const formattingOrderItemSchema = z.enum(FormatingOrderItemKeys);
const llmFlagSchema = z.literal([
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21,
  22, 23, 24, 25, 26, 27, 28,
]);

const fallbackModelsSchema = z.strictObject({
  memory: z.array(z.string()).default(() => []),
  emotion: z.array(z.string()).default(() => []),
  translate: z.array(z.string()).default(() => []),
  otherAx: z.array(z.string()).default(() => []),
  model: z.array(z.string()).default(() => []),
});

export const presetSchema = z.strictObject({
  apiType: z.string().default("gemini-3-flash-preview"),
  localNetworkMode: z.boolean().default(false),
  localNetworkTimeoutSec: z.number().default(600),
  mainPrompt: z.string().default(defaultMainPrompt),
  jailbreak: z.string().default(defaultJailbreak),
  globalNote: z.string().default(""),
  temperature: z.number().default(80),
  maxContext: z.number().default(4000),
  maxResponse: z.number().default(300),
  frequencyPenalty: z.number().default(70),
  PresensePenalty: z.number().default(70),
  formatingOrder: z
    .array(formattingOrderItemSchema)
    .default(() => [...FormatingOrderItemKeys]),
  aiModel: z.string().default("gemini-3-flash-preview"),
  subModel: z.string().default("gemini-3-flash-preview"),
  googleSafetySettings: z
    .partialRecord(
      z.enum(GOOGLE_SAFETY_CATEGORIES),
      z.enum(GOOGLE_SAFETY_THRESHOLDS),
    )
    .default(() => ({})),
  currentPluginProvider: z.string().default(""),
  textgenWebUIStreamURL: z.string().default(""),
  textgenWebUIBlockingURL: z.string().default(""),
  forceReplaceUrl: z.string().default(""),
  promptPreprocess: z.boolean().default(false),
  bias: z.array(z.tuple([z.string(), z.number()])).default(() => []),
  koboldURL: z.string().default(""),
  proxyKey: z.string().default(""),
  ooba: oobaSettingsSchema.prefault({}),
  ainconfig: ainSettingsSchema.prefault({}),
  openrouterRequestModel: z.string().default("openai/gpt-3.5-turbo"),
  openrouterSubRequestModel: z.string().default("openai/gpt-3.5-turbo"),
  proxyRequestModel: z.string().default(""),
  NAISettings: naiSettingsSchema.prefault({}),
  autoSuggestPrompt: z.string().default(defaultAutoSuggestPrompt),
  autoSuggestPrefix: z.string().default(""),
  autoSuggestClean: z.boolean().default(true),
  promptTemplate: z.array(promptItemSchema).nullable().default(null),
  NAIadventure: z.boolean().default(false),
  NAIappendName: z.boolean().default(false),
  localStopStrings: z.array(z.string()).optional(),
  customProxyRequestModel: z.string().default(""),
  customProxySubRequestModel: z.string().default(""),
  reverseProxyOobaArgs: oobaRequestParamsSchema.prefault({}),
  top_p: z.number().default(1),
  promptSettings: promptSettingsSchema.prefault({}),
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
  useInstructPrompt: z.boolean().default(false),
  customPromptTemplateToggle: z.string().default(""),
  templateDefaultVariables: z.string().default(""),
  moduleIntergration: z.string().default(""),
  top_k: z.number().default(0),
  instructChatTemplate: z.string().default("chatml"),
  JinjaTemplate: z.string().default(""),
  jsonSchemaEnabled: z.boolean().default(false),
  jsonSchema: z.string().default(""),
  strictJsonSchema: z.boolean().default(true),
  extractJson: z.string().default(""),
  groupOtherBotRole: z.string().default("user"),
  groupTemplate: z.string().default(""),
  seperateParametersEnabled: z.boolean().default(false),
  customAPIFormat: z.enum(LLMFormat).default(LLMFormat.OpenAICompatible),
  systemContentReplacement: z.string().default(""),
  systemRoleReplacement: z.enum(["user", "assistant"]).default("user"),
  customFlags: z.array(llmFlagSchema).default(() => []),
  enableCustomFlags: z.boolean().default(false),
  regex: z.array(customScriptSchema).default(() => []),
  reasonEffort: z.number().default(0),
  thinkingTokens: z.number().nullable().default(null),
  thinkingType: z.enum(["off", "budget", "adaptive"]).default("budget"),
  deepseekThinkingType: z.enum(["off", "enabled"]).default("off"),
  adaptiveThinkingEffort: z
    .enum(["low", "medium", "high", "xhigh", "max"])
    .default("high"),
  deepseekReasoningEffort: z.enum(["high", "max"]).default("high"),
  outputImageModal: z.boolean().default(false),
  seperateModelsForAxModels: z.boolean().default(false),
  seperateModels: seperateModelsSchema.prefault({}),
  providerModelOverrides: providerOverridesSchema.prefault({}),
  fallbackModels: fallbackModelsSchema.prefault({}),
  fallbackWhenBlankResponse: z.boolean().default(false),
  seperateParameters: separateParameterSetSchema.prefault({}),
  modelTools: z.array(z.string()).default(() => []),
  verbosity: z.number().default(1),
  dynamicOutput: dynamicOutputSchema.optional(),
});

export type PresetSettings = z.infer<typeof presetSchema>;
export type PresetSettingKey = keyof PresetSettings;
const PRESET_SETTING_KEY_SCHEMA = presetSchema.keyof();
export const PRESET_SETTING_KEYS: readonly PresetSettingKey[] = Object.freeze(
  PRESET_SETTING_KEY_SCHEMA.options,
);
// Legacy transition hints, read only by applyPresetSettings.
const RETAINED_PRESET_SETTING_KEYS: ReadonlySet<PresetSettingKey> = new Set([
  "apiType",
  "localNetworkMode",
  "localNetworkTimeoutSec",
  "mainPrompt",
  "jailbreak",
  "globalNote",
  "temperature",
  "maxContext",
  "maxResponse",
  "frequencyPenalty",
  "PresensePenalty",
  "formatingOrder",
  "aiModel",
  "subModel",
  "currentPluginProvider",
  "textgenWebUIStreamURL",
  "textgenWebUIBlockingURL",
  "forceReplaceUrl",
  "promptPreprocess",
  "bias",
  "koboldURL",
  "proxyKey",
  "ooba",
  "ainconfig",
  "openrouterRequestModel",
  "openrouterSubRequestModel",
  "proxyRequestModel",
  "NAISettings",
  "autoSuggestPrompt",
  "autoSuggestPrefix",
  "autoSuggestClean",
  "top_k",
  "instructChatTemplate",
  "JinjaTemplate",
]);

export function retainsMissingPresetField(key: PresetSettingKey): boolean {
  return RETAINED_PRESET_SETTING_KEYS.has(key);
}
export function createPresetSettings(input: unknown = {}): PresetSettings {
  return clone(presetSchema.parse(input));
}
