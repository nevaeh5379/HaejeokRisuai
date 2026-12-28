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
  chatFieldsBase,
  moduleFieldsBase,
  presetFieldsBase,
  characterFieldsBase,
} from "@risuai/drivers/common/projectionBases";
import { SettingBatchReader } from "src/api/rpc/settingBatchReader";
import { SqlReadCache } from "./sqlReadCache";
import { TypedRecordFieldCache } from "./typedRecordFieldCache";
import { onStorageChanged } from "./storageEvents.svelte";

type CachedFieldMap = JsonObject;

/**
 * Storage root domains whose reads are cached by `StorageReadCacheContext`.
 * When wrapping an `RpcSqlStorage`, these domains are marked externally cached
 * so the RPC client does not retain a duplicate copy in memory.
 * `StorageReadCacheContext`가 읽기를 캐시하는 저장소 루트 도메인 집합.
 * `RpcSqlStorage`를 감쌀 때 이 도메인들을 외부 캐시 대상으로 지정하여 RPC
 * 클라이언트가 메모리에 중복 사본을 보관하지 않도록 함.
 */
export const STORAGE_READ_CACHED_DOMAINS: ReadonlySet<string> = new Set([
  "setting",
  "preset",
  "persona",
  "character",
  "chat",
  "module",
]);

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
  private readonly presetFieldCache: TypedRecordFieldCache<PresetFields>;
  private readonly characterFieldCache: TypedRecordFieldCache<CharacterFields>;
  private readonly chatFieldCache: TypedRecordFieldCache<ChatFields>;
  private readonly presetActiveCache = new SqlReadCache<string, string | null>({
    maxEntries: 1,
  });
  private readonly personaActiveCache = new SqlReadCache<string, string | null>({
    maxEntries: 1,
  });
  private readonly personaReadCache = new SqlReadCache<string, PersonaFields>({
    maxEntries: 8,
  });
  private readonly characterCountCache = new SqlReadCache<string, number>({
    maxEntries: 1,
  });
  private readonly characterListCache = new SqlReadCache<
    string,
    SqlCharacterListItem[]
  >({ maxEntries: 8 });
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
    this.presetFieldCache = new TypedRecordFieldCache<PresetFields>({
      maxEntries: 8,
      createBase: presetFieldsBase,
      loadFields: (id, keys) => this.source.preset.read(id, ...keys),
    });
    this.characterFieldCache = new TypedRecordFieldCache<CharacterFields>({
      maxEntries: 32,
      createBase: characterFieldsBase,
      loadFields: (id, keys) => this.source.character.read(id, ...keys),
    });
    this.chatFieldCache = new TypedRecordFieldCache<ChatFields>({
      maxEntries: 32,
      createBase: chatFieldsBase,
      loadFields: (id, keys) => this.source.chat.read(id, ...keys),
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
        this.presetFieldCache.clear();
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
      onStorageChanged("character", (changedKey) => {
        if (changedKey === "lastInteraction") {
          this.characterListCache.clear();
          this.characterFieldCache.removeField("lastInteraction");
          return;
        }
        this.characterFieldCache.clear();
        this.characterCountCache.clear();
        this.characterListCache.clear();
      }),
      onStorageChanged("chat", () => {
        this.chatFieldCache.clear();
        this.chatCountCache.clear();
        this.chatListCache.clear();
      }),
      onStorageChanged("branch", () => {
        this.chatFieldCache.clear();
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
    this.presetFieldCache.clear();
    this.characterFieldCache.clear();
    this.chatFieldCache.clear();
    this.presetActiveCache.clear();
    this.personaActiveCache.clear();
    this.personaReadCache.clear();
    this.characterCountCache.clear();
    this.characterListCache.clear();
    this.chatCountCache.clear();
    this.chatListCache.clear();
    this.moduleReadCache.clear();
    this.moduleReadManyCache.clear();
    this.moduleListCache.clear();
    this.moduleCountCache.clear();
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
          this.readPreset(id, ...keys),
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
      ) => this.readPreset(id, ...keys),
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

  private readPreset<K extends keyof PresetFields>(
    id: string,
    ...keys: [K, ...K[]]
  ): Promise<Pick<PresetFields, K>> {
    return this.presetFieldCache.read(id, keys);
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
          this.readCharacter(id, ...keys),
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
      ) => this.readCharacter(id, ...keys),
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

  private readCharacter<K extends keyof CharacterFields>(
    id: string,
    ...keys: [K, ...K[]]
  ): Promise<Pick<CharacterFields, K>> {
    return this.characterFieldCache.read(id, keys);
  }

  private wrapChat(chat: ISqlStorage["chat"]): ISqlStorage["chat"] {
    const wrapRef = (id: string): Chat =>
      new Chat(
        id,
        <K extends keyof ChatFields>(...keys: [K, ...K[]]) =>
          this.readChat(id, ...keys),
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
        this.readChat(id, ...keys),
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

  private readChat<K extends keyof ChatFields>(
    id: string,
    ...keys: [K, ...K[]]
  ): Promise<Pick<ChatFields, K>> {
    return this.chatFieldCache.read(id, keys);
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
