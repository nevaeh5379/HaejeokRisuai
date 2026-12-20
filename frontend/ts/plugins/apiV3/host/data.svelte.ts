import {
  allowedDbKeys,
  type PluginDatabase,
  type PluginDatabaseFields,
  type PluginDatabaseKey,
} from "./databaseTypes";
import { v4 } from "uuid";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import {
  loadAllPluginSnapshots,
  loadCharacterSnapshot,
  loadChatSnapshot,
  saveCharacterSnapshot,
  saveChatSnapshot,
} from "../../legacyStorageBridge";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { batchStorageNotifications } from "src/ts/storage/sql/storageEvents.svelte";
import type { PresetFields, PresetUpdate } from "@risuai/protocol/domain/preset.ts";
import { changeUserPersona } from "src/ts/character/persona";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import type { RisuPlugin } from "@risuai/protocol/domain/legacy/plugin.ts";
import type { RisuModule } from "@risuai/protocol/domain/legacy/module.ts";
import type { RisuPersona } from "@risuai/protocol/domain/legacy/persona.ts";
import type { Chat } from "@risuai/protocol/domain/legacy/chat.ts";
import type {
  PluginMetadata,
  PluginScript,
  PluginStorageValue,
} from "@risuai/protocol/domain/pluginTypes.ts";
import {
  toLegacyCharacterSnapshot,
  toLegacyChatSnapshot,
  toLegacyPersona,
  toLegacyPlugin,
  fromLegacyCharacter,
  fromLegacyChat,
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

async function loadActivePersonaFromStorage(storage: ISqlStorage) {
  const active = await storage.persona.active.get();
  if (active) return active.get();
  const first = await storage.persona.list(
    { offset: 0, limit: 1 },
    "name",
    "icon",
    "personaPrompt",
    "note",
    "largePortrait",
  );
  return first[0] ?? null;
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
  if (!current) return;
  await saveChatSnapshot(
    characterId,
    current.id!,
    fromLegacyChat(value, current),
  );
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
export async function loadPluginRecords(): Promise<RisuPlugin[]> {
  logger.debug("loading plugin records");
  const fromSnapshot = await loadAllPluginSnapshots();
  if (fromSnapshot) return fromSnapshot;

  const storage = await getSqlStorage();
  const plugins = await storage.plugin.loadAll();
  return await Promise.all(
    plugins.map(async (plugin) => {
      const loaded = await storage.plugin.script.load(plugin.id);
      return toLegacyPlugin(plugin, loaded?.script ?? "");
    }),
  );
}
/**
 * Loads every installed module as a legacy object straight from SQL storage.
 * The plugin database keeps its historical "all modules" semantics even though
 * the reactive module state only holds fully loaded active modules.
 *
 * 모든 설치 모듈을 SQL 저장소에서 레거시 객체로 불러옵니다. 반응형 모듈
 * 상태는 완전히 로드된 활성 모듈만 보유하지만, 플러그인 데이터베이스는
 * 과거의 "전체 모듈" 의미를 유지합니다.
 *
 * @returns Legacy module definitions in stored position order.
 *   저장된 위치 순서의 레거시 모듈 정의 목록입니다.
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
  const existingByName = new Map(existing.map((p) => [p.name, p]));
  const metadata: PluginMetadata[] = [];
  const scripts: PluginScript[] = [];
  const nextIds = new Set<string>();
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
export async function setPluginCharacter(value: LegacyCharacter): Promise<void> {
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
 * 플러그인 사용자 정의 저장소의 모든 항목을 일반 레코드로 불러옵니다.
 *
 * @param storage - SQL storage instance to read from. 조회할 SQL 저장소 인스턴스입니다.
 * @returns Record mapping stored keys to values. 저장된 키와 값을 매핑한 레코드입니다.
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

async function readDatabaseKey(
  key: PluginDatabaseKey,
  storage: ISqlStorage,
): Promise<unknown> {
  switch (key) {
    case "enabledModules":
      return (await storage.setting.get("enabledModules")) ?? [];
    case "personas": {
      const active = await loadActivePersonaFromStorage(storage);
      return active ? [toLegacyPersona(active)] : [];
    }
    case "selectedPersona": {
      const active = await loadActivePersonaFromStorage(storage);
      return active?.position ?? 0;
    }
    case "moduleIntergration":
    case "temperature":
    case "maxContext":
    case "maxResponse":
    case "frequencyPenalty":
    case "PresensePenalty":
    case "seperateModelsForAxModels":
    case "seperateModels":
      return await readActivePresetField(key, storage);
    case "pluginV2":
      return await storage.setting.get("pluginV2");
    case "pluginCustomStorage":
      return await loadPluginCustomStorageMap(storage);
    case "askRemoval":
      return await storage.setting.get("askRemoval");
    case "theme":
      return await storage.setting.get("theme");
    case "textTheme":
      return await storage.setting.get("textTheme");
    case "lineHeight":
      return await storage.setting.get("lineHeight");
    case "customCSS":
      return await storage.setting.get("customCSS");
    case "guiHTML":
      return await storage.setting.get("guiHTML");
    case "colorSchemeName":
      return await storage.setting.get("colorSchemeName");
    case "characterOrder":
      return await storage.setting.get("characterOrder");
    case "modules":
    case "characters":
    case "plugins":
      throw new Error(`Database key requires asynchronous loading: ${key}`);
  }
}

function requireArray<T>(
  value: unknown,
  key: PluginDatabaseKey,
): asserts value is T[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`Plugin database ${key} must be an array`);
  }
}

export async function getPluginDatabase(
  includeOnly: string[] | "all" = "all",
): Promise<DatabaseSnapshotTransfer> {
  logger.debug("preparing plugin database snapshot");
  const sql = await getSqlStorage();
  const includeSet = includeOnly === "all" ? null : new Set(includeOnly);
  const database: Partial<PluginDatabaseFields> = {};
  for (const key of allowedDbKeys) {
    if (includeSet && !includeSet.has(key)) continue;
    if (key === "characters" || key === "modules" || key === "plugins") {
      continue;
    }
    Object.assign(database, { [key]: await readDatabaseKey(key, sql) });
  }
  return prepareDatabaseSnapshot(
    database,
    allowedDbKeys,
    loadPluginRecords,
    includeOnly,
    loadPluginCharacters,
    loadPluginModules,
  );
}

export async function setPluginDatabase(
  value: PluginDatabase,
  lite = false,
): Promise<void> {
  if (!value || typeof value !== "object") return;
  logger.debug("setting plugin database: {keys}", {
    keys: Object.keys(value).join(", "),
  });
  await batchStorageNotifications(async () => {
    const storage = await getSqlStorage();
    for (const key of Object.keys(value)) {
      switch (key) {
        case "characters": {
          const characters = value.characters;
          requireArray<LegacyCharacter>(characters, key);
          await savePluginCharacters(characters);
          break;
        }
        case "modules": {
          const modules = value.modules;
          requireArray<RisuModule>(modules, key);
          await moduleCollectionSync.syncAll(modules);
          break;
        }
        case "enabledModules": {
          const modules = value.enabledModules;
          requireArray<string>(modules, key);
          if (!modules.every((id): id is string => typeof id === "string")) {
            throw new TypeError("Module IDs must be strings");
          }
          await storage.setting.set("enabledModules", [...new Set(modules)]);
          break;
        }
        case "plugins": {
          if (lite) break;
          requireArray<NonNullable<PluginDatabaseFields["plugins"]>>(
            value.plugins,
            key,
          );
          await replacePluginRecords(
            await handlePluginInstallViaPlugin(value.plugins),
          );
          break;
        }
        case "personas": {
          const personas = value.personas;
          requireArray<RisuPersona>(personas, key);
          await personaCollectionSync.syncAll(personas);
          break;
        }
        case "selectedPersona":
          if (typeof value.selectedPersona !== "number") {
            throw new TypeError("Persona index must be a number");
          }
          await changeUserPersona(value.selectedPersona);
          break;
        case "moduleIntergration":
          if (value.moduleIntergration !== undefined)
            await updateActivePresetFields(
              { moduleIntergration: value.moduleIntergration },
              storage,
            );
          break;
        case "temperature":
          if (value.temperature !== undefined)
            await updateActivePresetFields(
              { temperature: value.temperature },
              storage,
            );
          break;
        case "maxContext":
          if (value.maxContext !== undefined)
            await updateActivePresetFields(
              { maxContext: value.maxContext },
              storage,
            );
          break;
        case "maxResponse":
          if (value.maxResponse !== undefined)
            await updateActivePresetFields(
              { maxResponse: value.maxResponse },
              storage,
            );
          break;
        case "frequencyPenalty":
          if (value.frequencyPenalty !== undefined)
            await updateActivePresetFields(
              { frequencyPenalty: value.frequencyPenalty },
              storage,
            );
          break;
        case "PresensePenalty":
          if (value.PresensePenalty !== undefined)
            await updateActivePresetFields(
              { PresensePenalty: value.PresensePenalty },
              storage,
            );
          break;
        case "seperateModelsForAxModels":
          if (value.seperateModelsForAxModels !== undefined)
            await updateActivePresetFields(
              { seperateModelsForAxModels: value.seperateModelsForAxModels },
              storage,
            );
          break;
        case "seperateModels":
          if (value.seperateModels !== undefined)
            await updateActivePresetFields(
              { seperateModels: value.seperateModels },
              storage,
            );
          break;
        case "pluginV2":
          if (value.pluginV2 !== undefined)
            await storage.setting.set("pluginV2", value.pluginV2);
          break;
        case "pluginCustomStorage":
          if (value.pluginCustomStorage !== undefined) {
            await storage.pluginCustomStorage.clear();
            for (const [customKey, customValue] of Object.entries(
              value.pluginCustomStorage,
            )) {
              await storage.pluginCustomStorage.set(customKey, customValue);
            }
          }
          break;
        case "askRemoval":
          if (value.askRemoval !== undefined)
            await storage.setting.set("askRemoval", value.askRemoval);
          break;
        case "theme":
          if (value.theme !== undefined)
            await storage.setting.set("theme", value.theme);
          break;
        case "textTheme":
          if (value.textTheme !== undefined)
            await storage.setting.set("textTheme", value.textTheme);
          break;
        case "lineHeight":
          if (value.lineHeight !== undefined)
            await storage.setting.set("lineHeight", value.lineHeight);
          break;
        case "customCSS":
          if (value.customCSS !== undefined)
            await storage.setting.set("customCSS", value.customCSS);
          break;
        case "guiHTML":
          if (value.guiHTML !== undefined)
            await storage.setting.set("guiHTML", value.guiHTML);
          break;
        case "colorSchemeName":
          if (value.colorSchemeName !== undefined)
            await storage.setting.set(
              "colorSchemeName",
              value.colorSchemeName,
            );
          break;
        case "characterOrder":
          if (value.characterOrder !== undefined)
            await storage.setting.set(
              "characterOrder",
              value.characterOrder,
            );
          break;
        default:
          await storage.pluginCustomStorage.set(key, value[key]);
      }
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
  const view: PluginDatabase = { ...(await loadPluginCustomStorageMap(sql)) };
  for (const key of allowedDbKeys) {
    if (key === "characters" || key === "modules" || key === "plugins") {
      continue;
    }
    Object.assign(view, { [key]: await readDatabaseKey(key, sql) });
  }
  return view;
}
