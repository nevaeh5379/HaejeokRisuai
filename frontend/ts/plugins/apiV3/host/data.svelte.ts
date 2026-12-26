import {
  allowedDbKeys,
  type PluginDatabase,
  type PluginDatabaseFields,
  type PluginDatabaseKey,
} from "./databaseTypes";
import { v4 } from "uuid";
import { SvelteMap, SvelteSet } from "svelte/reactivity";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import {
  loadCharacterSnapshot,
  loadChatSnapshot,
  saveCharacterSnapshot,
  saveChatSnapshot,
} from "../../legacyStorageBridge";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import {
  batchStorageNotifications,
  storageVersion,
} from "src/ts/storage/sql/storageEvents.svelte";
import type {
  PresetFields,
  PresetUpdate,
} from "@risuai/protocol/domain/preset.ts";
import { changeUserPersona } from "src/ts/character/persona";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import type { RisuPlugin } from "@risuai/protocol/domain/legacy/plugin.ts";
import type { RisuModule } from "@risuai/protocol/domain/legacy/module.ts";
import type { Chat } from "@risuai/protocol/domain/legacy/chat.ts";
import type {
  PluginMetadata,
  PluginScript,
  PluginStorageValue,
} from "@risuai/protocol/domain/pluginTypes.ts";
import {
  PERSONA_DATA_KEYS,
  type PersonaFields,
} from "@risuai/protocol/domain/persona.ts";
import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import {
  toLegacyCharacterSnapshot,
  toLegacyChatSnapshot,
  toLegacyPersona,
  toLegacyPlugin,
  fromLegacyCharacter,
  type LegacyCharacter,
} from "../../legacyObjects";
import {
  CharacterCollectionSync,
  ModuleCollectionSync,
  PersonaCollectionSync,
} from "../sync";
import {
  prepareDatabaseSnapshot,
  type DatabaseSnapshotTransfer,
} from "../databaseSnapshot.svelte";
import {
  handlePluginInstallViaPlugin,
  getRuntimePlugin,
} from "../../plugins.svelte";
import { getLogger } from "@logtape/logtape";

const logger = getLogger(["haejeok", "plugin", "api"]);
const characterCollectionSync = new CharacterCollectionSync();
const moduleCollectionSync = new ModuleCollectionSync();
const personaCollectionSync = new PersonaCollectionSync();

type SnapshotTarget = number | string;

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

async function readActivePresetField<K extends keyof PresetFields>(
  key: K,
  storage: ISqlStorage,
): Promise<PresetFields[K] | undefined> {
  const active = await storage.preset.active.get();
  if (active) {
    const fields = await active.get(key);
    return fields[key];
  }
  const first = await storage.preset.list({ offset: 0, limit: 1 });
  if (first.length === 0) return undefined;
  const fields = await storage.preset.read(first[0].id, key);
  return fields[key];
}

async function updateActivePresetFields(
  patch: PresetUpdate,
  storage: ISqlStorage,
): Promise<void> {
  if (Object.keys(patch).length === 0) return;
  let active = await storage.preset.active.get();
  if (!active) {
    const first = await storage.preset.list({ offset: 0, limit: 1 });
    if (first.length === 0) return;
    active = storage.preset.ref(first[0].id);
  }
  await active.update(patch);
}

