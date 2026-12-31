import {
  parseJsonWithSchema,
  safeParseJsonWithSchema,
} from "@risuai/protocol/boundaries/json.ts";
import { z } from "zod";
import { tokenizeAccurate } from "../../tokenizer/tokenizer";
import { presetTemplate } from "../../storage/presets/presetDefaults";

import { alertError, alertNormal } from "../../gui/alert";
import type { OobaChatCompletionRequestParams } from "@risuai/protocol/domain/ooba.ts";

import { presetSchema } from "@risuai/protocol/domain/presetSchema.ts";
import type { PresetUpdate } from "@risuai/protocol/domain/preset.ts";
import type { botPreset } from "@risuai/protocol/domain/database.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import type {
  PromptItem,
  PromptRole,
} from "../../../../shared/protocol/domain/promptTypes.ts";

async function saveConvertedPresetToStorage(
  preset: Partial<botPreset> & { id?: string; name?: string },
  position: number,
  sql: ISqlStorage,
): Promise<string> {
  const { id, name, image, openAIKey, forceReplaceUrl2, ...rawSettings } =
    preset;
  void openAIKey;
  void forceReplaceUrl2;
  const normalized = presetSchema.parse(rawSettings);
  const patch: PresetUpdate = {
    ...normalized,
    name: name ?? "New Preset",
    ...(image !== undefined ? { image } : {}),
  };
  if (id) {
    await sql.preset.update(id, patch);
    await sql.preset.move(id, position);
    return id;
  }
  const created = await sql.preset.create(patch.name ?? "New Preset");
  await created.update(patch);
  await sql.preset.move(created.id, position);
  return created.id;
}

export async function tokenizePreset(
  prompts: PromptItem[],
  consti: boolean = false,
) {
  let total = 0;
  for (const prompt of prompts) {
    total += await tokenizePresetItem(prompt, consti);
  }

  return total;
}

async function tokenizePresetItem(
  prompt: PromptItem,
  consti: boolean,
): Promise<number> {
  if (prompt.type === "plain" || prompt.type === "jailbreak") {
    return await tokenizeAccurate(prompt.text, consti);
  }
  if (
    prompt.type === "persona" ||
    prompt.type === "description" ||
    prompt.type === "lorebook" ||
    prompt.type === "postEverything" ||
    prompt.type === "authornote" ||
    prompt.type === "memory"
  ) {
    if (prompt.innerFormat) {
      return await tokenizeAccurate(prompt.innerFormat, consti);
    }
  }
  return 0;
}

function normalizeImportedPromptRole(role: string | undefined): PromptRole {
  if (role === "user" || role === "bot" || role === "system") return role;

  if (role === "assistant" || role === "char") return "bot";

  return "system";
}

const OOBA_PARAM_KEYS = [
  "tokenizer",
  "min_p",
  "top_k",
  "repetition_penalty",
  "repetition_penalty_range",
  "typical_p",
  "tfs",
  "top_a",
  "epsilon_cutoff",
  "eta_cutoff",
  "guidance_scale",
  "negative_prompt",
  "penalty_alpha",
  "mirostat_mode",
  "mirostat_tau",
  "mirostat_eta",
  "temperature_last",
  "do_sample",
  "seed",
  "encoder_repetition_penalty",
  "no_repeat_ngram_size",
  "min_length",
  "num_beams",
  "length_penalty",
  "early_stopping",
  "truncation_length",
  "max_tokens_second",
  "custom_token_bans",
  "auto_max_new_tokens",
  "ban_eos_token",
  "add_bos_token",
  "skip_special_tokens",
  "grammar_string",
] as const;

export type OobaParamKey = (typeof OOBA_PARAM_KEYS)[number];

