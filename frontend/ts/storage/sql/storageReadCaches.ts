import type {
  ISqlStorage,
  SqlCharacterListItem,
  SqlChatListItem,
} from "@risuai/storage-core/sqlStorage";
import type { JsonObject } from "@risuai/protocol/json.ts";
import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { PersonaFields } from "@risuai/protocol/domain/persona.ts";
import type { ModuleFields } from "@risuai/protocol/domain/module.ts";
import type { PluginStorageValue } from "@risuai/protocol/domain/pluginTypes.ts";
import { Preset } from "@risuai/protocol/domain/preset.ts";
import { Character } from "@risuai/protocol/domain/character.ts";
import { Chat } from "@risuai/protocol/domain/chat.ts";
import { Persona } from "@risuai/protocol/domain/persona.ts";
import { Module } from "@risuai/protocol/domain/module.ts";
import { parseKnownSettingKeys } from "@risuai/drivers/common/settingKeys";
import {
  projectFields,
  withProperty,
} from "@risuai/drivers/common/fieldProjection";
import {
  characterFieldsBase,
  chatFieldsBase,
  moduleFieldsBase,
  presetFieldsBase,
} from "@risuai/drivers/common/projectionBases";
import { SettingBatchReader } from "src/api/rpc/settingBatchReader";
import { SqlReadCache } from "./sqlReadCache";
import { onStorageChanged } from "./storageEvents.svelte";

type CachedFieldMap = JsonObject;

const MAX_CACHED_PLUGIN_STORAGE_CHARS = 32 * 1024;

/**
 * Checks whether a plugin custom storage value is lightweight enough to keep
 * in the bounded read cache on 4GB Android devices.
 * 4GB 안드로이드 기기에서 제한된 읽기 캐시에 보관할 만큼 경량인 플러그인
 * 사용자 정의 저장소 값인지 확인함.
 *
 * @param value - Value loaded from `pluginCustomStorage.get`. 조회된 플러그인 저장소 값.
 * @returns True when the value should be cached. 캐시해도 안전하면 true.
 */
/**
 * Estimates the byte cost of a single primitive or binary leaf without
 * serializing the whole value.
 * 전체 값을 직렬화하지 않고 단일 원시 값 또는 바이너리 리프의 바이트 크기를 추정함.
 *
 * @param value - Candidate leaf value. 후보 리프 값.
 * @returns Estimated size in bytes, or null when `value` is a container object.
 * 추정 바이트 크기, 컨테이너 객체이면 null.
 */
function measureLeafSize(value: unknown): number | null {
  if (
    value === undefined ||
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return 8;
  }
  if (typeof value === "string") return value.length;
  if (value instanceof ArrayBuffer) return value.byteLength;
  if (ArrayBuffer.isView(value)) return value.byteLength;
  return null;
}

/**
 * Pushes child values of an array or plain object onto the traversal stack
 * and returns the structural overhead added by this container.
 * 배열 또는 일반 객체의 하위 값을 순회 스택에 추가하고 이 컨테이너가 더하는
 * 구조 오버헤드를 반환함.
 *
 * @param container - Array or plain object container. 배열 또는 일반 객체 컨테이너.
 * @param stack - Explicit traversal stack. 명시적 순회 스택.
 * @returns Estimated structural byte overhead. 추정 구조 바이트 오버헤드.
 */
function enqueueContainerChildren(
  container: object,
  stack: Array<PluginStorageValue | undefined>,
): number {
  if (Array.isArray(container)) {
    for (let i = container.length - 1; i >= 0; i -= 1) {
      stack.push(container[i]);
    }
    return container.length * 2 + 2;
  }
  let overhead = 2;
  for (const [key, child] of Object.entries(container)) {
    overhead += key.length + 4;
    stack.push(child);
  }
  return overhead;
}

