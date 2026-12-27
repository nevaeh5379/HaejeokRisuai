import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import type { PluginStorageValue } from "@risuai/protocol/domain/pluginTypes.ts";
import {
  PERSONA_DATA_KEYS,
  type PersonaFields,
} from "@risuai/protocol/domain/persona.ts";
import { toLegacyPersona } from "../../legacyObjects";
import {
  allowedDbKeys,
  type PluginDatabaseFields,
} from "./databaseTypes";

export type PresetDatabaseKey =
  | "moduleIntergration"
  | "temperature"
  | "maxContext"
  | "maxResponse"
  | "frequencyPenalty"
  | "PresensePenalty"
  | "seperateModelsForAxModels"
  | "seperateModels";

export type SettingDatabaseKey =
  | "pluginV2"
  | "askRemoval"
  | "theme"
  | "textTheme"
  | "lineHeight"
  | "customCSS"
  | "guiHTML"
  | "colorSchemeName"
  | "characterOrder";

type SpecialDatabaseKey =
  | "personas"
  | "selectedPersona"
  | "pluginCustomStorage";

interface DatabaseKeyBuckets {
  presetKeys: PresetDatabaseKey[];
  settingKeys: SettingDatabaseKey[];
  includeEnabledModules: boolean;
  specialKeys: SpecialDatabaseKey[];
}

const COLLECTION_KEYS: ReadonlySet<string> = new Set([
  "characters",
  "modules",
  "plugins",
]);

/**
 * Parses a database key into a preset field key, or returns `null`.
 * 데이터베이스 키를 프리셋 필드 키로 파싱하거나, 없으면 `null`을 반환함.
 *
 * @param key - Database key to parse. 파싱할 데이터베이스 키.
 * @returns Preset field key, or `null`. 프리셋 필드 키이거나 `null`.
 */
export function parsePresetDatabaseKey(key: string): PresetDatabaseKey | null {
  switch (key) {
    case "moduleIntergration":
    case "temperature":
    case "maxContext":
    case "maxResponse":
    case "frequencyPenalty":
    case "PresensePenalty":
    case "seperateModelsForAxModels":
    case "seperateModels":
      return key;
    default:
      return null;
  }
}

/**
 * Parses a database key into a setting field key, or returns `null`.
 * 데이터베이스 키를 설정 필드 키로 파싱하거나, 없으면 `null`을 반환함.
 *
 * @param key - Database key to parse. 파싱할 데이터베이스 키.
 * @returns Setting field key, or `null`. 설정 필드 키이거나 `null`.
 */
export function parseSettingDatabaseKey(
  key: string,
): SettingDatabaseKey | null {
  switch (key) {
    case "pluginV2":
    case "askRemoval":
    case "theme":
    case "textTheme":
    case "lineHeight":
    case "customCSS":
    case "guiHTML":
    case "colorSchemeName":
    case "characterOrder":
      return key;
    default:
      return null;
  }
}

/**
 * Parses a database key into a non-preset, non-setting special key, or `null`.
 * 데이터베이스 키를 프리셋·설정이 아닌 특수 키로 파싱하거나, 없으면 `null`을 반환함.
 *
 * @param key - Database key to parse. 파싱할 데이터베이스 키.
 * @returns Special key, or `null`. 특수 키이거나 `null`.
 */
function parseSpecialDatabaseKey(key: string): SpecialDatabaseKey | null {
  switch (key) {
    case "personas":
    case "selectedPersona":
    case "pluginCustomStorage":
      return key;
    default:
      return null;
  }
}

/**
 * Returns the active preset id, falling back to the first stored preset id.
 * 활성 프리셋 ID를 반환하며, 없으면 첫 번째 저장 프리셋 ID를 반환함.
 *
 * @param storage - SQL storage instance. SQL 저장소 인스턴스.
 * @returns Target preset id, or null when no preset exists. 대상 프리셋 ID, 없으면 null.
 */
async function findActiveOrFirstPresetId(
  storage: ISqlStorage,
): Promise<string | null> {
  const active = await storage.preset.active.get();
  if (active) return active.id;
  const first = await storage.preset.list({ offset: 0, limit: 1 });
  return first.at(0)?.id ?? null;
}

/**
 * Loads every persona in position order with all legacy-visible fields.
 * 위치 순으로 모든 페르소나를 레거시에 노출되는 모든 필드와 함께 불러옴.
 *
 * @param storage - SQL storage instance. SQL 저장소 인스턴스.
 * @returns All persona records. 전체 페르소나 레코드.
 */
async function listPersonaSnapshots(
  storage: ISqlStorage,
): Promise<PersonaFields[]> {
  const count = await storage.persona.count();
  if (count === 0) return [];
  return await storage.persona.list(
    { offset: 0, limit: count },
    ...PERSONA_DATA_KEYS,
  );
}

/**
 * Loads every plugin custom storage entry as a plain record.
 * 플러그인 사용자 정의 저장소의 모든 항목을 일반 레코드로 불러옴.
 *
 * @param storage - SQL storage instance to read from. 조회할 SQL 저장소 인스턴스.
 * @returns Record mapping stored keys to values. 저장된 키와 값을 매핑한 레코드.
 */
