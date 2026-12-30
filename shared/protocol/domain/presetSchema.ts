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
  type DynamicOutput, FormatingOrderItemKeys,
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
// Legacy transition hints, read only by applyPresetSettings. Zod parsing
// always uses the declared defaults, independent of the active preset.
const retainedFields = new WeakSet<object>();
function retain<T extends z.ZodType>(schema: T): T {
  retainedFields.add(schema);
  return schema;
}
function defaultString(value = "") {
  return z.string().catch(value);
}
function defaultNumber(value: number) {
  return z.number().catch(value);
}
function defaultBoolean(value: boolean) {
  return z.boolean().catch(value);
}
function defaultArray<T extends z.ZodType>(item: T) {
  return z.array(item).catch(() => []);
}
function defaultStringArray() {
  return defaultArray(z.string());
}
function defaultLooseObject<T extends z.ZodRawShape>(entries: T) {
  const schema = z.looseObject(entries);
  return schema.catch(() => schema.parse({}));
}
function defaultObject<T extends z.ZodType>(
  schema: T,
  fallback: () => z.output<T>,
) {
  return schema.catch(fallback);
}
export const promptSettingsDefaults = {
  assistantPrefill: defaultString(),
  postEndInnerFormat: defaultString(),
  sendChatAsSystem: defaultBoolean(false),
  sendName: defaultBoolean(false),
  utilOverride: defaultBoolean(false),
  customChainOfThought: defaultBoolean(false),
  maxThoughtTagDepth: defaultNumber(-1),
};

export const oobaDefaults = {
  max_new_tokens: defaultNumber(defaultOoba.max_new_tokens),
  do_sample: defaultBoolean(defaultOoba.do_sample),
  temperature: defaultNumber(defaultOoba.temperature),
  top_p: defaultNumber(defaultOoba.top_p),
  typical_p: defaultNumber(defaultOoba.typical_p),
  repetition_penalty: defaultNumber(defaultOoba.repetition_penalty),
  encoder_repetition_penalty: defaultNumber(
    defaultOoba.encoder_repetition_penalty,
  ),
  top_k: defaultNumber(defaultOoba.top_k),
  min_length: defaultNumber(defaultOoba.min_length),
  no_repeat_ngram_size: defaultNumber(defaultOoba.no_repeat_ngram_size),
  num_beams: defaultNumber(defaultOoba.num_beams),
  penalty_alpha: defaultNumber(defaultOoba.penalty_alpha),
  length_penalty: defaultNumber(defaultOoba.length_penalty),
  early_stopping: defaultBoolean(defaultOoba.early_stopping),
  seed: defaultNumber(defaultOoba.seed),
  add_bos_token: defaultBoolean(defaultOoba.add_bos_token),
  truncation_length: defaultNumber(defaultOoba.truncation_length),
  ban_eos_token: defaultBoolean(defaultOoba.ban_eos_token),
  skip_special_tokens: defaultBoolean(defaultOoba.skip_special_tokens),
  top_a: defaultNumber(defaultOoba.top_a),
  tfs: defaultNumber(defaultOoba.tfs),
  epsilon_cutoff: defaultNumber(defaultOoba.epsilon_cutoff),
  eta_cutoff: defaultNumber(defaultOoba.eta_cutoff),
  formating: defaultLooseObject({
    header: defaultString(defaultOoba.formating.header),
    systemPrefix: defaultString(defaultOoba.formating.systemPrefix),
    userPrefix: defaultString(defaultOoba.formating.userPrefix),
    assistantPrefix: defaultString(defaultOoba.formating.assistantPrefix),
    seperator: defaultString(defaultOoba.formating.seperator),
    useName: defaultBoolean(defaultOoba.formating.useName),
  }),
};

export const ainDefaults = {
  top_p: defaultNumber(defaultAIN.top_p),
  rep_pen: defaultNumber(defaultAIN.rep_pen),
  top_a: defaultNumber(defaultAIN.top_a),
  rep_pen_slope: defaultNumber(defaultAIN.rep_pen_slope),
  rep_pen_range: defaultNumber(defaultAIN.rep_pen_range),
  typical_p: defaultNumber(defaultAIN.typical_p),
  badwords: defaultString(defaultAIN.badwords),
  stoptokens: defaultString(defaultAIN.stoptokens),
  top_k: defaultNumber(defaultAIN.top_k),
};

