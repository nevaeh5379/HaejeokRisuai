import {
  allowedDbKeys,
  isPluginDatabaseKey,
  type PluginDatabase,
  type PluginDatabaseFields,
  type PluginDatabaseKey,
} from "./databaseTypes";
import { get } from "svelte/store";
import { v4 } from "uuid";
import {
  activeCharacterState,
  characterListState,
} from "src/ts/storage/sql/activeCharacter.svelte";
import {
  loadAllCharacterSnapshots,
  loadAllPluginSnapshots,
  loadCharacterSnapshot,
  loadChatSnapshot,
  saveAllCharacterSnapshots,
  saveCharacterSnapshot,
  saveChatSnapshot,
} from "../../legacyStorageBridge";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import {
  ensureModulesLoaded,
  moduleState,
  setEnabledModules,
  upsertModules,
} from "src/ts/storage/sql/moduleStorage.svelte";
import { activePersonaState } from "src/ts/storage/sql/activePersona.svelte";
import { changeUserPersona } from "src/ts/persona";
import { appSettings, clearPluginCustomStorage, getPluginCustomStorageKeys, hasPluginCustomStorageKey, loadPluginCustomStorageKey, removePluginCustomStorageKey, setPluginCustomStorageKey, setSetting } from "src/ts/storage/sql/settingsStorage.svelte";
import {
  activePreset,
  setActivePresetSetting,
} from "src/ts/storage/sql/presetStorage.svelte";
import { selectedCharID } from "src/ts/stores.svelte";
import type { RisuPlugin } from "@risuai/protocol/domain/legacy/plugin.ts";
import type { RisuModule } from "@risuai/protocol/domain/legacy/module.ts";
import type { ModuleFields } from "@risuai/protocol/domain/module.ts";
import type { Chat } from "@risuai/protocol/domain/legacy/chat.ts";
import type {
  PluginMetadata,
  PluginScript,
  PluginStorageValue,
} from "@risuai/protocol/domain/pluginTypes.ts";
import {
  toLegacyCharacterSnapshot,
  toLegacyChatSnapshot,
  toLegacyModule,
  toLegacyPersona,
  toLegacyPlugin,
  fromLegacyCharacter,
  fromLegacyChat,
  fromLegacyModule,
  fromLegacyPersona,
  type LegacyCharacter,
  type CharacterSnapshot,
} from "../../legacyObjects";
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

type SnapshotTarget = number | string;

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
  const characterId =
    typeof character === "string"
      ? character
      : characterListState.items[character]?.chaId;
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
  return await loadAllCharacterSnapshots();
}
export async function savePluginCharacters(
  values: LegacyCharacter[],
): Promise<void> {
  logger.debug("saving plugin characters: {count}", {
    count: values.length,
  });
  const existing = await loadAllCharacterSnapshots();
  const byId = new Map(existing.map((c) => [c.chaId, c]));
  const result: CharacterSnapshot[] = values.map((value) =>
    fromLegacyCharacter(value, byId.get(value.chaId)),
  );
  await saveAllCharacterSnapshots(result);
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
const PLUGIN_MODULE_KEYS = [
  "name",
  "description",
  "lorebook",
  "regex",
  "cjs",
  "trigger",
  "lowLevelAccess",
  "hideIcon",
  "backgroundEmbedding",
  "assets",
  "namespace",
  "customModuleToggle",
  "mcp",
  "icon",
] as const satisfies readonly Exclude<keyof ModuleFields, "id" | "position">[];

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
  const storage = await getSqlStorage();
  const PAGE_SIZE = 50;
  const modules: RisuModule[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const rows = await storage.module.list(
      { offset, limit: PAGE_SIZE },
      ...PLUGIN_MODULE_KEYS,
    );
    if (rows.length === 0) break;
    for (const fields of rows) {
      modules.push(toLegacyModule(fields));
    }
    if (rows.length < PAGE_SIZE) break;
  }
  return modules;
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
  if (removedIds.length > 0) {
    await storage.plugin.deleteMany(removedIds);
  }
  if (metadata.length > 0) {
    await storage.plugin.upsertMany(metadata);
    await storage.plugin.script.upsertMany(scripts);
    await storage.plugin.reorder(metadata.map((m) => m.id));
  }
}