/**
 * Computes one traversal step for the bounded plugin storage size estimator.
 * 상한 기반 플러그인 저장소 크기 추정기의 단일 순회 단계를 계산함.
 *
 * @param current - Popped candidate value. 꺼낸 후보 값.
 * @param visited - Seen object references for cycle detection. 순환 참조 감지용 방문 집합.
 * @param stack - Explicit traversal stack. 명시적 순회 스택.
 * @returns Byte increment for this step, or null to reject caching. 이 단계의 바이트 증가량, 캐시 불가 시 null.
 */
function measureTraversalStep(
  current: PluginStorageValue | undefined,
  visited: Set<object>,
  stack: Array<PluginStorageValue | undefined>,
): number | null {
  const leafSize = measureLeafSize(current);
  if (leafSize !== null) return leafSize;
  if (typeof current !== "object" || current === null || visited.has(current)) {
    return null;
  }
  visited.add(current);
  return enqueueContainerChildren(current, stack);
}

/**
 * Checks whether a plugin custom storage value fits within the cache size cap
 * using a short-circuiting iterative estimator that stops immediately once
 * `MAX_CACHED_PLUGIN_STORAGE_CHARS` is exceeded (avoiding full `JSON.stringify`
 * allocations on multi-megabyte payloads on 4GB Android devices).
 * `MAX_CACHED_PLUGIN_STORAGE_CHARS`를 초과하는 즉시 중단하는 단락 반복 추정기를
 * 사용해 플러그인 사용자 저장소 값이 캐시 크기 상한 이내인지 확인함
 * (4GB Android 기기에서 수 MB 페이로드의 전체 `JSON.stringify` 할당을 방지함).
 *
 * @param value - Candidate value to cache. 캐시 후보 값.
 * @returns True when the value should be cached. 캐시해도 안전하면 true.
 */
function shouldCachePluginStorageValue(
  value: PluginStorageValue | undefined,
): boolean {
  const leafSize = measureLeafSize(value);
  if (leafSize !== null) return leafSize <= MAX_CACHED_PLUGIN_STORAGE_CHARS;

  const stack: Array<PluginStorageValue | undefined> = [value];
  const visited = new Set<object>();
  let total = 0;

  while (stack.length > 0) {
    const stepSize = measureTraversalStep(stack.pop(), visited, stack);
    if (stepSize === null) return false;
    total += stepSize;
    if (total > MAX_CACHED_PLUGIN_STORAGE_CHARS) return false;
  }
  return true;
}

/**
 * Clones cached object/array plugin storage values so caller mutations cannot
 * corrupt cached entries.
 * 호출자의 변이가 캐시 항목을 오염시키지 않도록 객체/배열 플러그인 저장소 값을 복제함.
 *
 * @param value - Cached plugin storage value. 캐시된 플러그인 저장소 값.
 * @returns Isolated value safe for callers to mutate. 호출자가 안전하게 사용할 수 있는 값.
 */
function clonePluginStorageValue(
  value: PluginStorageValue | undefined,
): PluginStorageValue | undefined {
  if (value === null || typeof value !== "object") return value;
  return structuredClone(value);
}

/**
 * Converts a projected record into a plain key/value field map for caching.
 * 캐싱을 위해 투영된 레코드를 일반 키/값 필드 맵으로 변환함.
 *
 * @param value - Projected record value. 투영된 레코드 값.
 * @returns Field map preserving own properties. 자체 속성을 유지한 필드 맵.
 */
function toFieldMap(value: object): JsonObject {
  let fields: JsonObject = {};
  for (const [key, field] of Object.entries(value)) {
    fields = withProperty(fields, key, field);
  }
  return fields;
}

/**
 * Builds a stable cache key for a record field projection.
 * 레코드 필드 투영용 안정적인 캐시 키를 생성함.
 *
 * @param id - Record identifier. 레코드 식별자.
 * @param keys - Requested field keys. 요청된 필드 키 목록.
 * @returns Canonical cache key. 정규화된 캐시 키.
 */
