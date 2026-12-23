import { tokenizeAccurate } from "../../tokenizer/tokenizer";
import { presetTemplate } from "../../storage/presets/presetDefaults";

import { alertError, alertNormal } from "../../gui/alert";
import type { OobaChatCompletionRequestParams } from "@risuai/protocol/domain/ooba.ts";

import { createPresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
import type { PresetUpdate } from "@risuai/protocol/domain/preset.ts";
import type { botPreset } from "@risuai/protocol/domain/database.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";
import {
  parseJsonObject,
  parseJsonValue,
} from "@risuai/protocol/jsonValue.ts";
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
  const normalized = createPresetSettings(preset);
  const patch: PresetUpdate = {
    ...normalized,
    name: preset.name ?? "New Preset",
    ...(preset.image !== undefined ? { image: preset.image } : {}),
  };
  if (preset.id) {
    await sql.preset.update(preset.id, patch);
    await sql.preset.move(preset.id, position);
    return preset.id;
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

function normalizeImportedPromptRole(role: unknown): PromptRole {
  if (role === "user" || role === "bot" || role === "system") return role;

  if (role === "assistant" || role === "char") return "bot";

  return "system";
}

const BLOCKED_OBJECT_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/**
 * Reads a non-blocked own property value from a parsed JSON object.
 * 파싱된 JSON 객체에서 차단되지 않은 자체 속성 값을 읽습니다.
 */
function readOwnJsonProperty(
  obj: JsonObject,
  key: string,
): JsonValue | undefined {
  if (BLOCKED_OBJECT_KEYS.has(key) || !Object.hasOwn(obj, key)) {
    return undefined;
  }
  return obj[key];
}

function readString(obj: JsonObject, key: string): string | undefined {
  const value = readOwnJsonProperty(obj, key);
  return typeof value === "string" ? value : undefined;
}

function readBoolean(obj: JsonObject, key: string): boolean | undefined {
  const value = readOwnJsonProperty(obj, key);
  return typeof value === "boolean" ? value : undefined;
}

function readArrayProperty(obj: JsonObject, key: string): JsonValue[] | null {
  const value = readOwnJsonProperty(obj, key);
  if (!Array.isArray(value)) return null;
  const result: JsonValue[] = [];
  for (const item of value) {
    const parsed = parseJsonValue(item);
    if (parsed === null) return null;
    result.push(parsed);
  }
  return result;
}

function readStringArrayProperty(obj: JsonObject, key: string): string[] {
  const values = readArrayProperty(obj, key);
  if (!values) return [];
  const result: string[] = [];
  for (const value of values) {
    if (typeof value === "string") result.push(value);
  }
  return result;
}

function hasProperty(obj: JsonObject, key: string): boolean {
  const value = readOwnJsonProperty(obj, key);
  return value !== null && value !== undefined;
}

function isStChatPresetJson(obj: JsonObject): boolean {
  return (
    hasProperty(obj, "chat_completion_source") &&
    Array.isArray(readOwnJsonProperty(obj, "prompts")) &&
    Array.isArray(readOwnJsonProperty(obj, "prompt_order"))
  );
}

function isParametersJson(obj: JsonObject): boolean {
  return (
    hasProperty(obj, "temp") &&
    hasProperty(obj, "rep_pen") &&
    hasProperty(obj, "min_length")
  );
}

function isStContextJson(obj: JsonObject): boolean {
  return (
    hasProperty(obj, "story_string") && hasProperty(obj, "chat_start")
  );
}

function isStInstJson(obj: JsonObject): boolean {
  return (
    hasProperty(obj, "input_sequence") &&
    hasProperty(obj, "output_sequence")
  );
}

export function detectPromptJSONType(text: string) {
  try {
    const parsedValue: unknown = JSON.parse(text);
    const parsed = parseJsonObject(parsedValue);
    if (!parsed) return "NOTSUPPORTED";
    if (isStChatPresetJson(parsed)) return "STCHAT";
    if (isParametersJson(parsed)) return "PARAMETERS";
    if (isStContextJson(parsed)) return "STCONTEXT";
    if (isStInstJson(parsed)) return "STINST";
  } catch {
    return "NOTSUPPORTED";
  }
  return "NOTSUPPORTED";
}

const typePriority = ["STINST", "PARAMETERS", "STCONTEXT", "STCHAT"];

type InstData = {
  system_prompt: string;
  input_sequence: string;
  output_sequence: string;
  last_output_sequence: string;
  system_sequence: string;
  stop_sequence: string;
  system_sequence_prefix: string;
  system_sequence_suffix: string;
  first_output_sequence: string;
  output_suffix: string;
  input_suffix: string;
  system_suffix: string;
  user_alignment_message: string;
  system_same_as_user: boolean;
  last_system_sequence: string;
  first_input_sequence: string;
  last_input_sequence: string;
  name: string;
};

interface StPromptEntry {
  identifier?: string;
  content?: string;
  role?: unknown;
}

interface StOrderEntry {
  identifier: string;
  enabled: boolean;
}

function readStPrompts(root: JsonObject | null): StPromptEntry[] {
  if (!root) return [];
  const rawPrompts = readArrayProperty(root, "prompts");
  if (!rawPrompts) return [];
  const result: StPromptEntry[] = [];
  for (const item of rawPrompts) {
    const obj = parseJsonObject(item);
    if (!obj) continue;
    result.push({
      identifier: readString(obj, "identifier"),
      content: readString(obj, "content"),
      role: readOwnJsonProperty(obj, "role"),
    });
  }
  return result;
}

function readStOrder(root: JsonObject | null): StOrderEntry[] {
  if (!root) return [];
  const promptOrder = readArrayProperty(root, "prompt_order");
  const firstOrder = promptOrder?.at(0);
  const orderObj = parseJsonObject(firstOrder);
  if (!orderObj) return [];
  const rawOrder = readArrayProperty(orderObj, "order");
  if (!rawOrder) return [];
  const result: StOrderEntry[] = [];
  for (const item of rawOrder) {
    const obj = parseJsonObject(item);
    if (!obj) continue;
    if (readBoolean(obj, "enabled")) {
      result.push({
        identifier: readString(obj, "identifier") ?? "",
        enabled: true,
      });
    }
  }
  return result;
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

export function stChatConvert(pre: unknown): PromptItem[] {
  const root = parseJsonObject(pre);
  const prompts = readStPrompts(root);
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
  const assistantPrefill = root
    ? readString(root, "assistant_prefill")
    : undefined;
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

export const OobaParams = [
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
];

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
  rawValue: unknown,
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

function createEmptyInstData(): InstData {
  return {
    system_prompt: "",
    input_sequence: "",
    output_sequence: "",
    last_output_sequence: "",
    system_sequence: "",
    stop_sequence: "",
    system_sequence_prefix: "",
    system_sequence_suffix: "",
    first_output_sequence: "",
    output_suffix: "",
    input_suffix: "",
    system_suffix: "",
    user_alignment_message: "",
    system_same_as_user: false,
    last_system_sequence: "",
    first_input_sequence: "",
    last_input_sequence: "",
    name: "",
  };
}

function stringField(obj: JsonObject, key: string): string {
  return readString(obj, key) ?? "";
}

function parseInstData(obj: JsonObject): InstData {
  return {
    system_prompt: stringField(obj, "system_prompt"),
    input_sequence: stringField(obj, "input_sequence"),
    output_sequence: stringField(obj, "output_sequence"),
    last_output_sequence: stringField(obj, "last_output_sequence"),
    system_sequence: stringField(obj, "system_sequence"),
    stop_sequence: stringField(obj, "stop_sequence"),
    system_sequence_prefix: stringField(obj, "system_sequence_prefix"),
    system_sequence_suffix: stringField(obj, "system_sequence_suffix"),
    first_output_sequence: stringField(obj, "first_output_sequence"),
    output_suffix: stringField(obj, "output_suffix"),
    input_suffix: stringField(obj, "input_suffix"),
    system_suffix: stringField(obj, "system_suffix"),
    user_alignment_message: stringField(obj, "user_alignment_message"),
    system_same_as_user: readBoolean(obj, "system_same_as_user") ?? false,
    last_system_sequence: stringField(obj, "last_system_sequence"),
    first_input_sequence: stringField(obj, "first_input_sequence"),
    last_input_sequence: stringField(obj, "last_input_sequence"),
    name: stringField(obj, "name"),
  };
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
  data: JsonObject;
  setname: PresetNumericParamKey;
  getname?: string;
  multiplier?: number;
}

function applyParamUpdate(input: ParamUpdateInput): void {
  const sourceName = input.getname || input.setname;
  const multiplier = input.multiplier ?? 1;
  const rawValue = readOwnJsonProperty(input.data, sourceName);
  if (input.state.samplers.includes(sourceName)) {
    input.state.preset[input.setname] = Number(rawValue) * multiplier;
  } else {
    input.state.preset[input.setname] = -1000;
  }
  if (OobaParams.includes(sourceName)) {
    input.state.oobaData = applyOobaParam(
      input.state.oobaData,
      sourceName,
      rawValue,
    );
  }
}

function applySamplerParams(
  state: PromptConversionState,
  data: JsonObject,
): void {
  for (const key of OobaParams) {
    if (!state.samplers.includes(key)) continue;
    const value = readOwnJsonProperty(data, key);
    if (value === undefined || value === null) continue;
    state.oobaData = applyOobaParam(state.oobaData, key, value);
  }
}

function applyParametersFile(
  state: PromptConversionState,
  data: JsonObject,
): void {
  state.samplers = readStringArrayProperty(data, "samplers");
  applyParamUpdate({
    state,
    data,
    setname: "temperature",
    getname: "temp",
    multiplier: 100,
  });
  applyParamUpdate({ state, data, setname: "top_p" });
  applyParamUpdate({ state, data, setname: "top_k" });
  applyParamUpdate({ state, data, setname: "top_a" });
  applyParamUpdate({ state, data, setname: "min_p" });
  applyParamUpdate({
    state,
    data,
    setname: "repetition_penalty",
    getname: "rep_pen",
  });
  applyParamUpdate({
    state,
    data,
    setname: "frequencyPenalty",
    getname: "freq_pen",
    multiplier: 100,
  });
  applyParamUpdate({
    state,
    data,
    setname: "PresensePenalty",
    getname: "presence_penalty",
    multiplier: 100,
  });
  applySamplerParams(state, data);
}

function applyStChatParameters(
  state: PromptConversionState,
  data: JsonObject,
): void {
  state.samplers = [];
  applyParamUpdate({
    state,
    data,
    setname: "temperature",
    getname: "temperature",
    multiplier: 100,
  });
  applyParamUpdate({ state, data, setname: "top_p" });
  applyParamUpdate({ state, data, setname: "top_k" });
  applyParamUpdate({ state, data, setname: "top_a" });
  applyParamUpdate({ state, data, setname: "min_p" });
  applyParamUpdate({
    state,
    data,
    setname: "repetition_penalty",
    getname: "repetition_penalty",
  });
  applyParamUpdate({
    state,
    data,
    setname: "frequencyPenalty",
    getname: "frequency_penalty",
    multiplier: 100,
  });
  applyParamUpdate({
    state,
    data,
    setname: "PresensePenalty",
    getname: "presence_penalty",
    multiplier: 100,
  });
  state.preset.promptTemplate = stChatConvert(data);
}

function applyInstFile(
  state: PromptConversionState,
  data: JsonObject,
): void {
  const instData = parseInstData(data);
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
  data: JsonObject,
): void {
  switch (fileType) {
    case "STINST":
      applyInstFile(state, data);
      break;
    case "PARAMETERS":
      applyParametersFile(state, data);
      break;
    case "STCONTEXT":
      state.storyString = readString(data, "story_string") ?? "";
      state.chatStart = readString(data, "chat_start") ?? "";
      break;
    case "STCHAT":
      applyStChatParameters(state, data);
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
    instData: createEmptyInstData(),
    samplers: [],
    oobaData: { mode: "instruct" },
    storyString: "",
    chatStart: "",
  };

  for (const file of sortedFiles) {
    const parsedValue: unknown = JSON.parse(file.content);
    const data = parseJsonObject(parsedValue) ?? {};
    state.preset.name ||= state.instData.name;
    applyConversionFile(state, file.type, data);
  }

  if (type === "STCHAT") {
    await saveStChatPreset(state);
    return;
  }
  await saveLegacyPreset(state);
}