async function loadPluginCustomStorageMap(
  storage: ISqlStorage,
): Promise<Record<string, PluginStorageValue>> {
  const count = await storage.pluginCustomStorage.count();
  if (count === 0) return {};
  const keys = await storage.pluginCustomStorage.keys({
    offset: 0,
    limit: count,
  });
  const entries = await Promise.all(
    keys.map(async (key) => {
      const value = await storage.pluginCustomStorage.get(key);
      return [key, value] as const;
    }),
  );
  const result: Record<string, PluginStorageValue> = {};
  for (const [key, value] of entries) {
    result[key] = value;
  }
  return result;
}

/**
 * Copies one typed preset field from a read projection into the database slice.
 * 읽은 투영 객체에서 타입이 보존된 프리셋 필드 하나를 데이터베이스 조각에 복사함.
 *
 * @param target - Destination partial database fields. 대상 부분 데이터베이스 필드.
 * @param key - Preset database key to copy. 복사할 프리셋 데이터베이스 키.
 * @param fields - Source preset field projection. 원본 프리셋 필드 투영.
 */
function copyPresetDatabaseField(
  target: Partial<PluginDatabaseFields>,
  key: PresetDatabaseKey,
  fields: Partial<Pick<PresetFields, PresetDatabaseKey>>,
): void {
  switch (key) {
    case "moduleIntergration":
      target.moduleIntergration = fields.moduleIntergration;
      break;
    case "temperature":
      target.temperature = fields.temperature;
      break;
    case "maxContext":
      target.maxContext = fields.maxContext;
      break;
    case "maxResponse":
      target.maxResponse = fields.maxResponse;
      break;
    case "frequencyPenalty":
      target.frequencyPenalty = fields.frequencyPenalty;
      break;
    case "PresensePenalty":
      target.PresensePenalty = fields.PresensePenalty;
      break;
    case "seperateModelsForAxModels":
      target.seperateModelsForAxModels = fields.seperateModelsForAxModels;
      break;
    case "seperateModels":
      target.seperateModels = fields.seperateModels;
      break;
  }
}

/**
 * Loads multiple preset-backed plugin database keys in a single `preset.read` call.
 * 단일 `preset.read` 호출로 여러 프리셋 기반 플러그인 데이터베이스 키를 일괄 조회함.
 *
 * @param keys - Requested preset database keys. 요청된 프리셋 데이터베이스 키 목록.
 * @param storage - SQL storage instance. SQL 저장소 인스턴스.
 * @returns Partial plugin database fields for the requested preset keys. 요청된 프리셋 키의 부분 필드.
 */
async function readPresetDatabaseBatch(
  keys: readonly PresetDatabaseKey[],
  storage: ISqlStorage,
): Promise<Partial<PluginDatabaseFields>> {
  const firstKey = keys.at(0);
  if (!firstKey) return {};
  const targetId = await findActiveOrFirstPresetId(storage);
  if (!targetId) return {};
  const fields = await storage.preset.read(targetId, firstKey, ...keys.slice(1));
  const result: Partial<PluginDatabaseFields> = {};
  for (const key of keys) {
    copyPresetDatabaseField(result, key, fields);
  }
  return result;
}

/**
 * Copies one typed setting field from a `setting.getMany` response into the database slice.
 * `setting.getMany` 응답에서 타입이 보존된 설정 필드 하나를 데이터베이스 조각에 복사함.
 *
 * @param target - Destination partial database fields. 대상 부분 데이터베이스 필드.
 * @param key - Setting database key to copy. 복사할 설정 데이터베이스 키.
 * @param values - Source setting values map. 원본 설정 값 맵.
 */
function copySettingDatabaseField(
  target: Partial<PluginDatabaseFields>,
  key: SettingDatabaseKey,
  values: Partial<Pick<SettingFields, SettingDatabaseKey>>,
): void {
  switch (key) {
    case "pluginV2":
      target.pluginV2 = values.pluginV2;
      break;
    case "askRemoval":
      target.askRemoval = values.askRemoval;
      break;
    case "theme":
      target.theme = values.theme;
      break;
    case "textTheme":
      target.textTheme = values.textTheme;
      break;
    case "lineHeight":
      target.lineHeight = values.lineHeight;
      break;
    case "customCSS":
      target.customCSS = values.customCSS;
      break;
    case "guiHTML":
      target.guiHTML = values.guiHTML;
      break;
    case "colorSchemeName":
      target.colorSchemeName = values.colorSchemeName;
      break;
    case "characterOrder":
      target.characterOrder = values.characterOrder;
      break;
  }
}

/**
 * Loads multiple setting-backed plugin database keys in a single `setting.getMany` call.
 * 단일 `setting.getMany` 호출로 여러 설정 기반 플러그인 데이터베이스 키를 일괄 조회함.
 *
 * @param keys - Requested setting database keys. 요청된 설정 데이터베이스 키 목록.
 * @param includeEnabledModules - Whether `enabledModules` was requested. `enabledModules` 포함 여부.
 * @param storage - SQL storage instance. SQL 저장소 인스턴스.
 * @returns Partial plugin database fields for the requested settings. 요청된 설정의 부분 필드.
 */