export const naiDefaults = {
  topK: defaultNumber(defaultNAI.topK),
  topP: defaultNumber(defaultNAI.topP),
  topA: defaultNumber(defaultNAI.topA),
  tailFreeSampling: defaultNumber(defaultNAI.tailFreeSampling),
  repetitionPenalty: defaultNumber(defaultNAI.repetitionPenalty),
  repetitionPenaltyRange: defaultNumber(defaultNAI.repetitionPenaltyRange),
  repetitionPenaltySlope: defaultNumber(defaultNAI.repetitionPenaltySlope),
  repostitionPenaltyPresence: defaultNumber(
    defaultNAI.repostitionPenaltyPresence,
  ),
  seperator: defaultString(defaultNAI.seperator),
  frequencyPenalty: defaultNumber(defaultNAI.frequencyPenalty),
  presencePenalty: defaultNumber(defaultNAI.presencePenalty),
  typicalp: defaultNumber(defaultNAI.typicalp),
  starter: defaultString(defaultNAI.starter),
  cfg_scale: defaultNumber(1),
  mirostat_tau: defaultNumber(0),
  mirostat_lr: defaultNumber(1),
};

const axisModels = { memory: "", emotion: "", translate: "", otherAx: "" };
const separateParameters: {
  memory: SeparateParameters;
  emotion: SeparateParameters;
  translate: SeparateParameters;
  otherAx: SeparateParameters;
  overrides: Record<string, SeparateParameters>;
} = {
  memory: {},
  emotion: {},
  translate: {},
  otherAx: {},
  overrides: {},
};
const providerOverrides: Record<keyof typeof axisModels, ProviderModelOverride> = {
  memory: {},
  emotion: {},
  translate: {},
  otherAx: {},
};

const separateParametersSchema: z.ZodType<SeparateParameters> = z.object({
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
const providerModelOverrideSchema: z.ZodType<ProviderModelOverride> = z.object({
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
});
const emptySeparateParameters = () => ({});
const separateParameterSetSchema = z.object({
  memory: separateParametersSchema.catch(emptySeparateParameters),
  emotion: separateParametersSchema.catch(emptySeparateParameters),
  translate: separateParametersSchema.catch(emptySeparateParameters),
  otherAx: separateParametersSchema.catch(emptySeparateParameters),
  overrides: z.record(z.string(), separateParametersSchema).catch(() => ({})),
});
const emptyProviderOverride = () => ({});
const providerOverridesSchema = z.object({
  memory: providerModelOverrideSchema.catch(emptyProviderOverride),
  emotion: providerModelOverrideSchema.catch(emptyProviderOverride),
  translate: providerModelOverrideSchema.catch(emptyProviderOverride),
  otherAx: providerModelOverrideSchema.catch(emptyProviderOverride),
});
const oobaRequestParamsSchema: z.ZodType<OobaChatCompletionRequestParams> =
  z.object({
    mode: z.enum(["instruct", "chat", "chat-instruct"]).catch("instruct"),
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
  });
const optionalNullishString = z
  .string()
  .nullish()
  .transform((value) => (value === null ? undefined : value));
const optionalNullishBoolean = z
  .boolean()
  .nullish()
  .transform((value) => (value === null ? undefined : value));
const customScriptSchema: z.ZodType<customscript> = z.object({
  comment: z.string(),
  in: z.string(),
  out: z.string(),
  type: z.string(),
  flag: optionalNullishString,
  ableFlag: optionalNullishBoolean,
});
const promptRoleSchema = z.enum(["user", "bot", "system"]);
const optionalNullishPromptRole = promptRoleSchema
  .nullish()
  .transform((value) => (value === null ? undefined : value));
const promptItemSchema: z.ZodType<PromptItem> = z.union([
  z.object({
    type: z.enum(["plain", "jailbreak", "cot"]),
    type2: z.enum(["normal", "globalNote", "main"]),
    text: z.string(),
    role: promptRoleSchema,
    name: optionalNullishString,
  }),
  z.object({
    type: z.enum([
      "persona",
      "description",
      "lorebook",
      "postEverything",
      "memory",
    ]),
    innerFormat: optionalNullishString,
    role2: optionalNullishPromptRole,
    name: optionalNullishString,
  }),
  z.object({
    type: z.literal("authornote"),
    innerFormat: optionalNullishString,
    defaultText: optionalNullishString,
    role2: optionalNullishPromptRole,
    name: optionalNullishString,
  }),
  z.object({
    type: z.literal("chat"),
    rangeStart: z.number(),
    rangeEnd: z.union([z.number(), z.literal("end")]),
    chatAsOriginalOnSystem: optionalNullishBoolean,
    name: optionalNullishString,
  }),
  z.object({
    type: z.literal("chatML"),
    text: z.string(),
    name: optionalNullishString,
  }),
  z.object({
    type: z.literal("cache"),
    name: z.string(),
    depth: z.number(),
    role: z.enum(["user", "assistant", "system", "all"]),
  }),
]);
const dynamicOutputSchema: z.ZodType<DynamicOutput> = z.object({
  autoAdjustSchema: z.boolean().catch(false),
  dynamicMessages: z.boolean().catch(false),
  dynamicMemory: z.boolean().catch(false),
  dynamicResponseTiming: z.boolean().catch(false),
  dynamicOutputPrompt: z.boolean().catch(false),
  showTypingEffect: z.boolean().catch(false),
  dynamicRequest: z.boolean().catch(false),
});
const formattingOrderItemSchema = z.enum(FormatingOrderItemKeys);
const llmFlagSchema = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
  z.literal(6),
  z.literal(7),
  z.literal(8),
  z.literal(9),
  z.literal(10),
  z.literal(11),
  z.literal(12),
  z.literal(13),
  z.literal(14),
  z.literal(15),
  z.literal(16),
  z.literal(17),
  z.literal(18),
  z.literal(19),
  z.literal(20),
  z.literal(21),
  z.literal(22),
  z.literal(23),
  z.literal(24),
  z.literal(25),
  z.literal(26),
  z.literal(27),
  z.literal(28),
]);
const fallbackModelsSchema = z.object({
  memory: z.array(z.string()).catch(() => []),
  emotion: z.array(z.string()).catch(() => []),
  translate: z.array(z.string()).catch(() => []),
  otherAx: z.array(z.string()).catch(() => []),
  model: z.array(z.string()).catch(() => []),
});

