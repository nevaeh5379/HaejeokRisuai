import { createHash } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import type {
  PresetFields,
  PresetUpdate,
} from "../../../../../packages/protocol/domain/preset.ts";
import type { PresetSettings } from "../../../../../packages/protocol/domain/presetSchema.ts";
import {
  defaultAutoSuggestPrompt,
  defaultJailbreak,
  defaultMainPrompt,
} from "../../../../../packages/protocol/domain/defaultPrompts.ts";
import {
  defaultAIN,
  defaultNAI,
  defaultOoba,
} from "../../../../../packages/protocol/domain/providerDefaults.ts";
import { LLM_FORMATS } from "../../../../../packages/protocol/modelFormat.ts";
import { PostgresPayloadError } from "../../storageErrors.ts";
import {
  canUseText,
  decodeJsonValue,
  encodeJsonValue,
} from "../jsonCodec.ts";
import { splitSetting } from "../settingsCodec.ts";
import type { PostgresDatabase } from "../type.ts";

export const ACTIVE_BOT_PRESET_SETTING_KEY = "activeBotPresetId";

const PRESET_SETTING_DEFAULTS: {
  [K in keyof PresetSettings]-?: () => PresetSettings[K];
} = {
  apiType: () => "gemini-3-flash-preview",
  localNetworkMode: () => false,
  localNetworkTimeoutSec: () => 600,
  mainPrompt: () => defaultMainPrompt,
  jailbreak: () => defaultJailbreak,
  globalNote: () => "",
  temperature: () => 80,
  maxContext: () => 4000,
  maxResponse: () => 300,
  frequencyPenalty: () => 70,
  PresensePenalty: () => 70,
  formatingOrder: () => [
    "main",
    "description",
    "personaPrompt",
    "chats",
    "lastChat",
    "jailbreak",
    "lorebook",
    "globalNote",
    "authorNote",
  ],
  aiModel: () => "gemini-3-flash-preview",
  subModel: () => "gemini-3-flash-preview",
  googleSafetySettings: () => ({}),
  currentPluginProvider: () => "",
  textgenWebUIStreamURL: () => "",
  textgenWebUIBlockingURL: () => "",
  forceReplaceUrl: () => "",
  promptPreprocess: () => false,
  bias: () => [],
  koboldURL: () => "",
  proxyKey: () => "",
  ooba: () => ({
    ...defaultOoba,
    formating: { ...defaultOoba.formating },
  }),
  ainconfig: () => ({ ...defaultAIN }),
  openrouterRequestModel: () => "openai/gpt-3.5-turbo",
  openrouterSubRequestModel: () => "openai/gpt-3.5-turbo",
  proxyRequestModel: () => "",
  NAISettings: () => ({
    ...structuredClone(defaultNAI),
    cfg_scale: 1,
    mirostat_tau: 0,
    mirostat_lr: 1,
  }),
  autoSuggestPrompt: () => defaultAutoSuggestPrompt,
  autoSuggestPrefix: () => "",
  autoSuggestClean: () => true,
  promptTemplate: () => null,
  NAIadventure: () => false,
  NAIappendName: () => false,
  localStopStrings: () => undefined,
  customProxyRequestModel: () => "",
  customProxySubRequestModel: () => "",
  reverseProxyOobaArgs: () => ({ mode: "instruct" }),
  top_p: () => 1,
  promptSettings: () => ({
    assistantPrefill: "",
    postEndInnerFormat: "",
    sendChatAsSystem: false,
    sendName: false,
    utilOverride: false,
    customChainOfThought: false,
    maxThoughtTagDepth: -1,
    trimStartNewChat: undefined,
  }),
  repetition_penalty: () => undefined,
  min_p: () => undefined,
  top_a: () => undefined,
  openrouterProvider: () => undefined,
  useInstructPrompt: () => false,
  customPromptTemplateToggle: () => "",
  templateDefaultVariables: () => "",
  moduleIntergration: () => "",
  top_k: () => 0,
  instructChatTemplate: () => "chatml",
  JinjaTemplate: () => "",
  jsonSchemaEnabled: () => false,
  jsonSchema: () => "",
  strictJsonSchema: () => true,
  extractJson: () => "",
  groupOtherBotRole: () => "user",
  groupTemplate: () => "",
  seperateParametersEnabled: () => false,
  customAPIFormat: () => LLM_FORMATS.OpenAICompatible,
  systemContentReplacement: () => "",
  systemRoleReplacement: () => "user",
  customFlags: () => [],
  enableCustomFlags: () => false,
  regex: () => [],
  reasonEffort: () => 0,
  thinkingTokens: () => null,
  thinkingType: () => "budget",
  deepseekThinkingType: () => "off",
  adaptiveThinkingEffort: () => "high",
  deepseekReasoningEffort: () => "high",
  outputImageModal: () => false,
  seperateModelsForAxModels: () => false,
  seperateModels: () => ({
    memory: "",
    emotion: "",
    translate: "",
    otherAx: "",
  }),
  providerModelOverrides: () => ({
    memory: {},
    emotion: {},
    translate: {},
    otherAx: {},
  }),
  fallbackModels: () => ({
    memory: [],
    emotion: [],
    translate: [],
    otherAx: [],
    model: [],
  }),
  fallbackWhenBlankResponse: () => false,
  seperateParameters: () => ({
    memory: {},
    emotion: {},
    translate: {},
    otherAx: {},
    overrides: {},
  }),
  modelTools: () => [],
  verbosity: () => 1,
  dynamicOutput: () => undefined,
};