const oobaParamSchemas = {
  tokenizer: z.string(),
  min_p: z.number(),
  top_k: z.number(),
  repetition_penalty: z.number(),
  repetition_penalty_range: z.number(),
  typical_p: z.number(),
  tfs: z.number(),
  top_a: z.number(),
  epsilon_cutoff: z.number(),
  eta_cutoff: z.number(),
  guidance_scale: z.number(),
  negative_prompt: z.string(),
  penalty_alpha: z.number(),
  mirostat_mode: z.number(),
  mirostat_tau: z.number(),
  mirostat_eta: z.number(),
  temperature_last: z.boolean(),
  do_sample: z.boolean(),
  seed: z.number(),
  encoder_repetition_penalty: z.number(),
  no_repeat_ngram_size: z.number(),
  min_length: z.number(),
  num_beams: z.number(),
  length_penalty: z.number(),
  early_stopping: z.boolean(),
  truncation_length: z.number(),
  max_tokens_second: z.number(),
  custom_token_bans: z.string(),
  auto_max_new_tokens: z.boolean(),
  ban_eos_token: z.boolean(),
  add_bos_token: z.boolean(),
  skip_special_tokens: z.boolean(),
  grammar_string: z.string(),
};

const oobaParamsSchema = z.strictObject(oobaParamSchemas).partial();

const parametersFileSchema = oobaParamsSchema.extend({
  samplers: z.array(z.string()).default([]),
  temp: z.number(),
  rep_pen: z.number(),
  min_length: z.number(),
  top_p: z.number().optional(),
  freq_pen: z.number().optional(),
  presence_penalty: z.number().optional(),
});
type ParametersFileData = z.infer<typeof parametersFileSchema>;

const stPromptEntrySchema = z.strictObject({
  identifier: z.string().optional(),
  content: z.string().optional(),
  role: z.string().optional(),
});
type StPromptEntry = z.infer<typeof stPromptEntrySchema>;

const stOrderEntrySchema = z
  .strictObject({
    identifier: z.string().optional(),
    enabled: z.boolean().optional(),
  })
  .transform((entry) => ({
    identifier: entry.identifier ?? "",
    enabled: entry.enabled === true,
  }));
type StOrderEntry = z.infer<typeof stOrderEntrySchema>;

const stPromptOrderGroupSchema = z.strictObject({
  order: z.array(stOrderEntrySchema).optional(),
});

const stChatPresetSchema = z.strictObject({
  chat_completion_source: z.string(),
  prompts: z.array(stPromptEntrySchema),
  prompt_order: z.array(stPromptOrderGroupSchema),
  assistant_prefill: z.string().optional(),
  temperature: z.number().optional(),
  top_p: z.number().optional(),
  top_k: z.number().optional(),
  top_a: z.number().optional(),
  min_p: z.number().optional(),
  repetition_penalty: z.number().optional(),
  frequency_penalty: z.number().optional(),
  presence_penalty: z.number().optional(),
});
type StChatPresetData = z.infer<typeof stChatPresetSchema>;

const stContextSchema = z.strictObject({
  story_string: z.string(),
  chat_start: z.string(),
});

const instDataSchema = z.strictObject({
  system_prompt: z.string().default(""),
  input_sequence: z.string().default(""),
  output_sequence: z.string().default(""),
  last_output_sequence: z.string().default(""),
  system_sequence: z.string().default(""),
  stop_sequence: z.string().default(""),
  system_sequence_prefix: z.string().default(""),
  system_sequence_suffix: z.string().default(""),
  first_output_sequence: z.string().default(""),
  output_suffix: z.string().default(""),
  input_suffix: z.string().default(""),
  system_suffix: z.string().default(""),
  user_alignment_message: z.string().default(""),
  system_same_as_user: z.boolean().default(false),
  last_system_sequence: z.string().default(""),
  first_input_sequence: z.string().default(""),
  last_input_sequence: z.string().default(""),
  name: z.string().default(""),
});
type InstData = z.infer<typeof instDataSchema>;

const stInstDetectionSchema = z.strictObject({
  input_sequence: z.string(),
  output_sequence: z.string(),
});

const promptJsonTypeSchema = z.union([
  stChatPresetSchema.transform(() => "STCHAT" as const),
  parametersFileSchema.transform(() => "PARAMETERS" as const),
  stContextSchema.transform(() => "STCONTEXT" as const),
  stInstDetectionSchema.transform(() => "STINST" as const),
]);