export function getCurrentCharacterIndex(): number {
  logger.debug("getting current character index");
  return get(selectedCharID);
}
export function getCurrentChatIndex(): number {
  logger.debug("getting current chat index");
  return activeCharacterState.activeChatIndex;
}
export async function getPluginCharacter(): Promise<
  LegacyCharacter | undefined
> {
  logger.debug("getting current plugin character");
  return (await loadPluginCharacter(getCurrentCharacterIndex())) ?? undefined;
}
export function setPluginCharacter(value: LegacyCharacter): Promise<void> {
  logger.debug("setting current plugin character");
  return savePluginCharacter(getCurrentCharacterIndex(), value);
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

function readDatabaseKey(
  key: PluginDatabaseKey,
): PluginDatabaseFields[PluginDatabaseKey] | undefined {
  switch (key) {
    case "enabledModules":
      return $state.snapshot(moduleState.enabledModules);
    case "personas":
      return activePersonaState.active
        ? [toLegacyPersona($state.snapshot(activePersonaState.active))]
        : [];
    case "selectedPersona":
      return activePersonaState.active?.position ?? 0;
    case "moduleIntergration":
      return $state.snapshot(activePreset.moduleIntergration);
    case "temperature":
      return $state.snapshot(activePreset.temperature);
    case "maxContext":
      return $state.snapshot(activePreset.maxContext);
    case "maxResponse":
      return $state.snapshot(activePreset.maxResponse);
    case "frequencyPenalty":
      return $state.snapshot(activePreset.frequencyPenalty);
    case "PresensePenalty":
      return $state.snapshot(activePreset.PresensePenalty);
    case "seperateModelsForAxModels":
      return $state.snapshot(activePreset.seperateModelsForAxModels);
    case "seperateModels":
      return $state.snapshot(activePreset.seperateModels);
    case "pluginV2":
      return $state.snapshot(appSettings.pluginV2);
    case "pluginCustomStorage":
      return $state.snapshot(appSettings.pluginCustomStorage);
    case "askRemoval":
      return $state.snapshot(appSettings.askRemoval);
    case "theme":
      return $state.snapshot(appSettings.theme);
    case "textTheme":
      return $state.snapshot(appSettings.textTheme);
    case "lineHeight":
      return $state.snapshot(appSettings.lineHeight);
    case "customCSS":
      return $state.snapshot(appSettings.customCSS);
    case "guiHTML":
      return $state.snapshot(appSettings.guiHTML);
    case "colorSchemeName":
      return $state.snapshot(appSettings.colorSchemeName);
    case "characterOrder":
      return $state.snapshot(appSettings.characterOrder);
    case "modules":
    case "characters":
    case "plugins":
      throw new Error(`Database key requires asynchronous loading: ${key}`);
  }
}

function requireArray(
  value: unknown,
  key: PluginDatabaseKey,
): asserts value is unknown[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`Plugin database ${key} must be an array`);
  }
}

