import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import type { PluginStorageValue } from "@risuai/protocol/domain/pluginTypes.ts";
import {
  PERSONA_DATA_KEYS,
  type PersonaFields,
} from "@risuai/protocol/domain/persona.ts";
import { toLegacyPersona } from "../../legacyObjects";
import {
  PRESET_DATABASE_KEYS,
  SETTING_DATABASE_KEYS,
  SPECIAL_DATABASE_KEYS,
  type PluginDatabaseFields,
  type PresetDatabaseKey,
  type SettingDatabaseKey,
  type SpecialDatabaseKey,
} from "./databaseTypes";

export type { PresetDatabaseKey, SettingDatabaseKey } from "./databaseTypes";

interface DatabaseKeyBuckets {
  presetKeys: PresetDatabaseKey[];
  settingKeys: SettingDatabaseKey[];
  includeEnabledModules: boolean;
  specialKeys: SpecialDatabaseKey[];
}

/**
 * Parses a database key into a preset field key, or returns `null`.
 * 데이터베이스 키를 프리셋 필드 키로 파싱하거나, 없으면 `null`을 반환함.
 *
 * @param key - Database key to parse. 파싱할 데이터베이스 키.
 * @returns Preset field key, or `null`. 프리셋 필드 키이거나 `null`.
 */
export function parsePresetDatabaseKey(key: string): PresetDatabaseKey | null {
  for (const candidate of PRESET_DATABASE_KEYS) {
    if (candidate === key) return candidate;
  }
  return null;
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
  for (const candidate of SETTING_DATABASE_KEYS) {
    if (candidate === key) return candidate;
  }
  return null;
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
 * Copies one typed field from a batch read result into the database slice,
 * preserving requested keys even when the value is `undefined`.
 * 일괄 조회 결과에서 타입이 보존된 필드 하나를 데이터베이스 조각에 복사하며,
 * 값이 `undefined`여도 요청된 키를 유지함.
 *
 * @param target - Destination partial database fields. 대상 부분 데이터베이스 필드.
 * @param key - Database field key to copy. 복사할 데이터베이스 필드 키.
 * @param source - Source partial field map. 원본 부분 필드 맵.
 */
function copyDatabaseField<K extends PresetDatabaseKey | SettingDatabaseKey>(
  target: Partial<PluginDatabaseFields>,
  key: K,
  source: Partial<Pick<PluginDatabaseFields, K>>,
): void {
  target[key] = source[key];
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
  const fields: Partial<Pick<PresetFields, PresetDatabaseKey>> = targetId
    ? await storage.preset.read(targetId, firstKey, ...keys.slice(1))
    : {};
  const result: Partial<PluginDatabaseFields> = {};
  for (const key of keys) {
    copyDatabaseField(result, key, fields);
  }
  return result;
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
    copyDatabaseField(result, key, values);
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
 * Groups requested non-collection plugin database keys by backing store.
 * 컬렉션이 아닌 요청된 플러그인 데이터베이스 키를 저장소별로 묶음.
 *
 * @param includeSet - Optional filter set of requested keys. 선택적 요청 키 필터 집합.
 * @returns Partitioned fetch buckets. 저장소별로 나뉜 조회 버킷.
 */
function groupDatabaseKeys(
  includeSet: ReadonlySet<string> | null,
): DatabaseKeyBuckets {
  const matches = (key: string): boolean => !includeSet || includeSet.has(key);
  return {
    presetKeys: PRESET_DATABASE_KEYS.filter(matches),
    settingKeys: SETTING_DATABASE_KEYS.filter(matches),
    includeEnabledModules: matches("enabledModules"),
    specialKeys: SPECIAL_DATABASE_KEYS.filter(matches),
  };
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