export function detectPromptJSONType(text: string) {
  const parsed = safeParseJsonWithSchema(text, promptJsonTypeSchema);
  return parsed?.success ? parsed.data : "NOTSUPPORTED";
}

const typePriority = ["STINST", "PARAMETERS", "STCONTEXT", "STCHAT"];

function readStOrder(root: StChatPresetData): StOrderEntry[] {
  const firstOrder = root.prompt_order.at(0);
  if (!firstOrder?.order) return [];
  return firstOrder.order.filter((entry) => entry.enabled);
}

const ST_FIXED_PROMPTS: {
  [key: string]: PromptItem | null | undefined;
} = {
  dialogueExamples: null,
  charPersonality: null,
  scenario: null,
  worldInfoAfter: null,
  chatHistory: { type: "chat", rangeEnd: "end", rangeStart: 0 },
  worldInfoBefore: { type: "lorebook" },
  charDescription: { type: "description" },
  personaDescription: { type: "persona" },
};

function convertStPromptItem(prompt: StPromptEntry): PromptItem | null {
  const fixed = prompt.identifier
    ? ST_FIXED_PROMPTS[prompt.identifier]
    : undefined;
  if (fixed !== undefined) return fixed;
  const text = prompt.content ?? "";
  const role = normalizeImportedPromptRole(prompt.role);
  if (prompt.identifier === "main") {
    return { type: "plain", type2: "main", text, role };
  }
  if (prompt.identifier === "jailbreak" || prompt.identifier === "nsfw") {
    return { type: "jailbreak", type2: "normal", text, role };
  }
  console.log(prompt);
  return { type: "plain", type2: "normal", text, role };
}

export function stChatConvert(root: StChatPresetData): PromptItem[] {
  const prompts = root.prompts;
  const order = readStOrder(root);
  const promptTemplate: PromptItem[] = [];

  for (const entry of order) {
    const prompt = prompts.find((p) => p.identifier === entry.identifier);
    if (!prompt) {
      console.log("Prompt not found", entry);
      continue;
    }
    const converted = convertStPromptItem(prompt);
    if (converted) promptTemplate.push(converted);
  }
  const assistantPrefill = root.assistant_prefill;
  if (assistantPrefill) {
    promptTemplate.push({ type: "postEverything" });
    promptTemplate.push({
      type: "plain",
      type2: "main",
      text: `{{#if {{prefill_supported}}}}${assistantPrefill}{{/if}}`,
      role: "bot",
    });
  }

  return promptTemplate;
}

export const OobaParams: string[] = [...OOBA_PARAM_KEYS];

type OobaSetter<T> = (
  target: OobaChatCompletionRequestParams,
  value: T,
) => OobaChatCompletionRequestParams;

const OOBA_NUMERIC_SETTERS: {
  [key: string]: OobaSetter<number> | undefined;
} = {
  min_p: (t, v) => ({ ...t, min_p: v }),
  top_k: (t, v) => ({ ...t, top_k: v }),
  repetition_penalty: (t, v) => ({ ...t, repetition_penalty: v }),
  repetition_penalty_range: (t, v) => ({ ...t, repetition_penalty_range: v }),
  typical_p: (t, v) => ({ ...t, typical_p: v }),
  tfs: (t, v) => ({ ...t, tfs: v }),
  top_a: (t, v) => ({ ...t, top_a: v }),
  epsilon_cutoff: (t, v) => ({ ...t, epsilon_cutoff: v }),
  eta_cutoff: (t, v) => ({ ...t, eta_cutoff: v }),
  guidance_scale: (t, v) => ({ ...t, guidance_scale: v }),
  penalty_alpha: (t, v) => ({ ...t, penalty_alpha: v }),
  mirostat_mode: (t, v) => ({ ...t, mirostat_mode: v }),
  mirostat_tau: (t, v) => ({ ...t, mirostat_tau: v }),
  mirostat_eta: (t, v) => ({ ...t, mirostat_eta: v }),
  seed: (t, v) => ({ ...t, seed: v }),
  encoder_repetition_penalty: (t, v) => ({
    ...t,
    encoder_repetition_penalty: v,
  }),
  no_repeat_ngram_size: (t, v) => ({ ...t, no_repeat_ngram_size: v }),
  min_length: (t, v) => ({ ...t, min_length: v }),
  num_beams: (t, v) => ({ ...t, num_beams: v }),
  length_penalty: (t, v) => ({ ...t, length_penalty: v }),
  truncation_length: (t, v) => ({ ...t, truncation_length: v }),
  max_tokens_second: (t, v) => ({ ...t, max_tokens_second: v }),
};