function fieldsCacheKey(id: string, keys: readonly PropertyKey[]): string {
  const uniqueKeys = [...new Set(keys.map(String))].sort();
  return `${id}\u0000${uniqueKeys.join("\u0000")}`;
}

/**
 * Rebuilds a typed projection from cached fields and its protocol base.
 * 캐시된 필드와 프로토콜 기준 객체로 타입이 지정된 투영 결과를 재구성함.
 *
 * @param base - Protocol projection base. 프로토콜 투영 기준 객체.
 * @param keys - Requested field keys. 요청된 필드 키 목록.
 * @param fields - Cached field values. 캐시된 필드 값.
 * @returns Projected record with cached values applied. 캐시된 값을 적용한 투영 레코드.
 */
function projectCachedFields<T extends object, K extends keyof T>(
  base: T,
  keys: readonly K[],
  fields: CachedFieldMap,
): Pick<T, K> {
  let full = base;
  for (const key of keys) {
    const name = String(key);
    if (Object.hasOwn(fields, name)) {
      full = withProperty(full, name, fields[name]);
    }
  }
  return projectFields(full, keys);
}

/**
 * Shared read cache wrapper for an initialized SQL storage instance.
 * 초기화된 SQL 저장소 인스턴스용 공유 읽기 캐시 래퍼.
 */
class StorageReadCacheContext {
  private readonly source: ISqlStorage;
  private readonly settingReader: SettingBatchReader;
  private readonly presetActiveCache = new SqlReadCache<string, string | null>({
    maxEntries: 1,
  });
  private readonly presetReadCache = new SqlReadCache<string, CachedFieldMap>({
    maxEntries: 8,
  });
  private readonly personaActiveCache = new SqlReadCache<string, string | null>({
    maxEntries: 1,
  });
  private readonly personaReadCache = new SqlReadCache<string, PersonaFields>({
    maxEntries: 8,
  });
  private readonly characterReadCache = new SqlReadCache<string, CachedFieldMap>({
    maxEntries: 32,
  });
  private readonly characterCountCache = new SqlReadCache<string, number>({
    maxEntries: 1,
  });
  private readonly characterListCache = new SqlReadCache<
    string,
    SqlCharacterListItem[]
  >({ maxEntries: 8 });
  private readonly chatReadCache = new SqlReadCache<string, CachedFieldMap>({
    maxEntries: 32,
  });
  private readonly chatCountCache = new SqlReadCache<string, number>({
    maxEntries: 8,
  });
  private readonly chatListCache = new SqlReadCache<string, SqlChatListItem[]>({
    maxEntries: 8,
  });
  private readonly moduleReadCache = new SqlReadCache<string, ModuleFields>({
    maxEntries: 8,
  });
  private readonly moduleReadManyCache = new SqlReadCache<string, ModuleFields[]>({
    maxEntries: 8,
  });
  private readonly moduleListCache = new SqlReadCache<string, CachedFieldMap[]>({
    maxEntries: 8,
  });
  private readonly moduleCountCache = new SqlReadCache<string, number>({
    maxEntries: 1,
  });
  private readonly pluginStorageValueCache = new SqlReadCache<
    string,
    PluginStorageValue | undefined
  >({ maxEntries: 64 });
  private readonly pluginStorageCountCache = new SqlReadCache<string, number>({
    maxEntries: 1,
  });
  private readonly unsubscribers: Array<() => void> = [];

  /**
   * Creates the read cache context bound to a mutation-wrapped storage instance.
   * 변경 추적 래퍼가 적용된 저장소 인스턴스에 연결된 읽기 캐시 컨텍스트를 생성함.
   *
   * @param source - Mutation-wrapped SQL storage. 변경 추적 래퍼가 적용된 SQL 저장소.
   */
  constructor(source: ISqlStorage) {
    this.source = source;
    this.settingReader = new SettingBatchReader(async (keys) => {
      const knownKeys = parseKnownSettingKeys(keys);
      if (knownKeys.length === 0) return {};
      const values = await this.source.setting.getMany(knownKeys);
      let result: JsonObject = {};
      for (const [key, value] of Object.entries(values)) {
        result = withProperty(result, key, value);
      }
      return result;
    });
    this.subscribeInvalidation();
  }

