import { type Kysely, type Transaction } from "kysely";
import { decodeUtf16LeBase64, sha256Hex } from "../kysely/binaryEncoding.ts";
import { safeInsertBatchRows } from "../kysely/schemaMetadata.ts";
import { sqliteNow } from "../kysely/sqlHelpers.ts";
import type {
  PresetFields,
  PresetUpdate,
} from "../../../shared/protocol/domain/preset.ts";
import type { PresetSettings } from "../../../shared/protocol/domain/presetSchema.ts";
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
import {
  parseStoredBotPresetData,
  type BotPresetPayload,
  type StoredBotPresetData,
} from "../../common/domainSchemas.ts";
import { PostgresPayloadError } from "../../common/storageErrors.ts";
import {
  canUseText,
  decodeJsonValue,
  encodeJsonValue,
} from "../../postgres/jsonCodec.ts";
import { splitSetting } from "../codecs/settingsCodec.ts";
import type { PostgresDatabase } from "../kysely/type.ts";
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
  __name_data?: string | null;
  __image_data?: string | null;
  __api_type_data?: string | null;
  __ai_model_data?: string | null;
  __data?: StoredBotPresetData | null;
}

export interface ParsedPresetPatch {
  setEntries: Array<[keyof PresetUpdate, PresetUpdate[keyof PresetUpdate]]>;
  clearedKeys: string[];
}

/**
 * Computes the SHA-256 hex digest stored in `system.bot_presets.content_hash`.
 * `system.bot_presets.content_hash`에 저장할 SHA-256 16진수 해시를 계산한다.
 */
export async function computePresetHash(serialized: string): Promise<string> {
  return sha256Hex(serialized);
}

/**
 * Validates the preset name passed to `preset.create`.
 * `preset.create`에 전달된 프리셋 이름을 검증한다.
 */
export function validateCreateName(name: string): void {
  if (typeof name !== "string") {
    throw new PostgresPayloadError("name must be a string");
  }
}

/**
 * Validates non-negative integer pagination bounds for preset list queries.
 * 프리셋 목록 조회의 음이 아닌 정수 페이지네이션 범위를 검증한다.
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
 * Validates the target position for `preset.move`.
 * `preset.move`의 대상 위치를 검증한다.
 */
export function validateMovePosition(position: number): void {
  if (!Number.isSafeInteger(position) || position < 0) {
    throw new PostgresPayloadError(
      "Invalid position: must be a non-negative integer",
    );
  }
}

/**
 * Validates and deduplicates requested keys for `preset.read`.
 * `preset.read`에서 요청한 키를 검증하고 중복을 제거한다.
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
 * Validates and deduplicates requested keys for `preset.list`.
 * `preset.list`에서 요청한 키를 검증하고 중복을 제거한다.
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

/** Pushes a defined patch entry, validating dedicated string columns. 정의된 패치 항목을 추가하고 전용 문자열 컬럼을 검증한다. */
function pushSetEntry(
  setEntries: Array<[keyof PresetUpdate, PresetUpdate[keyof PresetUpdate]]>,
  key: keyof PresetUpdate,
  value: PresetUpdate[keyof PresetUpdate],
): void {
  if (DEDICATED_STRING_COLUMN_KEYS.has(key) && typeof value !== "string") {
    throw new PostgresPayloadError(`${key} must be a string`);
  }
  setEntries.push([key, value]);
}

/**
 * Validates and splits a preset update patch into set entries and cleared optional keys.
 * 프리셋 갱신 패치를 검증하여 설정 항목과 제거할 선택 키 목록으로 나눈다.
 */
