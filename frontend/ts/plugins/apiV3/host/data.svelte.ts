import {
  allowedDbKeys,
  type PluginDatabase,
  type PluginDatabaseKey,
} from "./databaseTypes";
import {
  loadBatchedPluginDatabaseFields,
  parsePresetDatabaseKey,
  parseSettingDatabaseKey,
  type PresetDatabaseKey,
  type SettingDatabaseKey,
} from "./databaseBatchReader";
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
import { batchStorageNotifications } from "src/ts/storage/sql/storageEvents.svelte";
import { loadPluginRecords } from "./pluginRecords";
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
} from "@risuai/protocol/domain/pluginTypes.ts";
import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import {
  toLegacyCharacterSnapshot,
  toLegacyChatSnapshot,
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

export async function getPluginDatabase(
  includeOnly: string[] | "all" = "all",
): Promise<DatabaseSnapshotTransfer> {
  logger.debug("preparing plugin database snapshot");
  const sql = await getSqlStorage();
  const includeSet = includeOnly === "all" ? null : new SvelteSet(includeOnly);
  const database = await loadBatchedPluginDatabaseFields(sql, includeSet);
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
    if (customValue === undefined) continue;
    await storage.pluginCustomStorage.set(
      customKey,
      typeof customValue === "string"
        ? customValue
        : JSON.stringify(customValue),
    );
  }
}

/**
 * Reads one arbitrary plugin database entry by key.
 * 키로 임의의 플러그인 데이터베이스 항목 하나를 읽음.
 *
 * @param value - Plugin database payload. 플러그인 데이터베이스 페이로드.
 * @param key - Database key to read. 읽을 데이터베이스 키.
 * @returns Stored value for the key, or `undefined` when absent. 키에 저장된 값, 없으면 `undefined`.
 */
function readPluginDatabaseEntry(value: PluginDatabase, key: string): unknown {
  for (const [entryKey, rawEntryValue] of Object.entries(value)) {
    if (entryKey !== key) continue;
    const entryValue: unknown = rawEntryValue;
    return entryValue;
  }
  return undefined;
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
    default: {
      const entryValue = readPluginDatabaseEntry(value, key);
      if (entryValue === undefined) {
        await storage.pluginCustomStorage.delete(key);
      } else {
        await storage.pluginCustomStorage.set(
          key,
          typeof entryValue === "string"
            ? entryValue
            : JSON.stringify(entryValue),
        );
      }
    }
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
  getItem: async (key: string): Promise<unknown> => {
    logger.debug("pluginStorage.getItem: {key}", { key });
    const sql = await getSqlStorage();
    const value = await sql.pluginCustomStorage.get(key);
    return value === undefined ? null : value;
  },
  setItem: async (key: string, value: unknown) => {
    logger.debug("pluginStorage.setItem: {key}", { key });
    const sql = await getSqlStorage();
    if (value === undefined) {
      return sql.pluginCustomStorage.delete(key);
    }
    return sql.pluginCustomStorage.set(
      key,
      typeof value === "string" ? value : JSON.stringify(value),
    );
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
  const fields = await loadBatchedPluginDatabaseFields(sql, null);
  return {
    ...(fields.pluginCustomStorage ?? {}),
    ...fields,
  };
}