  /**
   * Subscribes cache invalidation to storage mutation events.
   * 저장소 변경 이벤트에 캐시 무효화를 구독함.
   */
  private subscribeInvalidation(): void {
    this.unsubscribers.push(
      onStorageChanged("setting", (changedKey) => {
        this.invalidateSettingKey(changedKey);
      }),
      onStorageChanged("preset", () => {
        this.presetActiveCache.clear();
        this.presetReadCache.clear();
        this.settingReader.forget("activeBotPresetId");
      }),
      onStorageChanged("persona", () => {
        this.personaActiveCache.clear();
        this.personaReadCache.clear();
        this.settingReader.forget("activePersonaId");
        this.settingReader.forget("selectedPersona");
      }),
      ...this.subscribeRecordInvalidation(),
    );
  }

  /**
   * Invalidates setting-backed caches for one changed key or all keys.
   * 변경된 하나의 키 또는 모든 키에 대해 설정 기반 캐시를 무효화함.
   *
   * @param changedKey - Changed setting key, or undefined for all keys. 변경된 설정 키 또는 전체 키 시 undefined.
   */
  private invalidateSettingKey(changedKey?: string): void {
    if (!changedKey) {
      this.settingReader.clearAll();
      this.presetActiveCache.clear();
      this.personaActiveCache.clear();
      this.personaReadCache.clear();
      return;
    }
    this.settingReader.forget(changedKey);
    if (changedKey === "activeBotPresetId") {
      this.presetActiveCache.clear();
    }
    if (
      changedKey === "activePersonaId" ||
      changedKey === "selectedPersona" ||
      changedKey === "personas"
    ) {
      this.personaActiveCache.clear();
      this.personaReadCache.clear();
    }
  }

  /**
   * Creates invalidation subscriptions for record and content domains.
   * 레코드 및 콘텐츠 도메인용 무효화 구독을 생성함.
   *
   * @returns Unsubscribe callbacks. 구독 해제 콜백 목록.
   */
  private subscribeRecordInvalidation(): Array<() => void> {
    return [
      onStorageChanged("character", () => {
        this.characterReadCache.clear();
        this.characterCountCache.clear();
        this.characterListCache.clear();
      }),
      onStorageChanged("chat", () => {
        this.chatReadCache.clear();
        this.chatCountCache.clear();
        this.chatListCache.clear();
      }),
      onStorageChanged("branch", () => {
        this.chatReadCache.clear();
        this.chatListCache.clear();
      }),
      onStorageChanged("message", () => {
        this.chatListCache.clear();
      }),
      onStorageChanged("module", () => {
        this.moduleReadCache.clear();
        this.moduleReadManyCache.clear();
        this.moduleListCache.clear();
        this.moduleCountCache.clear();
        this.settingReader.clearAll();
      }),
      onStorageChanged("prompt", () => {
        this.settingReader.clearAll();
      }),
      onStorageChanged("plugin", () => {
        this.settingReader.clearAll();
      }),
      onStorageChanged("pluginCustomStorage", () => {
        this.pluginStorageValueCache.clear();
        this.pluginStorageCountCache.clear();
      }),
    ];
  }

  /**
   * Releases cache entries and storage event subscriptions.
   * 캐시 항목과 저장소 이벤트 구독을 해제함.
   */
  dispose(): void {
    for (const unsubscribe of this.unsubscribers) unsubscribe();
    this.unsubscribers.length = 0;
    this.settingReader.clearAll();
    this.presetActiveCache.clear();
    this.presetReadCache.clear();
    this.personaActiveCache.clear();
    this.personaReadCache.clear();
    this.characterReadCache.clear();
    this.characterCountCache.clear();
    this.characterListCache.clear();
    this.chatReadCache.clear();
    this.chatCountCache.clear();
    this.chatListCache.clear();
    this.moduleReadCache.clear();
    this.moduleReadManyCache.clear();
    this.moduleListCache.clear();
    this.moduleCountCache.clear();
    this.pluginStorageValueCache.clear();
    this.pluginStorageCountCache.clear();
  }