const PRESET_SETTING_KEY_LIST = Object.keys(
  PRESET_SETTING_DEFAULTS,
) as (keyof PresetSettings)[];

const PRESET_FIELD_KEY_SET = new Set<string>([
  "id",
  "position",
  "name",
  "image",
  ...PRESET_SETTING_KEY_LIST,
]);

const PRESET_UPDATE_KEY_SET = new Set<string>([
  "name",
  "image",
  ...PRESET_SETTING_KEY_LIST,
]);

const OPTIONAL_PRESET_KEY_SET = new Set<string>([
  "image",
  "localStopStrings",
  "repetition_penalty",
  "min_p",
  "top_a",
  "openrouterProvider",
  "dynamicOutput",
]);

const DEDICATED_STRING_COLUMN_KEYS = new Set<string>([
  "name",
  "image",
  "apiType",
  "aiModel",
]);

export interface PresetReadPlan {
  includePosition: boolean;
  includeName: boolean;
  includeImage: boolean;
  includeApiType: boolean;
  includeAiModel: boolean;
  jsonKeys: string[];
}

export interface PresetQueryRow {
  preset_id: string;
  position?: number;
  name?: string;
  image?: string;
  api_type?: string;
  ai_model?: string;
  __name_data?: unknown;
  __image_data?: unknown;
  __api_type_data?: unknown;
  __ai_model_data?: unknown;
  __data?: unknown;
}

export interface ParsedPresetPatch {
  setEntries: Array<[keyof PresetUpdate, unknown]>;
  clearedKeys: Array<keyof PresetUpdate>;
}

/**
 * Computes the SHA-256 hex digest stored in system.bot_presets.content_hash.
 * Example usage:
 * const hash = computePresetHash(serializedJson);
 */
export function computePresetHash(serialized: string): string {
  return createHash("sha256").update(serialized).digest("hex");
}

/**
 * Validates the preset name passed to preset.create.
 * Example usage:
 * validateCreateName(name);
 */
export function validateCreateName(name: string): void {
  if (typeof name !== "string") {
    throw new PostgresPayloadError("name must be a string");
  }
}

/**
 * Validates a preset identifier string.
 * Example usage:
 * validatePresetId(id);
 */
export function validatePresetId(id: string): void {
  if (typeof id !== "string") {
    throw new PostgresPayloadError("id must be a string");
  }
}

/**
 * Validates non-negative integer pagination bounds for preset list queries.
 * Example usage:
 * const { offset, limit } = validateListPagination(options);
 */