const OOBA_BOOLEAN_SETTERS: {
  [key: string]: OobaSetter<boolean> | undefined;
} = {
  temperature_last: (t, v) => ({ ...t, temperature_last: v }),
  do_sample: (t, v) => ({ ...t, do_sample: v }),
  early_stopping: (t, v) => ({ ...t, early_stopping: v }),
  auto_max_new_tokens: (t, v) => ({ ...t, auto_max_new_tokens: v }),
  ban_eos_token: (t, v) => ({ ...t, ban_eos_token: v }),
  add_bos_token: (t, v) => ({ ...t, add_bos_token: v }),
  skip_special_tokens: (t, v) => ({ ...t, skip_special_tokens: v }),
};

const OOBA_STRING_SETTERS: {
  [key: string]: OobaSetter<string> | undefined;
} = {
  tokenizer: (t, v) => ({ ...t, tokenizer: v }),
  negative_prompt: (t, v) => ({ ...t, negative_prompt: v }),
  custom_token_bans: (t, v) => ({ ...t, custom_token_bans: v }),
  grammar_string: (t, v) => ({ ...t, grammar_string: v }),
};

function applyOobaParam(
  target: OobaChatCompletionRequestParams,
  key: string,
  rawValue: string | number | boolean | undefined,
): OobaChatCompletionRequestParams {
  const numeric = OOBA_NUMERIC_SETTERS[key];
  if (numeric) return numeric(target, Number(rawValue));
  const boolean = OOBA_BOOLEAN_SETTERS[key];
  if (boolean) return boolean(target, Boolean(rawValue));
  const string = OOBA_STRING_SETTERS[key];
  if (string) {
    return string(target, typeof rawValue === "string" ? rawValue : "");
  }
  return target;
}

type PresetNumericParamKey =
  | "temperature"
  | "top_p"
  | "top_k"
  | "top_a"
  | "min_p"
  | "repetition_penalty"
  | "frequencyPenalty"
  | "PresensePenalty";

interface PromptConversionState {
  preset: botPreset;
  instData: InstData;
  samplers: string[];
  oobaData: OobaChatCompletionRequestParams;
  storyString: string;
  chatStart: string;
}

interface ParamUpdateInput {
  state: PromptConversionState;
  setname: PresetNumericParamKey;
  sourceName: string;
  rawValue: number | undefined;
  multiplier?: number;
}

function applyParamUpdate(input: ParamUpdateInput): void {
  const sourceName = input.sourceName;
  const multiplier = input.multiplier ?? 1;
  if (input.state.samplers.includes(sourceName)) {
    input.state.preset[input.setname] = Number(input.rawValue) * multiplier;
  } else {
    input.state.preset[input.setname] = -1000;
  }
  if (OobaParams.includes(sourceName)) {
    input.state.oobaData = applyOobaParam(
      input.state.oobaData,
      sourceName,
      input.rawValue,
    );
  }
}

function applySamplerParams(
  state: PromptConversionState,
  data: ParametersFileData,
): void {
  for (const key of OOBA_PARAM_KEYS) {
    if (!state.samplers.includes(key)) continue;
    const value = data[key];
    if (value === undefined) continue;
    state.oobaData = applyOobaParam(state.oobaData, key, value);
  }
}