  /**
   * Wraps storage domains with shared read caches while preserving mutations.
   * 변경 기능을 유지하면서 저장소 도메인을 공유 읽기 캐시로 감쌈.
   *
   * @param storage - Mutation-wrapped SQL storage. 변경 추적이 적용된 SQL 저장소.
   * @returns Storage with cached reads. 읽기 캐시가 적용된 저장소.
   */
  wrap(storage: ISqlStorage): ISqlStorage {
    return {
      ...storage,
      setting: {
        ...storage.setting,
        get: <K extends keyof SettingFields>(
          key: K,
        ): Promise<SettingFields[K] | undefined> => this.readSetting(key),
        getMany: <K extends keyof SettingFields>(
          keys: readonly K[],
        ): Promise<Partial<Pick<SettingFields, K>>> =>
          this.settingReader.readBatched(keys),
      },
      preset: this.wrapPreset(storage.preset),
      persona: this.wrapPersona(storage.persona),
      character: this.wrapCharacter(storage.character),
      chat: this.wrapChat(storage.chat),
      module: this.wrapModule(storage.module),
      pluginCustomStorage: this.wrapPluginCustomStorage(
        storage.pluginCustomStorage,
      ),
    };
  }

  private wrapPluginCustomStorage(
    pluginCustomStorage: ISqlStorage["pluginCustomStorage"],
  ): ISqlStorage["pluginCustomStorage"] {
    return {
      ...pluginCustomStorage,
      get: async (key) => {
        const cached = await this.pluginStorageValueCache.get(key, {
          tags: [`pluginCustomStorage:${key}`],
          load: () => pluginCustomStorage.get(key),
          shouldCache: shouldCachePluginStorageValue,
        });
        return clonePluginStorageValue(cached);
      },
      count: () =>
        this.pluginStorageCountCache.get("count", {
          tags: ["pluginCustomStorage:count"],
          load: () => pluginCustomStorage.count(),
        }),
    };
  }

  private async readSetting<K extends keyof SettingFields>(
    key: K,
  ): Promise<SettingFields[K] | undefined> {
    const values = await this.settingReader.readBatched([key]);
    return values[key];
  }

  private wrapPreset(preset: ISqlStorage["preset"]): ISqlStorage["preset"] {
    const wrapRef = (id: string): Preset =>
      new Preset(
        id,
        <K extends keyof PresetFields>(...keys: [K, ...K[]]) =>
          this.readPreset(preset, id, ...keys),
        (patch) => preset.update(id, patch),
      );
    return {
      ...preset,
      ref: wrapRef,
      load: async (id) => {
        await preset.load(id);
        return wrapRef(id);
      },
      read: <K extends keyof PresetFields>(
        id: string,
        ...keys: [K, ...K[]]
      ) => this.readPreset(preset, id, ...keys),
      active: {
        get: async () => {
          const activeId = await this.presetActiveCache.get("active", {
            tags: ["preset:active"],
            load: async () => (await preset.active.get())?.id ?? null,
          });
          return activeId ? wrapRef(activeId) : null;
        },
        set: (id) => preset.active.set(id),
      },
      create: async (name) => {
        const created = await preset.create(name);
        return wrapRef(created.id);
      },
    };
  }

  private async readPreset<K extends keyof PresetFields>(
    preset: ISqlStorage["preset"],
    id: string,
    ...keys: [K, ...K[]]
  ): Promise<Pick<PresetFields, K>> {
    const cacheKey = fieldsCacheKey(id, keys);
    const fields = await this.presetReadCache.get(cacheKey, {
      tags: [`preset:${id}`],
      load: async () => toFieldMap(await preset.read(id, ...keys)),
    });
    return projectCachedFields(presetFieldsBase(), keys, fields);
  }