export function validateListPagination(options: {
  offset: number;
  limit: number;
}): { offset: number; limit: number } {
  if (!Number.isSafeInteger(options.offset) || options.offset < 0) {
    throw new PostgresPayloadError("offset must be a non-negative integer");
  }
  if (!Number.isSafeInteger(options.limit) || options.limit < 0) {
    throw new PostgresPayloadError("limit must be a non-negative integer");
  }
  return { offset: options.offset, limit: options.limit };
}

/**
 * Validates the target position for preset.move.
 * Example usage:
 * validateMovePosition(position);
 */
export function validateMovePosition(position: number): void {
  if (!Number.isSafeInteger(position) || position < 0) {
    throw new PostgresPayloadError(
      "Invalid position: must be a non-negative integer",
    );
  }
}

/**
 * Validates and deduplicates requested keys for preset.read.
 * Example usage:
 * const unique = validateReadKeys(keys);
 */
export function validateReadKeys<K extends keyof PresetFields>(
  keys: readonly K[],
): K[] {
  if (keys.length === 0) {
    throw new PostgresPayloadError("At least one preset field is required");
  }
  for (const key of keys) {
    if (!PRESET_FIELD_KEY_SET.has(String(key))) {
      throw new PostgresPayloadError(`Unknown preset field: ${String(key)}`);
    }
  }
  return [...new Set(keys)];
}

/**
 * Validates and deduplicates requested keys for preset.list.
 * Example usage:
 * const unique = validateListKeys(keys);
 */
export function validateListKeys<K extends keyof PresetFields>(
  keys: readonly K[],
): K[] {
  for (const key of keys) {
    if (!PRESET_FIELD_KEY_SET.has(String(key))) {
      throw new PostgresPayloadError(`Unknown preset field: ${String(key)}`);
    }
  }
  return [...new Set(keys)];
}

/**
 * Validates a PresetUpdate patch and separates set fields from cleared optional fields.
 * Example usage:
 * const parsed = parseUpdatePatch(patch);
 */
export function parseUpdatePatch(patch: PresetUpdate): ParsedPresetPatch {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    throw new PostgresPayloadError("patch must be an object");
  }

  const setEntries: Array<[keyof PresetUpdate, unknown]> = [];
  const clearedKeys: Array<keyof PresetUpdate> = [];

  for (const key of Object.keys(patch)) {
    if (!PRESET_UPDATE_KEY_SET.has(key)) {
      throw new PostgresPayloadError(`Unknown preset field: ${key}`);
    }
    const typedKey = key as keyof PresetUpdate;
    const value = patch[typedKey];
    if (value === undefined) {
      if (OPTIONAL_PRESET_KEY_SET.has(key)) {
        clearedKeys.push(typedKey);
      }
      continue;
    }
    if (DEDICATED_STRING_COLUMN_KEYS.has(key) && typeof value !== "string") {
      throw new PostgresPayloadError(`${key} must be a string`);
    }
    setEntries.push([typedKey, value]);
  }

  return { setEntries, clearedKeys };
}

/**
 * Plans the minimal SQL column and JSONB key projections for a preset query.
 * Example usage:
 * const plan = planPresetRead(keys, false);
 */
export function planPresetRead(
  keys: readonly (keyof PresetFields)[],
  alwaysIncludePosition: boolean,
): PresetReadPlan {
  let includePosition = alwaysIncludePosition;
  let includeName = false;
  let includeImage = false;
  let includeApiType = false;
  let includeAiModel = false;
  const jsonKeys: string[] = [];

  for (const key of keys) {
    switch (key) {
      case "id":
        break;
      case "position":
        includePosition = true;
        break;
      case "name":
        includeName = true;
        break;
      case "image":
        includeImage = true;
        break;
      case "apiType":
        includeApiType = true;
        break;
      case "aiModel":
        includeAiModel = true;
        break;
      default:
        jsonKeys.push(key);
        break;
    }
  }

  return {
    includePosition,
    includeName,
    includeImage,
    includeApiType,
    includeAiModel,
    jsonKeys,
  };
}

/**
 * Builds the default column and serialized JSONB values for a new preset row.
 * Example usage:
 * const record = buildInitialPresetRecord("My Preset");
 */