function applyParametersFile(
  state: PromptConversionState,
  data: ParametersFileData,
): void {
  state.samplers = data.samplers;
  applyParamUpdate({
    state,
    setname: "temperature",
    sourceName: "temp",
    rawValue: data.temp,
    multiplier: 100,
  });
  applyParamUpdate({
    state,
    setname: "top_p",
    sourceName: "top_p",
    rawValue: data.top_p,
  });
  applyParamUpdate({
    state,
    setname: "top_k",
    sourceName: "top_k",
    rawValue: data.top_k,
  });
  applyParamUpdate({
    state,
    setname: "top_a",
    sourceName: "top_a",
    rawValue: data.top_a,
  });
  applyParamUpdate({
    state,
    setname: "min_p",
    sourceName: "min_p",
    rawValue: data.min_p,
  });
  applyParamUpdate({
    state,
    setname: "repetition_penalty",
    sourceName: "rep_pen",
    rawValue: data.rep_pen,
  });
  applyParamUpdate({
    state,
    setname: "frequencyPenalty",
    sourceName: "freq_pen",
    rawValue: data.freq_pen,
    multiplier: 100,
  });
  applyParamUpdate({
    state,
    setname: "PresensePenalty",
    sourceName: "presence_penalty",
    rawValue: data.presence_penalty,
    multiplier: 100,
  });
  applySamplerParams(state, data);
}

function applyStChatParameters(
  state: PromptConversionState,
  data: StChatPresetData,
): void {
  state.samplers = [];
  applyParamUpdate({
    state,
    setname: "temperature",
    sourceName: "temperature",
    rawValue: data.temperature,
    multiplier: 100,
  });
  applyParamUpdate({
    state,
    setname: "top_p",
    sourceName: "top_p",
    rawValue: data.top_p,
  });
  applyParamUpdate({
    state,
    setname: "top_k",
    sourceName: "top_k",
    rawValue: data.top_k,
  });
  applyParamUpdate({
    state,
    setname: "top_a",
    sourceName: "top_a",
    rawValue: data.top_a,
  });
  applyParamUpdate({
    state,
    setname: "min_p",
    sourceName: "min_p",
    rawValue: data.min_p,
  });
  applyParamUpdate({
    state,
    setname: "repetition_penalty",
    sourceName: "repetition_penalty",
    rawValue: data.repetition_penalty,
  });
  applyParamUpdate({
    state,
    setname: "frequencyPenalty",
    sourceName: "frequency_penalty",
    rawValue: data.frequency_penalty,
    multiplier: 100,
  });
  applyParamUpdate({
    state,
    setname: "PresensePenalty",
    sourceName: "presence_penalty",
    rawValue: data.presence_penalty,
    multiplier: 100,
  });
  state.preset.promptTemplate = stChatConvert(data);
}

function applyInstFile(
  state: PromptConversionState,
  data: InstData,
): void {
  const instData: InstData = { ...data };
  if (instData.system_same_as_user) {
    instData.system_sequence = "";
    instData.system_sequence_prefix = instData.input_sequence;
    instData.system_sequence_suffix = instData.output_sequence;
  }
  state.instData = instData;
}

function applyConversionFile(
  state: PromptConversionState,
  fileType: string,
  content: string,
): void {
  switch (fileType) {
    case "STINST":
      applyInstFile(state, parseJsonWithSchema(content, instDataSchema));
      break;
    case "PARAMETERS":
      applyParametersFile(
        state,
        parseJsonWithSchema(content, parametersFileSchema),
      );
      break;
    case "STCONTEXT": {
      const data = parseJsonWithSchema(content, stContextSchema);
      state.storyString = data.story_string;
      state.chatStart = data.chat_start;
      break;
    }
    case "STCHAT":
      applyStChatParameters(
        state,
        parseJsonWithSchema(content, stChatPresetSchema),
      );
      break;
  }
}