  private wrapPersona(persona: ISqlStorage["persona"]): ISqlStorage["persona"] {
    const wrapRef = (id: string): Persona =>
      new Persona(
        id,
        () => this.readPersona(persona, id),
        (patch) => persona.update(id, patch),
      );
    return {
      ...persona,
      ref: wrapRef,
      load: async (id) => {
        await persona.load(id);
        return wrapRef(id);
      },
      read: (id) => this.readPersona(persona, id),
      active: {
        get: async () => {
          const activeId = await this.personaActiveCache.get("active", {
            tags: ["persona:active"],
            load: async () => (await persona.active.get())?.id ?? null,
          });
          return activeId ? wrapRef(activeId) : null;
        },
        set: (id) => persona.active.set(id),
      },
      create: async (name) => {
        const created = await persona.create(name);
        return wrapRef(created.id);
      },
    };
  }

  private async readPersona(
    persona: ISqlStorage["persona"],
    id: string,
  ): Promise<PersonaFields> {
    const value = await this.personaReadCache.get(id, {
      tags: [`persona:${id}`],
      load: () => persona.read(id),
    });
    return { ...value };
  }

  private wrapCharacter(
    character: ISqlStorage["character"],
  ): ISqlStorage["character"] {
    const wrapRef = (id: string): Character =>
      new Character(
        id,
        <K extends keyof CharacterFields>(...keys: [K, ...K[]]) =>
          this.readCharacter(character, id, ...keys),
        (patch) => character.update(id, patch),
      );
    return {
      ...character,
      ref: wrapRef,
      load: async (id) => {
        await character.load(id);
        return wrapRef(id);
      },
      create: async (name, chaId) => {
        const created = await character.create(name, chaId);
        return wrapRef(created.id);
      },
      read: <K extends keyof CharacterFields>(
        id: string,
        ...keys: [K, ...K[]]
      ) => this.readCharacter(character, id, ...keys),
      count: () =>
        this.characterCountCache.get("count", {
          tags: ["character:count"],
          load: () => character.count(),
        }),
      list: async (options) => {
        const cacheKey = `${options.offset}:${options.limit}`;
        const rows = await this.characterListCache.get(cacheKey, {
          tags: ["character:list"],
          load: () => character.list(options),
        });
        return [...rows];
      },
    };
  }

  private async readCharacter<K extends keyof CharacterFields>(
    character: ISqlStorage["character"],
    id: string,
    ...keys: [K, ...K[]]
  ): Promise<Pick<CharacterFields, K>> {
    const cacheKey = fieldsCacheKey(id, keys);
    const fields = await this.characterReadCache.get(cacheKey, {
      tags: [`character:${id}`],
      load: async () => toFieldMap(await character.read(id, ...keys)),
    });
    return projectCachedFields(characterFieldsBase(), keys, fields);
  }

  private wrapChat(chat: ISqlStorage["chat"]): ISqlStorage["chat"] {
    const wrapRef = (id: string): Chat =>
      new Chat(
        id,
        <K extends keyof ChatFields>(...keys: [K, ...K[]]) =>
          this.readChat(chat, id, ...keys),
        (patch) => chat.update(id, patch),
      );
    return {
      ...chat,
      ref: wrapRef,
      load: async (id) => {
        await chat.load(id);
        return wrapRef(id);
      },
      create: async (characterId, name, position) => {
        const created = await chat.create(characterId, name, position);
        return wrapRef(created.id);
      },
      read: <K extends keyof ChatFields>(id: string, ...keys: [K, ...K[]]) =>
        this.readChat(chat, id, ...keys),
      count: (characterId) =>
        this.chatCountCache.get(characterId, {
          tags: [`chat:count:${characterId}`],
          load: () => chat.count(characterId),
        }),
      list: async (characterId, options) => {
        const cacheKey = `${characterId}\u0000${options?.offset ?? ""}\u0000${options?.limit ?? ""}`;
        const rows = await this.chatListCache.get(cacheKey, {
          tags: [`chat:list:${characterId}`],
          load: () => chat.list(characterId, options),
        });
        return [...rows];
      },
    };
  }