export function parseUpdatePatch(patch: PresetUpdate): ParsedPresetPatch {
  if (typeof patch !== "object" || Array.isArray(patch)) {
    throw new PostgresPayloadError("patch must be an object");
  }

  const setEntries: Array<[keyof PresetUpdate, PresetUpdate[keyof PresetUpdate]]> =
    [];
  const clearedKeys: string[] = [];

  for (const key of typedKeys(patch)) {
    if (!PRESET_UPDATE_KEY_SET.has(key)) {
      throw new PostgresPayloadError(`Unknown preset field: ${key}`);
    }
    const value = patch[key];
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
 * Plans minimal SQL column and JSONB key projections for a preset query.
 * 프리셋 쿼리에 필요한 최소 SQL 컬럼과 JSONB 키 투영을 계획한다.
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
 * Builds default column and serialized JSONB values for a new preset row.
 * 새 프리셋 행의 기본 컬럼과 직렬화된 JSONB 값을 생성한다.
 */
export async function buildInitialPresetRecord(fields: PresetUpdate & { name: string }): Promise<{
  nameColumn: string;
  imageColumn: string;
  apiTypeColumn: string;
  aiModelColumn: string;
  serializedData: string;
  contentHash: string;
}> {
  const { name } = fields;
  let data: object = { name };
  for (const key of PRESET_SETTING_KEY_LIST) {
    const value = PRESET_SETTING_DEFAULTS[key]();
    if (value !== undefined) {
      data = withProperty(data, key, value);
    }
  }

  const encoded = encodeJsonValue({ ...data, ...fields });
  const serializedData = JSON.stringify(encoded);
  const apiType = fields.apiType ?? String(PRESET_SETTING_DEFAULTS.apiType());
  const aiModel = fields.aiModel ?? String(PRESET_SETTING_DEFAULTS.aiModel());

  return {
    nameColumn: canUseText(name) ? name : "",
    imageColumn: fields.image ?? "",
    apiTypeColumn: canUseText(apiType) ? apiType : "",
    aiModelColumn: canUseText(aiModel) ? aiModel : "",
    serializedData,
    contentHash: await computePresetHash(serializedData),
  };
}

/** Dedicated string column updates of a preset patch. 프리셋 패치의 전용 문자열 컬럼 갱신 값. */
type PresetColumnUpdates = Partial<{
  name: string;
  image: string;
  api_type: string;
  ai_model: string;
}>;

/** Applies a string patch entry onto dedicated columns. 문자열 패치 항목을 전용 컬럼에 적용한다. */
function applyPresetColumnUpdate(
  columnUpdates: PresetColumnUpdates,
  key: keyof PresetUpdate,
  value: PresetUpdate[keyof PresetUpdate],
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
 * Applies a validated preset patch onto an existing JSONB document.
 * 검증된 프리셋 패치를 기존 JSONB 문서에 적용한다.
 */
export async function applyPresetPatch(
  existingData: StoredBotPresetData | null | undefined,
  patch: ParsedPresetPatch,
): Promise<{
  columnUpdates: PresetColumnUpdates;
  serializedData: string;
  contentHash: string;
}> {
  const base = parseStoredBotPresetData(existingData);
  const excluded = new Set(["id", ...patch.clearedKeys]);
  let nextData: object = Object.fromEntries(
    Object.entries(base).filter(([key]) => !excluded.has(key)),
  );

  const columnUpdates: PresetColumnUpdates = {};
  if (patch.clearedKeys.includes("image")) {
    columnUpdates.image = "";
  }

  for (const [key, value] of patch.setEntries) {
    nextData = {
      ...nextData,
      [key]: value === undefined ? null : value,
    };
    applyPresetColumnUpdate(columnUpdates, key, value);
  }

  const serializedData = JSON.stringify(encodeJsonValue(nextData));
  return {
    columnUpdates,
    serializedData,
    contentHash: await computePresetHash(serializedData),
  };
}

/**
 * Decodes a projected preset row into the requested subset of `PresetFields`.
 * 투영된 프리셋 행을 요청된 `PresetFields` 부분집합으로 디코딩한다.
 */
export function decodePresetRow<K extends keyof PresetFields>(
  row: PresetQueryRow,
  keys: readonly K[],
): Pick<PresetFields, K> {
  const projectedData = parseStoredBotPresetData(row.__data);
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
 * Decodes a projected preset row into a preset list item with `id` and `position`.
 * 투영된 프리셋 행을 `id`와 `position`이 포함된 목록 항목으로 디코딩한다.
 */
export function decodePresetListRow<K extends keyof PresetFields>(
  row: PresetQueryRow,
  keys: readonly K[],
): Pick<PresetFields, K> & { id: string; position: number } {
  const projectedData = parseStoredBotPresetData(row.__data);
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
 * Reads the persisted active bot preset ID from `system.settings` / `system.setting_values`.
 * `system.settings` / `system.setting_values`에서 활성 봇 프리셋 ID를 읽는다.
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
    return decodeUtf16LeBase64(row.encoded_text_value);
  }
  if (row.value_type === null && typeof row.text_val === "string") {
    return row.text_val;
  }
  return null;
}

/**
 * Persists the active bot preset ID into `system.settings` and `system.setting_values`.
 * 활성 봇 프리셋 ID를 `system.settings`와 `system.setting_values`에 저장한다.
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
      updated_at: sqliteNow(),
    })
    .onConflict((oc) =>
      oc.column("key").doUpdateSet({
        text_val: textVal,
        num_val: null,
        bool_val: null,
        updated_at: sqliteNow(),
      }),
    )
    .execute();

  await trx
    .deleteFrom("system.setting_values")
    .where("setting_key", "=", ACTIVE_BOT_PRESET_SETTING_KEY)
    .execute();

  const values = splitSetting(ACTIVE_BOT_PRESET_SETTING_KEY, id).values;
  const batchSize = safeInsertBatchRows("sqlite", 11);
  for (let i = 0; i < values.length; i += batchSize) {
    await trx
      .insertInto("system.setting_values")
      .values(values.slice(i, i + batchSize))
      .execute();
  }
}

/**
 * Removes the persisted active bot preset ID from `system.settings`.
 * `system.settings`에서 활성 봇 프리셋 ID를 제거한다.
 */
export async function clearActivePresetId(
  trx: Transaction<PostgresDatabase>,
): Promise<void> {
  await trx
    .deleteFrom("system.settings")
    .where("key", "=", ACTIVE_BOT_PRESET_SETTING_KEY)
    .execute();
}

function decodeDedicatedString(
  columnValue: string | undefined,
  fallbackJson: string | null | undefined,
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

/** Value of a dedicated string field with a default fallback. 기본 폴백을 포함한 전용 문자열 필드 값. */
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
  projectedData: BotPresetPayload,
  key: keyof PresetFields,
): PresetFields[keyof PresetFields] {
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
      const stored = projectedData[key];
      if (stored !== undefined) {
        return cloneIfObject(stored);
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