function buildJinjaTemplate(state: PromptConversionState): string {
  const instData = state.instData;
  let jinja = state.storyString
    .replace(/{{user}}/gi, "{{risu_user}}")
    .replace(/{{user}}/gi, "{{risu_user}}")
    .replace(/{{system_prompt}}/gi, instData.system_prompt)
    .replace(/{{system}}/gi, instData.system_prompt)
    .replace(/{{#if (.+?){{\/if}}/gis, "")
    .replace(/{{(.+?)}}/gi, "")
    .replace(/\n\n+/g, "\n\n");
  jinja += state.chatStart;
  jinja += `{% for message in messages %}`;
  jinja += `{% if message.role == 'user' %}`;
  jinja += instData.input_sequence;
  jinja += `{{ message.content }}`;
  jinja += instData.input_suffix;
  jinja += `{% endif %}`;
  jinja += `{% if message.role == 'assistant' %}`;
  jinja += instData.output_sequence;
  jinja += `{{ message.content }}`;
  jinja += instData.output_suffix;
  jinja += `{% endif %}`;
  jinja += `{% if message.role == 'system' %}`;
  jinja += instData.system_sequence;
  jinja += instData.system_sequence_prefix;
  jinja += `{{ message.content }}`;
  jinja += instData.system_sequence_suffix;
  jinja += instData.system_suffix;
  jinja += `{% endif %}`;
  jinja += `{% endfor %}`;
  jinja += instData.output_sequence;
  return jinja;
}

function buildLegacyPromptTemplate(): PromptItem[] {
  return [
    { type: "plain", type2: "main", text: "", role: "system" },
    { type: "description" },
    { type: "persona" },
    { type: "lorebook" },
    { type: "chat", rangeStart: 0, rangeEnd: "end" },
    { type: "authornote" },
    { type: "plain", type2: "globalNote", text: "", role: "system" },
  ];
}

async function saveStChatPreset(state: PromptConversionState): Promise<void> {
  state.preset.aiModel = "openrouter";
  state.preset.subModel = "openrouter";
  const sql = await getSqlStorage();
  const position = await sql.preset.count();
  await saveConvertedPresetToStorage(state.preset, position, sql);
  void alertNormal(
    "Preset converted successfully. You can find it in bot setting presets",
  );
}

async function saveLegacyPreset(state: PromptConversionState): Promise<void> {
  state.preset.reverseProxyOobaArgs = state.oobaData;
  state.preset.promptTemplate = buildLegacyPromptTemplate();
  state.preset.instructChatTemplate = "jinja";
  state.preset.JinjaTemplate = buildJinjaTemplate(state);
  state.preset.aiModel = "openrouter";
  state.preset.subModel = "openrouter";
  state.preset.useInstructPrompt = true;
  state.preset.name ||= "Converted from JSON";
  const sql = await getSqlStorage();
  const position = await sql.preset.count();
  await saveConvertedPresetToStorage(state.preset, position, sql);
  void alertNormal(
    "Preset converted successfully. You can find it in bot setting presets",
  );
}

export async function promptConvertion(
  files: { name: string; content: string; type: string }[],
) {
  const sortedFiles = files
    .filter((x) => x.type !== "NOTSUPPORTED")
    .sort((a, b) => {
      return typePriority.indexOf(a.type) - typePriority.indexOf(b.type);
    });
  let type = "";
  if (sortedFiles.findIndex((x) => x.type === "STINST") !== -1) {
    type = "STINST";
  }
  if (sortedFiles.findIndex((x) => x.type === "STCHAT") !== -1) {
    if (type !== "") {
      void alertError(`Both ${type} and STCHAT are not supported together.`);
      return;
    }
    type = "STCHAT";
  }

  const preset = safeStructuredClone(presetTemplate);
  preset.name = "";
  const state: PromptConversionState = {
    preset,
    instData: instDataSchema.parse({}),
    samplers: [],
    oobaData: { mode: "instruct" },
    storyString: "",
    chatStart: "",
  };

  for (const file of sortedFiles) {
    state.preset.name ||= state.instData.name;
    applyConversionFile(state, file.type, file.content);
  }

  if (type === "STCHAT") {
    await saveStChatPreset(state);
    return;
  }
  await saveLegacyPreset(state);
}