export async function loadPluginCharacter(
  target: SnapshotTarget,
): Promise<LegacyCharacter | null> {
  logger.debug("loading plugin character: {target}", { target });
  const value = await loadCharacterSnapshot(target);
  return value ? toLegacyCharacterSnapshot(value) : null;
}
export async function savePluginCharacter(
  target: SnapshotTarget,
  value: LegacyCharacter,
): Promise<void> {
  logger.debug("saving plugin character: {target}", { target });
  const current = await loadCharacterSnapshot(target);
  if (!current) return;
  await saveCharacterSnapshot(
    current.chaId,
    fromLegacyCharacter(value, current),
  );
}
export async function loadPluginChat(
  character: SnapshotTarget,
  chat: SnapshotTarget,
): Promise<Chat | null> {
  logger.debug("loading plugin chat: {character}/{chat}", {
    character,
    chat,
  });
  const value = await loadChatSnapshot(character, chat);
  return value ? toLegacyChatSnapshot(value) : null;
}
export async function savePluginChat(
  character: SnapshotTarget,
  chat: SnapshotTarget,
  value: Chat,
): Promise<void> {
  logger.debug("saving plugin chat: {character}/{chat}", {
    character,
    chat,
  });
  let characterId: string | undefined;
  if (typeof character === "string") {
    characterId = character || undefined;
  } else {
    if (character < 0) return;
    const sql = await getSqlStorage();
    const rows = await sql.character.list({ offset: character, limit: 1 });
    characterId = rows[0]?.chaId;
  }
  if (!characterId) return;
  const current = await loadChatSnapshot(characterId, chat);
  if (!current || !current.id) return;
  await saveChatSnapshot(characterId, current.id, value);
}
export async function loadPluginCharacters(): Promise<LegacyCharacter[]> {
  logger.debug("loading plugin characters");
  return await characterCollectionSync.loadAll();
}
export async function savePluginCharacters(
  values: LegacyCharacter[],
): Promise<void> {
  logger.debug("saving plugin characters: {count}", {
    count: values.length,
  });
  await characterCollectionSync.syncAll(values);
}
const MAX_PLUGIN_LOAD_ATTEMPTS = 3;

export async function loadPluginRecords(): Promise<RisuPlugin[]> {
  logger.debug("loading plugin records");
  const storage = await getSqlStorage();
  for (let attempt = 0; attempt < MAX_PLUGIN_LOAD_ATTEMPTS; attempt++) {
    const version = storageVersion.plugin;
    const revision = storage.getRevision();
    const plugins = await storage.plugin.loadAll();
    const records: RisuPlugin[] = [];
    for (const plugin of plugins) {
      const loaded = await storage.plugin.script.load(plugin.id);
      if (storageVersion.plugin !== version || storage.getRevision() !== revision) break;
      records.push(toLegacyPlugin(plugin, loaded?.script ?? ""));
    }
    if (records.length === plugins.length && storageVersion.plugin === version && storage.getRevision() === revision) return records;
  }
  throw new Error("Plugin records changed concurrently during load");
}
/**
 * Loads every installed module as a legacy object straight from SQL storage.
 * The plugin database keeps its historical "all modules" semantics even though
 * the reactive module state only holds fully loaded active modules.
 *
 * 모든 설치 모듈을 SQL 저장소에서 레거시 객체로 불러옴. 반응형 모듈
 * 상태는 완전히 로드된 활성 모듈만 보유하지만, 플러그인 데이터베이스는
 * 과거의 "전체 모듈" 의미를 유지함.
 *
 * @returns Legacy module definitions in stored position order.
 *   저장된 위치 순서의 레거시 모듈 정의 목록.
 */