export function buildInitialPresetRecord(name: string): {
  nameColumn: string;
  imageColumn: string;
  apiTypeColumn: string;
  aiModelColumn: string;
  serializedData: string;
  contentHash: string;
} {
  const data: Record<string, unknown> = { name };
  for (const key of PRESET_SETTING_KEY_LIST) {
    const value = PRESET_SETTING_DEFAULTS[key]();
    if (value !== undefined) {
      data[key] = value;
    }
  }

  const encoded = encodeJsonValue(data);
  const serializedData = JSON.stringify(encoded);
  const apiType = String(data.apiType ?? "");
  const aiModel = String(data.aiModel ?? "");

  return {
    nameColumn: canUseText(name) ? name : "",
    imageColumn: "",
    apiTypeColumn: canUseText(apiType) ? apiType : "",
    aiModelColumn: canUseText(aiModel) ? aiModel : "",
    serializedData,
    contentHash: computePresetHash(serializedData),
  };
}

/**
 * Applies a validated preset patch onto an existing stored JSONB document.
 * Example usage:
 * const next = applyPresetPatch(existing.data, parsed);
 */
export function applyPresetPatch(
  existingData: unknown,
  patch: ParsedPresetPatch,
): {
  columnUpdates: Partial<{
    name: string;
    image: string;
    api_type: string;
    ai_model: string;
  }>;
  serializedData: string;
  contentHash: string;
} {
  const base = parseStoredObject(existingData);
  const nextData: Record<string, unknown> = { ...base };
  delete nextData.id;

  const columnUpdates: Partial<{
    name: string;
    image: string;
    api_type: string;
    ai_model: string;
  }> = {};

  for (const key of patch.clearedKeys) {
    delete nextData[key];
    if (key === "image") {
      columnUpdates.image = "";
    }
  }

  for (const [key, value] of patch.setEntries) {
    nextData[key] = encodeJsonValue(value);
    if (key === "name" && typeof value === "string") {
      columnUpdates.name = canUseText(value) ? value : "";
    } else if (key === "image" && typeof value === "string") {
      columnUpdates.image = canUseText(value) ? value : "";
    } else if (key === "apiType" && typeof value === "string") {
      columnUpdates.api_type = canUseText(value) ? value : "";
    } else if (key === "aiModel" && typeof value === "string") {
      columnUpdates.ai_model = canUseText(value) ? value : "";
    }
  }

  const serializedData = JSON.stringify(nextData);
  return {
    columnUpdates,
    serializedData,
    contentHash: computePresetHash(serializedData),
  };
}

/**
 * Decodes a projected preset row into the requested subset of PresetFields.
 * Example usage:
 * const fields = decodePresetRow(row, keys);
 */
export function decodePresetRow<K extends keyof PresetFields>(
  row: PresetQueryRow,
  keys: readonly K[],
): Pick<PresetFields, K> {
  const projectedData = parseStoredObject(row.__data);
  const result: Record<string, unknown> = {};

  for (const key of keys) {
    result[key] = decodePresetField(row, projectedData, key);
  }

  return result as Pick<PresetFields, K>;
}

/**
 * Decodes a projected preset row into a preset list item with id and position.
 * Example usage:
 * const item = decodePresetListRow(row, keys);
 */
export function decodePresetListRow<K extends keyof PresetFields>(
  row: PresetQueryRow,
  keys: readonly K[],
): Pick<PresetFields, K> & { id: string; position: number } {
  const projectedData = parseStoredObject(row.__data);
  const result: Record<string, unknown> = {
    id: row.preset_id,
    position: Number(row.position),
  };

  for (const key of keys) {
    if (key === "id" || key === "position") continue;
    result[key] = decodePresetField(row, projectedData, key);
  }

  return result as Pick<PresetFields, K> & { id: string; position: number };
}

/**
 * Reads the persisted active bot preset ID from system.settings / system.setting_values.
 * Example usage:
 * const activeId = await readActivePresetId(db);
 */