  private async readChat<K extends keyof ChatFields>(
    chat: ISqlStorage["chat"],
    id: string,
    ...keys: [K, ...K[]]
  ): Promise<Pick<ChatFields, K>> {
    const cacheKey = fieldsCacheKey(id, keys);
    const fields = await this.chatReadCache.get(cacheKey, {
      tags: [`chat:${id}`],
      load: async () => toFieldMap(await chat.read(id, ...keys)),
    });
    return projectCachedFields(chatFieldsBase(), keys, fields);
  }

  private wrapModule(module: ISqlStorage["module"]): ISqlStorage["module"] {
    const wrapRef = (id: string): Module =>
      new Module(
        id,
        () => this.readModule(module, id),
        (patch) => module.update(id, patch),
      );
    return {
      ...module,
      ref: wrapRef,
      load: async (id) => {
        await module.load(id);
        return wrapRef(id);
      },
      create: async (name) => {
        const created = await module.create(name);
        return wrapRef(created.id);
      },
      read: (id) => this.readModule(module, id),
      readMany: (ids) => this.readManyModules(module, ids),
      count: () =>
        this.moduleCountCache.get("count", {
          tags: ["module:count"],
          load: () => module.count(),
        }),
      list: async (options, ...keys) => {
        const cacheKey = `list:${options.offset}:${options.limit}:${fieldsCacheKey("", keys)}`;
        const rows = await this.moduleListCache.get(cacheKey, {
          tags: ["module:list"],
          load: async () => {
            const listed = await module.list(options, ...keys);
            return listed.map((row) => toFieldMap(row));
          },
        });
        const projectKeys: Array<keyof ModuleFields> = [
          "id",
          "position",
          ...keys,
        ];
        return rows.map((row) =>
          projectCachedFields(moduleFieldsBase(), projectKeys, row),
        );
      },
    };
  }

  private async readModule(
    module: ISqlStorage["module"],
    id: string,
  ): Promise<ModuleFields> {
    const value = await this.moduleReadCache.get(id, {
      tags: [`module:${id}`],
      load: () => module.read(id),
    });
    return { ...value };
  }

  private async readManyModules(
    module: ISqlStorage["module"],
    ids: readonly string[],
  ): Promise<ModuleFields[]> {
    const cacheKey = ids.join("\u0000");
    const rows = await this.moduleReadManyCache.get(cacheKey, {
      tags: ["module:readMany"],
      load: () => module.readMany(ids),
    });
    return rows.map((row) => ({ ...row }));
  }
}

let activeDispose: (() => void) | null = null;

/**
 * Wraps storage read methods with shared caches and invalidates them on storage events.
 * 저장소 읽기 메서드를 공유 캐시로 감싸고 저장소 이벤트 시 무효화함.
 *
 * @param storage - Mutation-wrapped SQL storage instance. 변경 추적이 적용된 SQL 저장소 인스턴스.
 * @returns Cached storage facade. 읽기 캐시가 적용된 저장소 파사드.
 */
export function wrapWithStorageReadCaches(storage: ISqlStorage): ISqlStorage {
  activeDispose?.();
  const context = new StorageReadCacheContext(storage);
  activeDispose = () => context.dispose();
  return context.wrap(storage);
}

/**
 * Releases the active read cache subscriptions and entries.
 * 활성 읽기 캐시 구독과 항목을 해제함.
 */
export function releaseStorageReadCaches(): void {
  activeDispose?.();
  activeDispose = null;
}