export async function loadPluginModules(): Promise<RisuModule[]> {
  logger.debug("loading plugin modules");
  return await moduleCollectionSync.loadAll();
}
export async function replacePluginRecords(
  values: RisuPlugin[],
): Promise<void> {
  logger.debug("replacing plugin records: {count}", {
    count: values.length,
  });
  const storage = await getSqlStorage();
  const existing = await storage.plugin.loadAll();
  const existingByName = new SvelteMap(existing.map((p) => [p.name, p]));
  const metadata: PluginMetadata[] = [];
  const scripts: PluginScript[] = [];
  const nextIds = new SvelteSet<string>();
  for (const [position, value] of values.entries()) {
    const current = existingByName.get(value.name);
    const id = current?.id ?? v4();
    nextIds.add(id);
    metadata.push({
      id,
      position,
      name: value.name,
      displayName: value.displayName,
      arguments: structuredClone(value.arguments),
      realArg: structuredClone(value.realArg),
      version: value.version,
      customLink: structuredClone(value.customLink),
      argMeta: structuredClone(value.argMeta),
      versionOfPlugin: value.versionOfPlugin,
      updateURL: value.updateURL,
      enabled: current?.enabled ?? value.enabled,
      allowedIPC: structuredClone(current?.allowedIPC ?? value.allowedIPC),
    });
    scripts.push({ pluginId: id, script: value.script });
  }
  const removedIds = existing
    .filter((p) => !nextIds.has(p.id))
    .map((p) => p.id);
  await batchStorageNotifications(async () => {
    if (removedIds.length > 0) {
      await storage.plugin.deleteMany(removedIds);
    }
    if (metadata.length > 0) {
      await storage.plugin.upsertMany(metadata);
      await storage.plugin.script.upsertMany(scripts);
      await storage.plugin.reorder(metadata.map((m) => m.id));
    }
  });
}

export async function getCurrentCharacterIndex(): Promise<number> {
  logger.debug("getting current character index");
  const chaId = activeSelection.chaId;
  if (!chaId) return -1;
  const sql = await getSqlStorage();
  const total = await sql.character.count();
  if (total === 0) return -1;
  const rows = await sql.character.list({ offset: 0, limit: total });
  return rows.findIndex((character) => character.chaId === chaId);
}
export async function getCurrentChatIndex(): Promise<number> {
  logger.debug("getting current chat index");
  const chaId = activeSelection.chaId;
  const chatId = activeSelection.chatId;
  if (!chaId || !chatId) return -1;
  const sql = await getSqlStorage();
  const total = await sql.chat.count(chaId);
  if (total === 0) return -1;
  const rows = await sql.chat.list(chaId, { offset: 0, limit: total });
  return rows.findIndex((chat) => chat.id === chatId);
}
export async function getPluginCharacter(): Promise<
  LegacyCharacter | undefined