export async function readActivePresetId(
  executor: Kysely<PostgresDatabase> | Transaction<PostgresDatabase>,
): Promise<string | null> {
  const row = await executor
    .selectFrom("system.settings as s")
    .leftJoin("system.setting_values as sv", (join) =>
      join.onRef("sv.setting_key", "=", "s.key").on("sv.node_id", "=", 0),
    )
    .select([
      "s.text_val",
      "sv.value_type",
      "sv.text_value",
      "sv.encoded_text_value",
    ])
    .where("s.key", "=", ACTIVE_BOT_PRESET_SETTING_KEY)
    .executeTakeFirst();

  if (!row) return null;
  if (row.value_type === "text" && typeof row.text_value === "string") {
    return row.text_value;
  }
  if (
    row.value_type === "encoded-text" &&
    typeof row.encoded_text_value === "string"
  ) {
    return Buffer.from(row.encoded_text_value, "base64").toString("utf16le");
  }
  if (row.value_type === null && typeof row.text_val === "string") {
    return row.text_val;
  }
  return null;
}

/**
 * Persists the active bot preset ID into system.settings and system.setting_values.
 * Example usage:
 * await writeActivePresetId(trx, presetId);
 */
export async function writeActivePresetId(
  trx: Transaction<PostgresDatabase>,
  id: string,
): Promise<void> {
  const textVal = canUseText(id) ? id : null;
  await trx
    .insertInto("system.settings")
    .values({
      key: ACTIVE_BOT_PRESET_SETTING_KEY,
      text_val: textVal,
      num_val: null,
      bool_val: null,
      updated_at: sql`now()`,
    })
    .onConflict((oc) =>
      oc.column("key").doUpdateSet({
        text_val: textVal,
        num_val: null,
        bool_val: null,
        updated_at: sql`now()`,
      }),
    )
    .execute();

  await trx
    .deleteFrom("system.setting_values")
    .where("setting_key", "=", ACTIVE_BOT_PRESET_SETTING_KEY)
    .execute();

  const values = splitSetting(ACTIVE_BOT_PRESET_SETTING_KEY, id).values;
  await trx.insertInto("system.setting_values").values(values).execute();
}

/**
 * Removes the persisted active bot preset ID from system.settings.
 * Example usage:
 * await clearActivePresetId(trx);
 */
export async function clearActivePresetId(
  trx: Transaction<PostgresDatabase>,
): Promise<void> {
  await trx
    .deleteFrom("system.settings")
    .where("key", "=", ACTIVE_BOT_PRESET_SETTING_KEY)
    .execute();
}

function parseStoredObject(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    const parsed: unknown = JSON.parse(value);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function decodeDedicatedString(
  columnValue: string | undefined,
  fallbackJson: unknown,
): { present: boolean; value: string | undefined } {
  if (typeof columnValue === "string" && columnValue !== "") {
    return { present: true, value: columnValue };
  }
  if (fallbackJson !== null && fallbackJson !== undefined) {
    const decoded = decodeJsonValue(fallbackJson);
    if (typeof decoded === "string") {
      return { present: true, value: decoded };
    }
  }
  return { present: false, value: undefined };
}

function decodePresetField(
  row: PresetQueryRow,
  projectedData: Record<string, unknown>,
  key: keyof PresetFields,
): unknown {
  if (key === "id") return row.preset_id;
  if (key === "position") return Number(row.position);

  if (key === "name") {
    const resolved = decodeDedicatedString(row.name, row.__name_data);
    return resolved.present ? (resolved.value ?? "") : "";
  }

  if (key === "image") {
    const resolved = decodeDedicatedString(row.image, row.__image_data);
    return resolved.present ? resolved.value : undefined;
  }

  if (key === "apiType") {
    const resolved = decodeDedicatedString(row.api_type, row.__api_type_data);
    return resolved.present
      ? resolved.value
      : PRESET_SETTING_DEFAULTS.apiType();
  }

  if (key === "aiModel") {
    const resolved = decodeDedicatedString(row.ai_model, row.__ai_model_data);
    return resolved.present
      ? resolved.value
      : PRESET_SETTING_DEFAULTS.aiModel();
  }

  if (Object.hasOwn(projectedData, key)) {
    const decoded = decodeJsonValue(projectedData[key]);
    return cloneIfObject(decoded);
  }

  return PRESET_SETTING_DEFAULTS[key]();
}

function cloneIfObject<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    return structuredClone(value);
  }
  return value;
}