async function readSettingDatabaseBatch(
  keys: readonly SettingDatabaseKey[],
  includeEnabledModules: boolean,
  storage: ISqlStorage,
): Promise<Partial<PluginDatabaseFields>> {
  const queryKeys: Array<SettingDatabaseKey | "enabledModules"> = [...keys];
  if (includeEnabledModules) queryKeys.push("enabledModules");
  if (queryKeys.length === 0) return {};
  const values = await storage.setting.getMany(queryKeys);
  const result: Partial<PluginDatabaseFields> = {};
  for (const key of keys) {
    copySettingDatabaseField(result, key, values);
  }
  if (includeEnabledModules) {
    result.enabledModules = values.enabledModules ?? [];
  }
  return result;
}

/**
 * Loads one special (persona or plugin custom storage) database entry.
 * 페르소나 또는 플러그인 사용자 정의 저장소 항목 하나를 조회함.
 *
 * @param key - Special database key to read. 조회할 특수 데이터베이스 키.
 * @param storage - SQL storage instance. SQL 저장소 인스턴스.
 * @returns Partial plugin database fields for the requested entry. 요청된 항목의 부분 필드.
 */
async function readSpecialDatabaseEntry(
  key: SpecialDatabaseKey,
  storage: ISqlStorage,
): Promise<Partial<PluginDatabaseFields>> {
  switch (key) {
    case "personas": {
      const personas = await listPersonaSnapshots(storage);
      return { personas: personas.map((persona) => toLegacyPersona(persona)) };
    }
    case "selectedPersona": {
      const active = await storage.persona.active.get();
      if (!active) return { selectedPersona: 0 };
      return { selectedPersona: (await active.get()).position };
    }
    case "pluginCustomStorage":
      return { pluginCustomStorage: await loadPluginCustomStorageMap(storage) };
  }
}

/**
 * Places one allowed database key into its corresponding fetch bucket.
 * 허용된 데이터베이스 키 하나를 해당하는 조회 버킷에 분류함.
 *
 * @param key - Allowed database key. 허용된 데이터베이스 키.
 * @param buckets - Mutable fetch buckets. 가변 조회 버킷.
 */
function addKeyToDatabaseBucket(
  key: string,
  buckets: DatabaseKeyBuckets,
): void {
  const presetKey = parsePresetDatabaseKey(key);
  if (presetKey) {
    buckets.presetKeys.push(presetKey);
    return;
  }
  const settingKey = parseSettingDatabaseKey(key);
  if (settingKey) {
    buckets.settingKeys.push(settingKey);
    return;
  }
  if (key === "enabledModules") {
    buckets.includeEnabledModules = true;
    return;
  }
  const specialKey = parseSpecialDatabaseKey(key);
  if (specialKey) buckets.specialKeys.push(specialKey);
}

/**
 * Groups requested non-collection plugin database keys by backing store.
 * 컬렉션이 아닌 요청된 플러그인 데이터베이스 키를 저장소별로 묶음.
 *
 * @param includeSet - Optional filter set of requested keys. 선택적 요청 키 필터 집합.
 * @returns Partitioned fetch buckets. 저장소별로 나뉜 조회 버킷.
 */
function groupDatabaseKeys(
  includeSet: ReadonlySet<string> | null,
): DatabaseKeyBuckets {
  const buckets: DatabaseKeyBuckets = {
    presetKeys: [],
    settingKeys: [],
    includeEnabledModules: false,
    specialKeys: [],
  };
  for (const key of allowedDbKeys) {
    if (COLLECTION_KEYS.has(key)) continue;
    if (includeSet && !includeSet.has(key)) continue;
    addKeyToDatabaseBucket(key, buckets);
  }
  return buckets;
}

/**
 * Reads all requested non-collection plugin database fields in parallel batches.
 * 컬렉션이 아닌 요청된 모든 플러그인 데이터베이스 필드를 병렬 배치로 조회함.
 *
 * @param storage - SQL storage instance. SQL 저장소 인스턴스.
 * @param includeSet - Optional key filter set. 선택적 키 필터 집합.
 * @returns Combined partial plugin database fields. 병합된 부분 플러그인 데이터베이스 필드.
 */
export async function loadBatchedPluginDatabaseFields(
  storage: ISqlStorage,
  includeSet: ReadonlySet<string> | null,
): Promise<Partial<PluginDatabaseFields>> {
  const buckets = groupDatabaseKeys(includeSet);
  const [presetPart, settingPart, ...specialParts] = await Promise.all([
    readPresetDatabaseBatch(buckets.presetKeys, storage),
    readSettingDatabaseBatch(
      buckets.settingKeys,
      buckets.includeEnabledModules,
      storage,
    ),
    ...buckets.specialKeys.map((key) => readSpecialDatabaseEntry(key, storage)),
  ]);
  let database: Partial<PluginDatabaseFields> = {
    ...presetPart,
    ...settingPart,
  };
  for (const part of specialParts) {
    database = { ...database, ...part };
  }
  return database;
}