export function getPluginDatabase(
  includeOnly: string[] | "all" = "all",
): DatabaseSnapshotTransfer {
  logger.debug("preparing plugin database snapshot");
  const reader = new Proxy<PluginDatabase>(
    {},
    {
      get: (_target, key) =>
        typeof key === "string" && isPluginDatabaseKey(key)
          ? readDatabaseKey(key)
          : undefined,
    },
  );
  return prepareDatabaseSnapshot(
    reader,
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
  for (const key of Object.keys(value)) {
    switch (key) {
      case "characters": {
        const characters = value.characters;
        requireArray(characters, key);
        await savePluginCharacters(characters);
        break;
      }
      case "modules": {
        const modules = value.modules;
        requireArray(modules, key);
        await ensureModulesLoaded(
          modules
            .map((module) => module?.id)
            .filter((id): id is string => typeof id === "string" && id.length > 0),
        );
        await upsertModules(
          modules.map((module) =>
            fromLegacyModule(
              module,
              $state.snapshot(
                moduleState.list.find((current) => current.id === module.id),
              ),
            ),
          ),
        );
        break;
      }
      case "enabledModules": {
        const modules = value.enabledModules;
        requireArray(modules, key);
        if (!modules.every((id) => typeof id === "string")) {
          throw new TypeError("Module IDs must be strings");
        }
        await setEnabledModules([...modules]);
        break;
      }
      case "plugins": {
        if (lite) break;
        requireArray(value.plugins, key);
        await replacePluginRecords(
          await handlePluginInstallViaPlugin(value.plugins),
        );
        break;
      }
      case "personas": {
        const personas = value.personas;
        requireArray(personas, key);
        const storage = await getSqlStorage();
        const existing = await storage.persona.list(
          { offset: 0, limit: 1000 },
          "name",
          "icon",
          "personaPrompt",
          "note",
          "largePortrait",
          "embeddedModule",
        );
        const existingById = new Map(existing.map((p) => [p.id, p]));
        const keptIds = new Set<string>();
        for (let idx = 0; idx < personas.length; idx++) {
          const legacy = personas[idx];
          const current = legacy.id ? existingById.get(legacy.id) : undefined;
          const converted = fromLegacyPersona(legacy, current);
          if (current) {
            keptIds.add(current.id);
            await storage.persona.update(current.id, {
              name: converted.name,
              icon: converted.icon,
              personaPrompt: converted.personaPrompt,
              note: converted.note,
              largePortrait: converted.largePortrait,
              embeddedModule: converted.embeddedModule,
            });
            if (current.position !== idx) {
              await storage.persona.move(current.id, idx);
            }
          } else {
            const created = await storage.persona.create(converted.name);
            keptIds.add(created.id);
            await created.update({
              icon: converted.icon,
              personaPrompt: converted.personaPrompt,
              note: converted.note,
              largePortrait: converted.largePortrait,
              embeddedModule: converted.embeddedModule,
            });
            await storage.persona.move(created.id, idx);
          }
        }
        for (const item of existing) {
          if (!keptIds.has(item.id)) {
            await storage.persona.delete(item.id);
          }
        }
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
          setActivePresetSetting("moduleIntergration", value.moduleIntergration);
        break;
      case "temperature":
        if (value.temperature !== undefined)
          setActivePresetSetting("temperature", value.temperature);
        break;
      case "maxContext":
        if (value.maxContext !== undefined)
          setActivePresetSetting("maxContext", value.maxContext);
        break;
      case "maxResponse":
        if (value.maxResponse !== undefined)
          setActivePresetSetting("maxResponse", value.maxResponse);
        break;
      case "frequencyPenalty":
        if (value.frequencyPenalty !== undefined)
          setActivePresetSetting("frequencyPenalty", value.frequencyPenalty);
        break;
      case "PresensePenalty":
        if (value.PresensePenalty !== undefined)
          setActivePresetSetting("PresensePenalty", value.PresensePenalty);
        break;
      case "seperateModelsForAxModels":
        if (value.seperateModelsForAxModels !== undefined)
          setActivePresetSetting(
            "seperateModelsForAxModels",
            value.seperateModelsForAxModels,
          );
        break;
      case "seperateModels":
        if (value.seperateModels !== undefined)
          setActivePresetSetting("seperateModels", value.seperateModels);
        break;
      case "pluginV2":
        if (value.pluginV2 !== undefined)
          setSetting("pluginV2", value.pluginV2 as unknown as typeof appSettings.pluginV2);
        break;
      case "pluginCustomStorage":
        if (value.pluginCustomStorage !== undefined)
          setSetting("pluginCustomStorage", value.pluginCustomStorage);
        break;
      case "askRemoval":
        if (value.askRemoval !== undefined)
          setSetting("askRemoval", value.askRemoval);
        break;
      case "theme":
        if (value.theme !== undefined)
          setSetting("theme", value.theme);
        break;
      case "textTheme":
        if (value.textTheme !== undefined)
          setSetting("textTheme", value.textTheme);
        break;
      case "lineHeight":
        if (value.lineHeight !== undefined)
          setSetting("lineHeight", value.lineHeight);
        break;
      case "customCSS":
        if (value.customCSS !== undefined)
          setSetting("customCSS", value.customCSS);
        break;
      case "guiHTML":
        if (value.guiHTML !== undefined)
          setSetting("guiHTML", value.guiHTML);
        break;
      case "colorSchemeName":
        if (value.colorSchemeName !== undefined)
          setSetting("colorSchemeName", value.colorSchemeName);
        break;
      case "characterOrder":
        if (value.characterOrder !== undefined)
          setSetting("characterOrder", value.characterOrder);
        break;
      default:
        setPluginCustomStorageKey(key, value[key]);
    }
  }
}
export const pluginStorage = {
  getItem: async (key: string): Promise<PluginStorageValue> => {
    logger.debug("pluginStorage.getItem: {key}", { key });
    const value = await loadPluginCustomStorageKey(key);
    return value === undefined ? null : $state.snapshot(value);
  },
  setItem: (key: string, value: PluginStorageValue) => {
    logger.debug("pluginStorage.setItem: {key}", { key });
    return setPluginCustomStorageKey(key, value);
  },
  removeItem: (key: string) => {
    logger.debug("pluginStorage.removeItem: {key}", { key });
    return removePluginCustomStorageKey(key);
  },
  clear: () => {
    logger.debug("pluginStorage.clear");
    return clearPluginCustomStorage();
  },
  key: (index: number) => {
    logger.debug("pluginStorage.key: {index}", { index });
    return getPluginCustomStorageKeys()[index] ?? null;
  },
  keys: () => {
    logger.debug("pluginStorage.keys");
    return getPluginCustomStorageKeys();
  },
  length: () => {
    logger.debug("pluginStorage.length");
    return getPluginCustomStorageKeys().length;
  },
};

export function getPluginDatabaseView(): PluginDatabase {
  const read = (key: string): PluginStorageValue =>
    isPluginDatabaseKey(key)
      ? readDatabaseKey(key)
      : $state.snapshot(appSettings.pluginCustomStorage?.[key]);
  const has = (key: string): boolean =>
    isPluginDatabaseKey(key) || hasPluginCustomStorageKey(key);
  return new Proxy<PluginDatabase>(
    {},
    {
      get: (_target, key) => (typeof key === "string" ? read(key) : undefined),
      set: (_target, key, value: unknown) => {
        if (typeof key !== "string") return false;
        void setPluginDatabase({ [key]: value }).catch((error: unknown) =>
          console.error(`Failed to save plugin database key '${key}'`, error),
        );
        return true;
      },
      ownKeys: () => [
        ...new Set([
          ...allowedDbKeys,
          ...getPluginCustomStorageKeys(),
        ]),
      ],
      has: (_target, key) => typeof key === "string" && has(key),
      getOwnPropertyDescriptor: (_target, key) =>
        typeof key === "string" && has(key)
          ? {
              value: read(key),
              writable: true,
              enumerable: true,
              configurable: true,
            }
          : undefined,
      deleteProperty: (_target, key) => {
        if (typeof key !== "string" || isPluginDatabaseKey(key)) {
          return false;
        }
        removePluginCustomStorageKey(key);
        return true;
      },
    },
  );
}