export const presetSchema = z.object({
  apiType: retain(defaultString("gemini-3-flash-preview")),
  localNetworkMode: retain(defaultBoolean(false)),
  localNetworkTimeoutSec: retain(defaultNumber(600)),
  mainPrompt: retain(defaultString(defaultMainPrompt)),
  jailbreak: retain(defaultString(defaultJailbreak)),
  globalNote: retain(defaultString()),
  temperature: retain(defaultNumber(80)),
  maxContext: retain(defaultNumber(4000)),
  maxResponse: retain(defaultNumber(300)),
  frequencyPenalty: retain(defaultNumber(70)),
  PresensePenalty: retain(defaultNumber(70)),
  formatingOrder: retain(
    z
      .array(formattingOrderItemSchema)
      .catch(() => [...FormatingOrderItemKeys]),
  ),
  aiModel: retain(defaultString("gemini-3-flash-preview")),
  subModel: retain(defaultString("gemini-3-flash-preview")),
  googleSafetySettings: z
    .partialRecord(
      z.enum(GOOGLE_SAFETY_CATEGORIES),
      z.enum(GOOGLE_SAFETY_THRESHOLDS),
    )
    .catch(() => ({})),
  currentPluginProvider: retain(defaultString()),
  textgenWebUIStreamURL: retain(defaultString()),
  textgenWebUIBlockingURL: retain(defaultString()),
  forceReplaceUrl: retain(defaultString()),
  promptPreprocess: retain(defaultBoolean(false)),
  bias: retain(defaultArray(z.tuple([z.string(), z.number()]))),
  koboldURL: retain(defaultString()),
  proxyKey: retain(defaultString()),
  ooba: retain(defaultLooseObject(oobaDefaults)),
  ainconfig: retain(defaultLooseObject(ainDefaults)),
  openrouterRequestModel: retain(defaultString("openai/gpt-3.5-turbo")),
  openrouterSubRequestModel: retain(defaultString("openai/gpt-3.5-turbo")),
  proxyRequestModel: retain(defaultString()),
  NAISettings: retain(defaultLooseObject(naiDefaults)),
  autoSuggestPrompt: retain(defaultString(defaultAutoSuggestPrompt)),
  autoSuggestPrefix: retain(defaultString()),
  autoSuggestClean: retain(defaultBoolean(true)),
  promptTemplate: z
    .array(promptItemSchema)
    .nullable()
    .catch(null),
  NAIadventure: defaultBoolean(false),
  NAIappendName: defaultBoolean(false),
  localStopStrings: z.array(z.string()).optional().catch(undefined),
  customProxyRequestModel: defaultString(),
  customProxySubRequestModel: defaultString(),
  reverseProxyOobaArgs: defaultObject(oobaRequestParamsSchema, () =>
    clone({ mode: "instruct" }),
  ),
  top_p: defaultNumber(1),
  promptSettings: defaultLooseObject({
    ...promptSettingsDefaults,
    trimStartNewChat: z.boolean().optional().catch(undefined),
  }),
  repetition_penalty: z.number().optional().catch(undefined),
  min_p: z.number().optional().catch(undefined),
  top_a: z.number().optional().catch(undefined),
  openrouterProvider: z
    .object({
      order: defaultStringArray(),
      only: defaultStringArray(),
      ignore: defaultStringArray(),
    })
    .optional()
    .catch(undefined),
  useInstructPrompt: defaultBoolean(false),
  customPromptTemplateToggle: defaultString(),
  templateDefaultVariables: defaultString(),
  moduleIntergration: defaultString(),
  top_k: retain(defaultNumber(0)),
  instructChatTemplate: retain(defaultString("chatml")),
  JinjaTemplate: retain(defaultString()),
  jsonSchemaEnabled: defaultBoolean(false),
  jsonSchema: defaultString(),
  strictJsonSchema: defaultBoolean(true),
  extractJson: defaultString(),
  groupOtherBotRole: defaultString("user"),
  groupTemplate: defaultString(),
  seperateParametersEnabled: defaultBoolean(false),
  customAPIFormat: z
    .enum(LLMFormat)
    .catch(LLMFormat.OpenAICompatible),
  systemContentReplacement: defaultString(),
  systemRoleReplacement: z.enum(["user", "assistant"]).catch("user"),
  customFlags: defaultArray(llmFlagSchema),
  enableCustomFlags: defaultBoolean(false),
  regex: defaultArray(customScriptSchema),
  reasonEffort: defaultNumber(0),
  thinkingTokens: z.number().nullable().catch(null),
  thinkingType: z.enum(["off", "budget", "adaptive"]).catch("budget"),
  deepseekThinkingType: z.enum(["off", "enabled"]).catch("off"),
  adaptiveThinkingEffort: z
    .enum(["low", "medium", "high", "xhigh", "max"])
    .catch("high"),
  deepseekReasoningEffort: z.enum(["high", "max"]).catch("high"),
  outputImageModal: defaultBoolean(false),
  seperateModelsForAxModels: defaultBoolean(false),
  seperateModels: defaultObject(
    z.object({
      memory: defaultString(),
      emotion: defaultString(),
      translate: defaultString(),
      otherAx: defaultString(),
    }),
    () => clone(axisModels),
  ),
  providerModelOverrides: defaultObject(providerOverridesSchema, () =>
    clone(providerOverrides),
  ),
  fallbackModels: defaultObject(fallbackModelsSchema, () => ({
    memory: [],
    emotion: [],
    translate: [],
    otherAx: [],
    model: [],
  })),
  fallbackWhenBlankResponse: defaultBoolean(false),
  seperateParameters: defaultObject(separateParameterSetSchema, () =>
    clone(separateParameters),
  ),
  modelTools: defaultStringArray(),
  verbosity: defaultNumber(1),
  dynamicOutput: dynamicOutputSchema.optional().catch(undefined),
});

export type PresetSettings = z.infer<typeof presetSchema>;
export type PresetSettingKey = keyof PresetSettings;
const PRESET_SETTING_KEY_SCHEMA = presetSchema.keyof();
export const PRESET_SETTING_KEYS: readonly PresetSettingKey[] = Object.freeze(
  PRESET_SETTING_KEY_SCHEMA.options,
);
export function retainsMissingPresetField(key: PresetSettingKey): boolean {
  return retainedFields.has(presetSchema.shape[key]);
}
export function createPresetSettings(input: unknown = {}): PresetSettings {
  return clone(presetSchema.parse(input));
}