> {
  logger.debug("getting current plugin character");
  const chaId = activeSelection.chaId;
  if (!chaId) return undefined;
  return (await loadPluginCharacter(chaId)) ?? undefined;
}
export async function setPluginCharacter(
  value: LegacyCharacter,
): Promise<void> {
  logger.debug("setting current plugin character");
  const chaId = activeSelection.chaId;
  if (!chaId) return;
  await savePluginCharacter(chaId, value);
}
export async function loadPluginScript(id: string): Promise<PluginScript> {
  const storage = await getSqlStorage();
  const loaded = await storage.plugin.script.load(id);
  if (!loaded) {
    throw new Error(`Plugin script not found: ${id}`);
  }
  return loaded;
}
export function getPluginArgument(
  name: string,
  key: string,
): string | number | undefined {
  logger.debug("getting plugin argument: {name}/{key}", { name, key });
  return getRuntimePlugin(name)?.realArg[key];
}
export function setPluginArgument(
  name: string,
  key: string,
  value: string | number,
): void {
  logger.debug("setting plugin argument: {name}/{key}", { name, key });
  const runtime = getRuntimePlugin(name);
  if (runtime) runtime.realArg[key] = value;
  void getSqlStorage().then(async (storage) => {
    const plugins = await storage.plugin.loadAll();
    const stored = plugins.find((p) => p.name === name);
    if (!stored) return;
    stored.realArg[key] = value;
    await storage.plugin.upsert(stored);
  });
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

type PresetDatabaseKey =
  | "moduleIntergration"
  | "temperature"
  | "maxContext"
  | "maxResponse"
  | "frequencyPenalty"
  | "PresensePenalty"
  | "seperateModelsForAxModels"
  | "seperateModels";

type SettingDatabaseKey =
  | "pluginV2"
  | "askRemoval"
  | "theme"
  | "textTheme"
  | "lineHeight"
  | "customCSS"
  | "guiHTML"
  | "colorSchemeName"
  | "characterOrder";

/**
 * Parses a database key into a preset field key, or returns `null`.
 * 데이터베이스 키를 프리셋 필드 키로 파싱하거나, 없으면 `null`을 반환함.
 *
 * @param key - Database key to parse. 파싱할 데이터베이스 키.
 * @returns Preset field key, or `null`. 프리셋 필드 키이거나 `null`.
 */
function parsePresetDatabaseKey(key: string): PresetDatabaseKey | null {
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
function parseSettingDatabaseKey(key: string): SettingDatabaseKey | null {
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
 * Reads one plugin database field from storage, preserving its field type.
 * 저장소에서 플러그인 데이터베이스 필드 하나를 읽고 필드 타입을 보존함.
 *
 * @param key - Database key to read. 읽을 데이터베이스 키.
 * @param storage - SQL storage instance. SQL 저장소 인스턴스.
 * @returns Field value, or `undefined` when absent. 필드 값, 없으면 `undefined`.
 */
/**
 * Parses a database key into a special (non-preset, non-setting) key.
 * 데이터베이스 키를 특수(프리셋·설정 아님) 키로 파싱함.
 *
 * @param key - Database key to parse. 파싱할 데이터베이스 키.
 * @returns Special key, or `null`. 특수 키이거나 `null`.
 */
type SpecialDatabaseKey =
  "enabledModules" | "personas" | "selectedPersona" | "pluginCustomStorage";

function parseSpecialDatabaseKey(key: string): SpecialDatabaseKey | null {
  switch (key) {
    case "enabledModules":
    case "personas":
    case "selectedPersona":
    case "pluginCustomStorage":
      return key;
    default:
      return null;
  }
}

async function readPresetDatabaseEntry(
  key: PresetDatabaseKey,
  storage: ISqlStorage,
): Promise<Partial<PluginDatabaseFields>> {
  switch (key) {
    case "moduleIntergration":
      return { moduleIntergration: await readActivePresetField(key, storage) };
    case "temperature":
      return { temperature: await readActivePresetField(key, storage) };
    case "maxContext":
      return { maxContext: await readActivePresetField(key, storage) };
    case "maxResponse":
      return { maxResponse: await readActivePresetField(key, storage) };
    case "frequencyPenalty":
      return { frequencyPenalty: await readActivePresetField(key, storage) };
    case "PresensePenalty":
      return { PresensePenalty: await readActivePresetField(key, storage) };
    case "seperateModelsForAxModels":
      return {
        seperateModelsForAxModels: await readActivePresetField(key, storage),
      };
    case "seperateModels":
      return { seperateModels: await readActivePresetField(key, storage) };
  }
}

async function readSettingDatabaseEntry(
  key: SettingDatabaseKey,
  storage: ISqlStorage,
): Promise<Partial<PluginDatabaseFields>> {
  switch (key) {
    case "pluginV2":
      return { pluginV2: await storage.setting.get(key) };
    case "askRemoval":
      return { askRemoval: await storage.setting.get(key) };
    case "theme":
      return { theme: await storage.setting.get(key) };
    case "textTheme":
      return { textTheme: await storage.setting.get(key) };
    case "lineHeight":
      return { lineHeight: await storage.setting.get(key) };
    case "customCSS":
      return { customCSS: await storage.setting.get(key) };
    case "guiHTML":
      return { guiHTML: await storage.setting.get(key) };
    case "colorSchemeName":
      return { colorSchemeName: await storage.setting.get(key) };
    case "characterOrder":
      return { characterOrder: await storage.setting.get(key) };
  }
}

async function readSpecialDatabaseEntry(
  key: SpecialDatabaseKey,
  storage: ISqlStorage,
): Promise<Partial<PluginDatabaseFields>> {
  switch (key) {
    case "enabledModules":
      return { enabledModules: (await storage.setting.get(key)) ?? [] };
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
 * Reads one plugin database field from storage, preserving its field type.
 * 저장소에서 플러그인 데이터베이스 필드 하나를 읽고 필드 타입을 보존함.
 *
 * @param key - Database key to read. 읽을 데이터베이스 키.
 * @param storage - SQL storage instance. SQL 저장소 인스턴스.
 * @returns Partial field entry, or an empty object when not synchronously readable.
 * 동기적으로 읽을 수 없는 경우 빈 객체인 부분 필드 항목.
 */
async function readDatabaseKey(
  key: PluginDatabaseKey,
  storage: ISqlStorage,
): Promise<Partial<PluginDatabaseFields>> {
  const presetKey = parsePresetDatabaseKey(key);
  if (presetKey) return readPresetDatabaseEntry(presetKey, storage);
  const settingKey = parseSettingDatabaseKey(key);
  if (settingKey) return readSettingDatabaseEntry(settingKey, storage);
  const specialKey = parseSpecialDatabaseKey(key);
  if (specialKey) return readSpecialDatabaseEntry(specialKey, storage);
  throw new Error(`Database key requires asynchronous loading: ${key}`);
}

export async function getPluginDatabase(
  includeOnly: string[] | "all" = "all",
): Promise<DatabaseSnapshotTransfer> {
  logger.debug("preparing plugin database snapshot");
  const sql = await getSqlStorage();
  const includeSet = includeOnly === "all" ? null : new SvelteSet(includeOnly);
  let database: Partial<PluginDatabaseFields> = {};
  for (const key of allowedDbKeys) {
    if (includeSet && !includeSet.has(key)) continue;
    if (key === "characters" || key === "modules" || key === "plugins") {
      continue;
    }
    database = { ...database, ...(await readDatabaseKey(key, sql)) };
  }
  return prepareDatabaseSnapshot({
    database,
    allowedKeys: allowedDbKeys,
    loadPlugins: loadPluginRecords,
    includeOnly,
    loadCharacters: loadPluginCharacters,
    loadModules: loadPluginModules,
  });
}

/**
 * Validates that a runtime value is an array of strings.
 * 런타임 값이 문자열 배열인지 검증함.
 *
 * @param value - Runtime value to validate. 검증할 런타임 값.
 * @param key - Database key, for error messages. 오류 메시지에 사용할 데이터베이스 키.
 * @returns Validated string array. 검증된 문자열 배열.
 */
function parseStringArray(value: unknown, key: PluginDatabaseKey): string[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`Plugin database ${key} must be an array`);
  }
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      throw new TypeError("Module IDs must be strings");
    }
    result.push(entry);
  }
  return result;
}

/**
 * Applies one preset database field, skipping absent values.
 * 프리셋 데이터베이스 필드 하나를 적용하고, 없는 값은 건너뜀.
 *
 * @param key - Preset field key. 프리셋 필드 키.
 * @param value - Plugin database payload. 플러그인 데이터베이스 페이로드.
 * @param storage - SQL storage instance. SQL 저장소 인스턴스.
 */
/**
 * Writes one preset field when it is present.
 * 값이 있을 때 프리셋 필드 하나를 씀.
 *
 * @param key - Preset field key. 프리셋 필드 키.
 * @param fieldValue - Field value, or `undefined` to skip. 필드 값, 건너뛰려면 `undefined`.
 * @param storage - SQL storage instance. SQL 저장소 인스턴스.
 */
async function setPresetFieldIfDefined<K extends keyof PresetFields>(
  key: K,
  fieldValue: PresetFields[K] | undefined,
  storage: ISqlStorage,
): Promise<void> {
  if (fieldValue !== undefined) {
    await updateActivePresetFields({ [key]: fieldValue }, storage);
  }
}

/**
 * Writes one setting field when it is present.
 * 값이 있을 때 설정 필드 하나를 씀.
 *
 * @param key - Setting field key. 설정 필드 키.
 * @param fieldValue - Field value, or `undefined` to skip. 필드 값, 건너뛰려면 `undefined`.
 * @param storage - SQL storage instance. SQL 저장소 인스턴스.
 */
async function setSettingFieldIfDefined<K extends keyof SettingFields>(
  key: K,
  fieldValue: SettingFields[K] | undefined,
  storage: ISqlStorage,
): Promise<void> {
  if (fieldValue !== undefined) {
    await storage.setting.set(key, fieldValue);
  }
}

/**
 * Applies one preset database field, skipping absent values.
 * 프리셋 데이터베이스 필드 하나를 적용하고, 없는 값은 건너뜀.
 *
 * @param key - Preset field key. 프리셋 필드 키.
 * @param value - Plugin database payload. 플러그인 데이터베이스 페이로드.
 * @param storage - SQL storage instance. SQL 저장소 인스턴스.
 */
async function applyPresetDatabaseField(
  key: PresetDatabaseKey,
  value: PluginDatabase,
  storage: ISqlStorage,
): Promise<void> {
  switch (key) {
    case "moduleIntergration":
      await setPresetFieldIfDefined(
        "moduleIntergration",
        value.moduleIntergration,
        storage,
      );
      break;
    case "temperature":
      await setPresetFieldIfDefined("temperature", value.temperature, storage);
      break;
    case "maxContext":
      await setPresetFieldIfDefined("maxContext", value.maxContext, storage);
      break;
    case "maxResponse":
      await setPresetFieldIfDefined("maxResponse", value.maxResponse, storage);
      break;
    case "frequencyPenalty":
      await setPresetFieldIfDefined(
        "frequencyPenalty",
        value.frequencyPenalty,
        storage,
      );
      break;
    case "PresensePenalty":
      await setPresetFieldIfDefined(
        "PresensePenalty",
        value.PresensePenalty,
        storage,
      );
      break;
    case "seperateModelsForAxModels":
      await setPresetFieldIfDefined(
        "seperateModelsForAxModels",
        value.seperateModelsForAxModels,
        storage,
      );
      break;
    case "seperateModels":
      await setPresetFieldIfDefined(
        "seperateModels",
        value.seperateModels,
        storage,
      );
      break;
  }
}

/**
 * Applies one setting database field, skipping absent values.
 * 설정 데이터베이스 필드 하나를 적용하고, 없는 값은 건너뜀.
 *
 * @param key - Setting field key. 설정 필드 키.
 * @param value - Plugin database payload. 플러그인 데이터베이스 페이로드.
 * @param storage - SQL storage instance. SQL 저장소 인스턴스.
 */
async function applySettingDatabaseField(
  key: SettingDatabaseKey,
  value: PluginDatabase,
  storage: ISqlStorage,
): Promise<void> {
  switch (key) {
    case "pluginV2":
      await setSettingFieldIfDefined("pluginV2", value.pluginV2, storage);
      break;
    case "askRemoval":
      await setSettingFieldIfDefined("askRemoval", value.askRemoval, storage);
      break;
    case "theme":
      await setSettingFieldIfDefined("theme", value.theme, storage);
      break;
    case "textTheme":
      await setSettingFieldIfDefined("textTheme", value.textTheme, storage);
      break;
    case "lineHeight":
      await setSettingFieldIfDefined("lineHeight", value.lineHeight, storage);
      break;
    case "customCSS":
      await setSettingFieldIfDefined("customCSS", value.customCSS, storage);
      break;
    case "guiHTML":
      await setSettingFieldIfDefined("guiHTML", value.guiHTML, storage);
      break;
    case "colorSchemeName":
      await setSettingFieldIfDefined(
        "colorSchemeName",
        value.colorSchemeName,
        storage,
      );
      break;
    case "characterOrder":
      await setSettingFieldIfDefined(
        "characterOrder",
        value.characterOrder,
        storage,
      );
      break;
  }
}

async function applyCharactersDatabaseField(
  value: PluginDatabase,
): Promise<void> {
  const characters = value.characters;
  if (!Array.isArray(characters)) {
    throw new TypeError("Plugin database characters must be an array");
  }
  await savePluginCharacters(characters);
}

/**
 * Applies the `modules` database key.
 * `modules` 데이터베이스 키를 적용함.
 *
 * @param value - Plugin database payload. 플러그인 데이터베이스 페이로드.
 */
async function applyModulesDatabaseField(value: PluginDatabase): Promise<void> {
  const modules = value.modules;
  if (!Array.isArray(modules)) {
    throw new TypeError("Plugin database modules must be an array");
  }
  await moduleCollectionSync.syncAll(modules);
}

/**
 * Applies the `enabledModules` database key.
 * `enabledModules` 데이터베이스 키를 적용함.
 *
 * @param value - Plugin database payload. 플러그인 데이터베이스 페이로드.
 * @param storage - SQL storage instance. SQL 저장소 인스턴스.
 */
async function applyEnabledModulesDatabaseField(
  value: PluginDatabase,
  storage: ISqlStorage,
): Promise<void> {
  const modules = parseStringArray(value.enabledModules, "enabledModules");
  await storage.setting.set("enabledModules", [...new Set(modules)]);
}

/**
 * Applies the `plugins` database key, unless in lite mode.
 * 라이트 모드가 아닐 경우 `plugins` 데이터베이스 키를 적용함.
 *
 * @param value - Plugin database payload. 플러그인 데이터베이스 페이로드.
 * @param lite - Whether lite mode is active. 라이트 모드 활성화 여부.
 */
async function applyPluginsDatabaseField(
  value: PluginDatabase,
  lite: boolean,
): Promise<void> {
  if (lite) return;
  const plugins = value.plugins;
  if (!Array.isArray(plugins)) {
    throw new TypeError("Plugin database plugins must be an array");
  }
  await replacePluginRecords(await handlePluginInstallViaPlugin(plugins));
}

/**
 * Applies the `personas` database key.
 * `personas` 데이터베이스 키를 적용함.
 *
 * @param value - Plugin database payload. 플러그인 데이터베이스 페이로드.
 */
async function applyPersonasDatabaseField(
  value: PluginDatabase,
): Promise<void> {
  const personas = value.personas;
  if (!Array.isArray(personas)) {
    throw new TypeError("Plugin database personas must be an array");
  }
  await personaCollectionSync.syncAll(personas);
}

/**
 * Applies the `selectedPersona` database key.
 * `selectedPersona` 데이터베이스 키를 적용함.
 *
 * @param value - Plugin database payload. 플러그인 데이터베이스 페이로드.
 */
async function applySelectedPersonaDatabaseField(
  value: PluginDatabase,
): Promise<void> {
  if (typeof value.selectedPersona !== "number") {
    throw new TypeError("Persona index must be a number");
  }
  await changeUserPersona(value.selectedPersona);
}

/**
 * Applies the `pluginCustomStorage` database key.
 * `pluginCustomStorage` 데이터베이스 키를 적용함.
 *
 * @param value - Plugin database payload. 플러그인 데이터베이스 페이로드.
 * @param storage - SQL storage instance. SQL 저장소 인스턴스.
 */
async function applyPluginCustomStorageDatabaseField(
  value: PluginDatabase,
  storage: ISqlStorage,
): Promise<void> {
  if (value.pluginCustomStorage === undefined) return;
  await storage.pluginCustomStorage.clear();
  for (const [customKey, customValue] of Object.entries(
    value.pluginCustomStorage,
  )) {
    await storage.pluginCustomStorage.set(customKey, customValue);
  }
}

/**
 * Applies a non-preset, non-setting database key, falling back to custom
 * storage for unknown keys.
 * 프리셋·설정이 아닌 데이터베이스 키를 적용하고, 알 수 없는 키는 사용자 정의
 * 저장소로 대체함.
 *
 * @param key - Database key. 데이터베이스 키.
 * @param value - Plugin database payload. 플러그인 데이터베이스 페이로드.
 * @param storage - SQL storage instance. SQL 저장소 인스턴스.
 * @param lite - Whether lite mode is active. 라이트 모드 활성화 여부.
 */
async function applyOtherDatabaseField(
  key: string,
  value: PluginDatabase,
  storage: ISqlStorage,
  lite: boolean,
): Promise<void> {
  switch (key) {
    case "characters":
      await applyCharactersDatabaseField(value);
      break;
    case "modules":
      await applyModulesDatabaseField(value);
      break;
    case "enabledModules":
      await applyEnabledModulesDatabaseField(value, storage);
      break;
    case "plugins":
      await applyPluginsDatabaseField(value, lite);
      break;
    case "personas":
      await applyPersonasDatabaseField(value);
      break;
    case "selectedPersona":
      await applySelectedPersonaDatabaseField(value);
      break;
    case "pluginCustomStorage":
      await applyPluginCustomStorageDatabaseField(value, storage);
      break;
    default:
      await storage.pluginCustomStorage.set(key, value[key]);
  }
}

export async function setPluginDatabase(
  value: PluginDatabase,
  lite = false,
): Promise<void> {
  const untypedValue: unknown = value;
  if (!untypedValue || typeof untypedValue !== "object") return;
  logger.debug("setting plugin database: {keys}", {
    keys: Object.keys(value).join(", "),
  });
  await batchStorageNotifications(async () => {
    const storage = await getSqlStorage();
    for (const key of Object.keys(value)) {
      const presetKey = parsePresetDatabaseKey(key);
      if (presetKey) {
        await applyPresetDatabaseField(presetKey, value, storage);
        continue;
      }
      const settingKey = parseSettingDatabaseKey(key);
      if (settingKey) {
        await applySettingDatabaseField(settingKey, value, storage);
        continue;
      }
      await applyOtherDatabaseField(key, value, storage, lite);
    }
  });
}

export const pluginStorage = {
  getItem: async (key: string): Promise<PluginStorageValue> => {
    logger.debug("pluginStorage.getItem: {key}", { key });
    const sql = await getSqlStorage();
    const value = await sql.pluginCustomStorage.get(key);
    return value === undefined ? null : value;
  },
  setItem: async (key: string, value: PluginStorageValue) => {
    logger.debug("pluginStorage.setItem: {key}", { key });
    const sql = await getSqlStorage();
    return sql.pluginCustomStorage.set(key, value);
  },
  removeItem: async (key: string) => {
    logger.debug("pluginStorage.removeItem: {key}", { key });
    const sql = await getSqlStorage();
    return sql.pluginCustomStorage.delete(key);
  },
  clear: async () => {
    logger.debug("pluginStorage.clear");
    const sql = await getSqlStorage();
    return sql.pluginCustomStorage.clear();
  },
  key: async (index: number) => {
    logger.debug("pluginStorage.key: {index}", { index });
    if (index < 0) return null;
    const sql = await getSqlStorage();
    const keys = await sql.pluginCustomStorage.keys({
      offset: index,
      limit: 1,
    });
    return keys[0] ?? null;
  },
  keys: async () => {
    logger.debug("pluginStorage.keys");
    const sql = await getSqlStorage();
    const count = await sql.pluginCustomStorage.count();
    if (count === 0) return [];
    return sql.pluginCustomStorage.keys({ offset: 0, limit: count });
  },
  length: async () => {
    logger.debug("pluginStorage.length");
    const sql = await getSqlStorage();
    return sql.pluginCustomStorage.count();
  },
};

export async function getPluginDatabaseView(): Promise<PluginDatabase> {
  const sql = await getSqlStorage();
  let view: PluginDatabase = { ...(await loadPluginCustomStorageMap(sql)) };
  for (const key of allowedDbKeys) {
    if (key === "characters" || key === "modules" || key === "plugins") {
      continue;
    }
    view = { ...view, ...(await readDatabaseKey(key, sql)) };
  }
  return view;
}
