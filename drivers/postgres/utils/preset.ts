import { createHash } from "node:crypto";
import { sql, type Kysely, type Transaction } from "kysely";
import type {
  PresetFields,
  PresetUpdate,
} from "../../../shared/protocol/domain/preset.ts";
import type { PresetSettings } from "../../../shared/protocol/domain/presetSchema.ts";
import type { JsonObject } from "../../../shared/protocol/json.ts";
import { projectFields, withProperty } from "../../common/fieldProjection.ts";
import { presetFieldsBase } from "../../common/projectionBases.ts";
import {
  defaultAutoSuggestPrompt,
  defaultJailbreak,
  defaultMainPrompt,
} from "../../../shared/protocol/domain/defaultPrompts.ts";
import {
  defaultAIN,
  defaultNAI,
  defaultOoba,
} from "../../../shared/protocol/domain/providerDefaults.ts";
import { LLM_FORMATS } from "../../../shared/protocol/modelFormat.ts";
import { parseJsonObject, parseJsonValue } from "../../../shared/protocol/jsonValue.ts";
import { PostgresPayloadError } from "../../common/storageErrors.ts";
import {
  canUseText,
  decodeJsonValue,
  encodeJsonValue,
} from "../jsonCodec.ts";
import { splitSetting } from "../settingsCodec.ts";
import type { PostgresDatabase } from "../type.ts";
import { typedKeys } from "./keys.ts";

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

const PRESET_SETTING_KEY_LIST = typedKeys(PRESET_SETTING_DEFAULTS);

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
  setEntries: Array<[string, unknown]>;
  clearedKeys: string[];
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
// export function validateReadKeys<K extends keyof PresetFields>(
//   keys: readonly K[],
// ): K[] {
//   if (keys.length === 0) {
//     throw new PostgresPayloadError("At least one preset field is required");
//   }
//   for (const key of keys) {
//     if (!PRESET_FIELD_KEY_SET.has(String(key))) {
//       throw new PostgresPayloadError(`Unknown preset field: ${String(key)}`);
//     }
//   }
//   return [...new Set(keys)];
// }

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
/** Pushes one defined patch entry, validating dedicated string columns. */
function pushSetEntry(
  setEntries: Array<[string, unknown]>,
  key: string,
  value: unknown,
): void {
  if (DEDICATED_STRING_COLUMN_KEYS.has(key) && typeof value !== "string") {
    throw new PostgresPayloadError(`${key} must be a string`);
  }
  setEntries.push([key, value]);
}

export function parseUpdatePatch(patch: PresetUpdate): ParsedPresetPatch {
  if (typeof patch !== "object" || Array.isArray(patch)) {
    throw new PostgresPayloadError("patch must be an object");
  }

  const setEntries: Array<[string, unknown]> = [];
  const clearedKeys: string[] = [];

  const entries: Array<[string, unknown]> = Object.entries(patch);
  for (const [key, value] of entries) {
    if (!PRESET_UPDATE_KEY_SET.has(key)) {
      throw new PostgresPayloadError(`Unknown preset field: ${key}`);
    }
    if (value === undefined) {
      if (OPTIONAL_PRESET_KEY_SET.has(key)) {
        clearedKeys.push(key);
      }
      continue;
    }
    pushSetEntry(setEntries, key, value);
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
  const data: JsonObject = { name };
  for (const key of PRESET_SETTING_KEY_LIST) {
    const value = PRESET_SETTING_DEFAULTS[key]();
    if (value !== undefined) {
      data[key] = parseJsonValue(value) ?? null;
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

/** Dedicated string column updates of one preset patch. */
type PresetColumnUpdates = Partial<{
  name: string;
  image: string;
  api_type: string;
  ai_model: string;
}>;

/** Applies one string patch entry onto the dedicated columns. */
function applyPresetColumnUpdate(
  columnUpdates: PresetColumnUpdates,
  key: string,
  value: unknown,
): void {
  if (typeof value !== "string") return;
  const text = canUseText(value) ? value : "";
  switch (key) {
    case "name":
      columnUpdates.name = text;
      break;
    case "image":
      columnUpdates.image = text;
      break;
    case "apiType":
      columnUpdates.api_type = text;
      break;
    case "aiModel":
      columnUpdates.ai_model = text;
      break;
    default:
      break;
  }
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
  columnUpdates: PresetColumnUpdates;
  serializedData: string;
  contentHash: string;
} {
  const base = parseStoredObject(existingData);
  const nextData: JsonObject = { ...base };
  delete nextData.id;

  const columnUpdates: PresetColumnUpdates = {};

  for (const key of patch.clearedKeys) {
    delete nextData[key];
    if (key === "image") {
      columnUpdates.image = "";
    }
  }

  for (const [key, value] of patch.setEntries) {
    nextData[key] = parseJsonValue(encodeJsonValue(value)) ?? null;
    applyPresetColumnUpdate(columnUpdates, key, value);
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
  let result = presetFieldsBase();
  for (const key of keys) {
    const value = decodePresetField(row, projectedData, key);
    if (value !== undefined) {
      result = withProperty(result, String(key), value);
    }
  }
  return projectFields(result, keys);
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
  let result = withProperty(presetFieldsBase(), "id", row.preset_id);
  result = withProperty(result, "position", Number(row.position));

  for (const key of keys) {
    if (key === "id" || key === "position") continue;
    const value = decodePresetField(row, projectedData, key);
    if (value !== undefined) {
      result = withProperty(result, String(key), value);
    }
  }

  const projectKeys: Array<keyof PresetFields> = [
    ...keys,
    "id",
    "position",
  ];
  return projectFields(result, projectKeys);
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

function parseStoredObject(value: unknown): JsonObject {
  if (typeof value === "string") {
    const parsed: unknown = JSON.parse(value);
    return parseJsonObject(parsed) ?? {};
  }
  return parseJsonObject(value) ?? {};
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

/** Value of one dedicated string field, with a default fallback. */
function dedicatedValue(
  row: PresetQueryRow,
  column: "api_type" | "ai_model",
  data: "__api_type_data" | "__ai_model_data",
  fallback: string,
): string {
  return decodeDedicatedString(row[column], row[data]).value ?? fallback;
}

function decodePresetField(
  row: PresetQueryRow,
  projectedData: JsonObject,
  key: keyof PresetFields,
): unknown {
  switch (key) {
    case "id":
      return row.preset_id;
    case "position":
      return Number(row.position);
    case "name":
      return decodeDedicatedString(row.name, row.__name_data).value ?? "";
    case "image":
      return decodeDedicatedString(row.image, row.__image_data).value;
    case "apiType":
      return dedicatedValue(
        row,
        "api_type",
        "__api_type_data",
        PRESET_SETTING_DEFAULTS.apiType(),
      );
    case "aiModel":
      return dedicatedValue(
        row,
        "ai_model",
        "__ai_model_data",
        PRESET_SETTING_DEFAULTS.aiModel(),
      );
    default: {
      if (Object.hasOwn(projectedData, key)) {
        return cloneIfObject(decodeJsonValue(projectedData[key]));
      }
      return PRESET_SETTING_DEFAULTS[key]();
    }
  }
}

function cloneIfObject<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    return structuredClone(value);
  }
  return value;
}
