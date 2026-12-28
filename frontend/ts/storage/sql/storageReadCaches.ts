import type {
  ISqlStorage,
  SqlCharacterListItem,
  SqlChatListItem,
} from "@risuai/storage-core/sqlStorage";
import type { Message } from "@risuai/protocol/domain/database.ts";
import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { GroupChatFields } from "@risuai/protocol/domain/groupChat.ts";
import type {
  ChatFields,
  ChatUpdate,
  ExactChatUpdate,
} from "@risuai/protocol/domain/chat.ts";
import type { PersonaFields } from "@risuai/protocol/domain/persona.ts";
import type { ModuleFields } from "@risuai/protocol/domain/module.ts";
import type { PromptFields } from "@risuai/protocol/domain/prompt.ts";
import type { PluginStorageValue } from "@risuai/protocol/domain/pluginTypes.ts";
import { Preset } from "@risuai/protocol/domain/preset.ts";
import { Character } from "@risuai/protocol/domain/character.ts";
import { GroupChat } from "@risuai/protocol/domain/groupChat.ts";
import { Chat } from "@risuai/protocol/domain/chat.ts";
import { Persona } from "@risuai/protocol/domain/persona.ts";
import { Module } from "@risuai/protocol/domain/module.ts";
import {
  projectFields,
  withProperty,
} from "@risuai/drivers/common/fieldProjection";
import {
  characterFieldsBase,
  chatFieldsBase,
  groupChatFieldsBase,
  moduleFieldsBase,
  presetFieldsBase,
} from "@risuai/drivers/common/projectionBases";
import {
  HEAVY_SETTING_KEYS,
  SETTING_BATCH_CHUNK_SIZE,
} from "src/api/rpc/wireProtocol";
import {
  DBCache,
  type DBCacheFieldPatch,
  type DBCacheFields,
  type DBCacheView,
} from "./dbCache";
import { onStorageChanged } from "./storageEvents.svelte";

interface CachedPluginStorageEntry {
  readonly value: PluginStorageValue | undefined;
  readonly cacheable: boolean;
}

const DB_CACHE_MAX_ENTRIES = 512;
const MAX_CACHED_MESSAGE_LISTS = 2;
const MAX_CACHED_PLUGIN_STORAGE_BYTES = 32 * 1024;
const MAX_CACHED_PLUGIN_STORAGE_DEPTH = 128;

interface PluginStorageTraversalFrame {
  readonly value: PluginStorageValue | undefined;
  readonly depth: number;
}

/**
 * Counts UTF-8 byte length of `text`, stopping immediately once `maxBytes` is
 * exceeded without allocating an encoded buffer.
 * 인코딩 버퍼를 할당하지 않고 `text`의 UTF-8 바이트 길이를 세며 `maxBytes`를
 * 초과하는 즉시 중단함.
 *
 * @param text - String to measure. 측정할 문자열.
 * @param maxBytes - Maximum allowed byte count. 허용되는 최대 바이트 수.
 * @returns UTF-8 byte length, or null when `maxBytes` is exceeded.
 * UTF-8 바이트 길이, `maxBytes` 초과 시 null.
 */
function measureStringBytes(text: string, maxBytes: number): number | null {
  if (maxBytes < 0 || text.length > maxBytes) return null;
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
    if (bytes > maxBytes) return null;
  }
  return bytes;
}

/**
 * Returns `bytes` when it fits within `remainingBudget`, or `-1` otherwise.
 * `bytes`가 `remainingBudget` 이내면 그대로 반환하고, 초과하면 `-1`을 반환함.
 *
 * @param bytes - Measured byte count. 측정된 바이트 수.
 * @param remainingBudget - Remaining byte budget. 남은 바이트 예산.
 * @returns `bytes` or `-1`. `bytes` 또는 `-1`.
 */
function fitBudget(bytes: number, remainingBudget: number): number {
  return bytes <= remainingBudget ? bytes : -1;
}

/**
 * Estimates the byte cost of a single primitive or binary leaf without
 * serializing the whole value.
 * 전체 값을 직렬화하지 않고 단일 원시 값 또는 바이너리 리프의 바이트 크기를 추정함.
 *
 * @param value - Candidate leaf value. 후보 리프 값.
 * @param remainingBudget - Remaining byte budget. 남은 바이트 예산.
 * @returns Estimated size in bytes, null when `value` is a container object, or
 * `-1` when a leaf already exceeds `remainingBudget`.
 * 추정 바이트 크기, 컨테이너 객체이면 null, 리프가 이미 예산을 초과하면 `-1`.
 */
function measureLeafSize(
  value: unknown,
  remainingBudget: number,
): number | null {
  if (
    value === undefined ||
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return fitBudget(8, remainingBudget);
  }
  if (typeof value === "string") {
    return measureStringBytes(value, remainingBudget) ?? -1;
  }
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    return fitBudget(value.byteLength, remainingBudget);
  }
  return null;
}

/**
 * Pushes child values of an array or plain object onto the traversal stack
 * while stopping immediately if the structural overhead exceeds `remainingBudget`.
 * 구조 오버헤드가 `remainingBudget`를 초과하면 즉시 중단하면서 배열 또는
 * 일반 객체의 하위 값을 순회 스택에 추가함.
 *
 * @param container - Array or plain object container. 배열 또는 일반 객체 컨테이너.
 * @param childDepth - Nesting depth assigned to child values. 하위 값에 부여할 중첩 깊이.
 * @param stack - Explicit traversal stack. 명시적 순회 스택.
 * @param remainingBudget - Remaining byte budget before rejecting caching. 캐시 거부 전 남은 바이트 예산.
 * @returns Estimated structural byte overhead, or null when the budget is exceeded.
 * 추정 구조 바이트 오버헤드, 예산 초과 시 null.
 */
function enqueueContainerChildren(
  container: object,
  childDepth: number,
  stack: PluginStorageTraversalFrame[],
  remainingBudget: number,
): number | null {
  if (Array.isArray(container)) {
    const overhead = container.length * 2 + 2;
    if (overhead > remainingBudget) return null;
    for (let i = container.length - 1; i >= 0; i -= 1) {
      stack.push({ value: container[i], depth: childDepth });
    }
    return overhead;
  }
  let overhead = 2;
  if (overhead > remainingBudget) return null;
  for (const key in container) {
    if (!Object.hasOwn(container, key)) continue;
    const keyBudget = remainingBudget - overhead - 4;
    const keyBytes = measureStringBytes(key, keyBudget);
    if (keyBytes === null) return null;
    overhead += keyBytes + 4;
    const descriptor = Object.getOwnPropertyDescriptor(container, key);
    const child: PluginStorageValue = descriptor?.value;
    stack.push({ value: child, depth: childDepth });
  }
  return overhead;
}

/**
 * Computes one traversal step for the bounded plugin storage size estimator.
 * 상한 기반 플러그인 저장소 크기 추정기의 단일 순회 단계를 계산함.
 *
 * @param frame - Popped traversal frame. 꺼낸 순회 프레임.
 * @param visited - Seen object references for cycle detection. 순환 참조 감지용 방문 집합.
 * @param stack - Explicit traversal stack. 명시적 순회 스택.
 * @param remainingBudget - Remaining byte budget. 남은 바이트 예산.
 * @returns Byte increment for this step, or null to reject caching. 이 단계의 바이트 증가량, 캐시 불가 시 null.
 */
function measureTraversalStep(
  frame: PluginStorageTraversalFrame,
  visited: Set<object>,
  stack: PluginStorageTraversalFrame[],
  remainingBudget: number,
): number | null {
  const leafSize = measureLeafSize(frame.value, remainingBudget);
  if (leafSize !== null) return leafSize >= 0 ? leafSize : null;
  const current = frame.value;
  if (
    typeof current !== "object" ||
    current === null ||
    visited.has(current) ||
    frame.depth >= MAX_CACHED_PLUGIN_STORAGE_DEPTH
  ) {
    return null;
  }
  visited.add(current);
  return enqueueContainerChildren(
    current,
    frame.depth + 1,
    stack,
    remainingBudget,
  );
}

/**
 * Checks whether a plugin custom storage value fits within the cache byte and
 * nesting-depth caps using a short-circuiting iterative estimator that stops
 * immediately once `MAX_CACHED_PLUGIN_STORAGE_BYTES` or
 * `MAX_CACHED_PLUGIN_STORAGE_DEPTH` is exceeded (avoiding full serialization on
 * 4GB Android devices and preventing `structuredClone` stack overflows).
 * `MAX_CACHED_PLUGIN_STORAGE_BYTES` 또는 `MAX_CACHED_PLUGIN_STORAGE_DEPTH`를
 * 초과하는 즉시 중단하는 단락 반복 추정기를 사용해 플러그인 사용자 저장소 값이
 * 캐시 바이트·중첩 깊이 상한 이내인지 확인함(4GB Android 기기에서의 전체
 * 직렬화와 `structuredClone` 스택 오버플로를 방지함).
 *
 * @param value - Candidate value to cache. 캐시 후보 값.
 * @returns True when the value should be cached. 캐시해도 안전하면 true.
 */
function shouldCachePluginStorageValue(
  value: PluginStorageValue | undefined,
): boolean {
  const leafSize = measureLeafSize(value, MAX_CACHED_PLUGIN_STORAGE_BYTES);
  if (leafSize !== null) return leafSize >= 0;

  const stack: PluginStorageTraversalFrame[] = [{ value, depth: 0 }];
  const visited = new Set<object>();
  let remainingBudget = MAX_CACHED_PLUGIN_STORAGE_BYTES;

  while (stack.length > 0) {
    const frame = stack.pop();
    if (!frame) continue;
    const stepSize = measureTraversalStep(
      frame,
      visited,
      stack,
      remainingBudget,
    );
    if (stepSize === null) return false;
    remainingBudget -= stepSize;
    if (remainingBudget < 0) return false;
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
 * Builds a canonical cache key from an ID and requested field names.
 * ID와 요청된 필드 이름으로 정규화된 캐시 키를 생성함.
 */
function fieldsCacheKey(id: string, keys: readonly PropertyKey[]): string {
  const uniqueKeys = [...new Set(keys.map(String))].sort();
  return `${id}\u0000${uniqueKeys.join("\u0000")}`;
}

/**
 * Projects a partial cached row onto a fresh protocol base.
 * 부분 캐시 행을 새 프로토콜 기준 객체에 투영함.
 */
function projectPartialRow<T extends object, K extends keyof T>(
  base: T,
  row: Partial<T>,
  keys: readonly K[],
): Pick<T, K> {
  let full = base;
  for (const key of keys) {
    if (Object.hasOwn(row, key)) {
      full = withProperty(full, String(key), row[key]);
    }
  }
  return projectFields(full, keys);
}

/**
 * Checks whether a group patch modifies any coupled membership array field.
 * 그룹 패치가 연동된 멤버십 배열 필드 중 하나라도 수정하는지 확인함.
 *
 * @param patch - Submitted group update patch. 제출된 그룹 업데이트 패치.
 * @returns True when any membership array key is present. 멤버십 배열 키가 하나라도 있으면 true.
 */
function touchesGroupMembership(patch: Partial<GroupChatFields>): boolean {
  return (
    Object.hasOwn(patch, "characters") ||
    Object.hasOwn(patch, "characterTalks") ||
    Object.hasOwn(patch, "characterActive")
  );
}

/**
 * Strips coupled membership fields from a group patch so those fields reload
 * from storage after the driver rebuilds member rows.
 * 드라이버가 멤버 행을 재구성한 뒤 저장소에서 다시 읽도록 그룹 패치에서
 * 연동된 멤버십 필드를 제외함.
 *
 * @param patch - Submitted group update patch. 제출된 그룹 업데이트 패치.
 * @returns Patch containing only non-membership fields. 멤버십 필드를 제외한 패치.
 */
function omitGroupMembershipFields(
  patch: Partial<GroupChatFields>,
): Partial<GroupChatFields> {
  const copy: Partial<GroupChatFields> = { ...patch };
  delete copy.characters;
  delete copy.characterTalks;
  delete copy.characterActive;
  return copy;
}

/**
 * Unified single-layer `DBCache` wrapper applied identically across all
 * storage platforms (Android SQLite, Tauri SQLite, Web Worker, Node RPC).
 * 모든 저장소 플랫폼(Android SQLite, Tauri SQLite, Web Worker, Node RPC)에
 * 동일하게 적용되는 통합 단층 `DBCache` 래퍼.
 */
class DBCacheStorageContext {
  private readonly cache = new DBCache({ maxEntries: DB_CACHE_MAX_ENTRIES });
  private readonly settings: DBCacheFields<SettingFields>;
  private readonly presets: DBCacheFields<PresetFields>;
  private readonly characters: DBCacheFields<CharacterFields>;
  private readonly groups: DBCacheFields<GroupChatFields>;
  private readonly chats: DBCacheFields<ChatFields>;
  private readonly activeIdView: DBCacheView<string | null>;
  private readonly countView: DBCacheView<number>;
  private readonly personaView: DBCacheView<PersonaFields>;
  private readonly characterListView: DBCacheView<SqlCharacterListItem[]>;
  private readonly chatListView: DBCacheView<SqlChatListItem[]>;
  private readonly moduleView: DBCacheView<ModuleFields>;
  private readonly moduleManyView: DBCacheView<ModuleFields[]>;
  private readonly moduleListView: DBCacheView<Array<Partial<ModuleFields>>>;
  private readonly promptView: DBCacheView<PromptFields>;
  private readonly messageListView: DBCacheView<Message[]>;
  private readonly pluginStorageValueView: DBCacheView<CachedPluginStorageEntry>;
  private readonly recentMessageKeys: string[] = [];
  private readonly unsubscribers: Array<() => void> = [];

  /**
   * Creates a unified `DBCache` storage context around `source`.
   * `source`를 감싸는 통합 `DBCache` 저장소 컨텍스트를 생성함.
   *
   * @param source - Mutation-wrapped SQL storage. 변경 추적 래퍼가 적용된 SQL 저장소.
   */
  constructor(source: ISqlStorage) {
    this.settings = this.cache.fields<SettingFields>({
      namespace: "setting",
      chunkSize: SETTING_BATCH_CHUNK_SIZE,
      skipCache: (key) => HEAVY_SETTING_KEYS.has(key),
      load: (_id, keys) => source.setting.getMany(keys),
    });
    this.presets = this.cache.fields<PresetFields>({
      namespace: "preset",
      load: (id, keys) => source.preset.read(id, ...keys),
    });
    this.characters = this.cache.fields<CharacterFields>({
      namespace: "character",
      load: (id, keys) => source.character.read(id, ...keys),
    });
    this.groups = this.cache.fields<GroupChatFields>({
      namespace: "group",
      load: (id, keys) => source.group.read(id, ...keys),
    });
    this.chats = this.cache.fields<ChatFields>({
      namespace: "chat",
      load: (id, keys) => source.chat.read(id, ...keys),
    });
    this.activeIdView = this.cache.view<string | null>();
    this.countView = this.cache.view<number>();
    this.personaView = this.cache.view<PersonaFields>();
    this.characterListView = this.cache.view<SqlCharacterListItem[]>();
    this.chatListView = this.cache.view<SqlChatListItem[]>();
    this.moduleView = this.cache.view<ModuleFields>();
    this.moduleManyView = this.cache.view<ModuleFields[]>();
    this.moduleListView = this.cache.view<Array<Partial<ModuleFields>>>();
    this.promptView = this.cache.view<PromptFields>();
    this.messageListView = this.cache.view<Message[]>();
    this.pluginStorageValueView = this.cache.view<CachedPluginStorageEntry>();
    this.subscribeInvalidation();
  }

  /**
   * Releases all cached entries and event listeners.
   * 모든 캐시 항목과 이벤트 구독을 해제함.
   */
  dispose(): void {
    for (const unsubscribe of this.unsubscribers) unsubscribe();
    this.unsubscribers.length = 0;
    this.recentMessageKeys.length = 0;
    this.cache.clear();
  }

  /**
   * Wraps `storage` domains with the single unified `DBCache`.
   * `storage` 도메인들을 단일 통합 `DBCache`로 감쌈.
   *
   * @param storage - Mutation-wrapped SQL storage. 변경 추적이 적용된 SQL 저장소.
   * @returns Storage facade backed by `DBCache`. `DBCache`가 적용된 저장소 파사드.
   */
  wrap(storage: ISqlStorage): ISqlStorage {
    return {
      ...storage,
      setting: this.wrapSetting(storage.setting),
      preset: this.wrapPreset(storage.preset),
      persona: this.wrapPersona(storage.persona),
      character: this.wrapCharacter(storage.character),
      group: this.wrapGroup(storage.group),
      chat: this.wrapChat(storage.chat),
      module: this.wrapModule(storage.module),
      prompt: this.wrapPrompt(storage.prompt),
      message: this.wrapMessage(storage.message),
      pluginCustomStorage: this.wrapPluginCustomStorage(
        storage.pluginCustomStorage,
      ),
    };
  }

  private subscribeInvalidation(): void {
    this.unsubscribers.push(
      onStorageChanged("setting", (changedKey) => {
        this.invalidateSettingKey(changedKey);
      }),
      onStorageChanged("preset", (changedKey) => {
        if (changedKey) {
          this.cache.invalidateTag(`preset:field:${changedKey}`);
          return;
        }
        this.cache.invalidateTag("preset");
        this.cache.invalidateTag("setting:field:activeBotPresetId");
      }),
      onStorageChanged("persona", () => {
        this.cache.invalidateTag("persona");
        this.cache.invalidateTag("setting:field:activePersonaId");
        this.cache.invalidateTag("setting:field:selectedPersona");
      }),
      ...this.subscribeRecordInvalidation(),
    );
  }

  private invalidateSettingKey(changedKey?: string): void {
    if (!changedKey) {
      this.cache.invalidateTag("setting");
      this.cache.invalidateTag("preset:active");
      this.cache.invalidateTag("persona");
      return;
    }
    this.cache.invalidateTag(`setting:field:${changedKey}`);
    if (changedKey === "activeBotPresetId") {
      this.cache.invalidateTag("preset:active");
    }
    if (
      changedKey === "activePersonaId" ||
      changedKey === "selectedPersona" ||
      changedKey === "personas"
    ) {
      this.cache.invalidateTag("persona");
    }
  }

  private subscribeRecordInvalidation(): Array<() => void> {
    return [
      onStorageChanged("character", (changedKey) => {
        if (changedKey) {
          this.cache.invalidateTag("character:list");
          this.cache.invalidateTag(`character:field:${changedKey}`);
          this.cache.invalidateTag(`group:field:${changedKey}`);
          return;
        }
        this.cache.invalidateTag("character");
        this.cache.invalidateTag("group");
      }),
      onStorageChanged("chat", (changedKey) => {
        if (changedKey) {
          this.cache.invalidateTag("chat:list");
          this.cache.invalidateTag(`chat:field:${changedKey}`);
          return;
        }
        this.cache.invalidateTag("chat");
        this.clearMessageCache();
      }),
      onStorageChanged("branch", () => {
        this.cache.invalidateTag("chat");
        this.clearMessageCache();
      }),
      onStorageChanged("message", () => {
        this.cache.invalidateTag("chat:list");
        this.cache.invalidateTag("chat:field:lastDate");
        this.clearMessageCache();
      }),
      onStorageChanged("module", () => {
        this.cache.invalidateTag("module");
        this.cache.invalidateTag("setting");
      }),
      onStorageChanged("prompt", () => {
        this.cache.invalidateTag("prompt");
        this.cache.invalidateTag("setting");
      }),
      onStorageChanged("plugin", () => {
        this.cache.invalidateTag("setting");
      }),
      onStorageChanged("pluginCustomStorage", () => {
        this.cache.invalidateTag("pluginCustomStorage");
      }),
    ];
  }

  private clearMessageCache(): void {
    this.recentMessageKeys.length = 0;
    this.cache.invalidateTag("message");
  }

  private async runWriteThrough<T extends object>(options: {
    domain: string;
    fields: DBCacheFields<T>;
    id: string;
    patch: DBCacheFieldPatch<T>;
    dropPatch?: DBCacheFieldPatch<T>;
    writePatch?: DBCacheFieldPatch<T>;
    commit: () => Promise<void>;
  }): Promise<void> {
    const domainVersion = this.cache.captureVersions([options.domain]);
    options.fields.drop(options.id, options.dropPatch ?? options.patch);
    await options.commit();
    if (this.cache.areVersionsCurrent([options.domain], domainVersion)) {
      options.fields.write(options.id, options.writePatch ?? options.patch);
    }
  }

  private wrapSetting(setting: ISqlStorage["setting"]): ISqlStorage["setting"] {
    return {
      ...setting,
      get: async <K extends keyof SettingFields>(
        key: K,
      ): Promise<SettingFields[K] | undefined> => {
        const values = await this.settings.readPartial("root", [key]);
        return values[key];
      },
      getMany: <K extends keyof SettingFields>(
        keys: readonly K[],
      ): Promise<Partial<Pick<SettingFields, K>>> =>
        this.settings.readPartial("root", keys),
    };
  }

  private wrapPreset(preset: ISqlStorage["preset"]): ISqlStorage["preset"] {
    const updatePreset = (id: string, patch: Partial<PresetFields>) =>
      this.runWriteThrough({
        domain: "preset",
        fields: this.presets,
        id,
        patch,
        commit: () => preset.update(id, patch),
      });
    const wrapRef = (id: string): Preset =>
      new Preset(
        id,
        <K extends keyof PresetFields>(...keys: [K, ...K[]]) =>
          this.presets.read(id, keys, presetFieldsBase),
        (patch) => updatePreset(id, patch),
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
      ) => this.presets.read(id, keys, presetFieldsBase),
      update: updatePreset,
      active: {
        get: async () => {
          const activeId = await this.activeIdView.get("preset:active", {
            tags: ["preset", "preset:active"],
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

  private wrapPersona(persona: ISqlStorage["persona"]): ISqlStorage["persona"] {
    const readPersona = async (id: string): Promise<PersonaFields> => {
      const value = await this.personaView.get(`persona:${id}`, {
        tags: ["persona", `persona:${id}`],
        load: () => persona.read(id),
      });
      return { ...value };
    };
    const wrapRef = (id: string): Persona =>
      new Persona(
        id,
        () => readPersona(id),
        (patch) => persona.update(id, patch),
      );
    return {
      ...persona,
      ref: wrapRef,
      load: async (id) => {
        await persona.load(id);
        return wrapRef(id);
      },
      read: readPersona,
      active: {
        get: async () => {
          const activeId = await this.activeIdView.get("persona:active", {
            tags: ["persona", "persona:active"],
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

  private wrapCharacter(
    character: ISqlStorage["character"],
  ): ISqlStorage["character"] {
    const updateCharacter = (id: string, patch: Partial<CharacterFields>) =>
      this.runWriteThrough({
        domain: "character",
        fields: this.characters,
        id,
        patch,
        commit: () => character.update(id, patch),
      });
    const wrapRef = (id: string): Character =>
      new Character(
        id,
        <K extends keyof CharacterFields>(...keys: [K, ...K[]]) =>
          this.characters.read(id, keys, characterFieldsBase),
        (patch) => updateCharacter(id, patch),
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
      ) => this.characters.read(id, keys, characterFieldsBase),
      update: updateCharacter,
      count: () =>
        this.countView.get("character:count", {
          tags: ["character", "character:count"],
          load: () => character.count(),
        }),
      list: async (options) => {
        const rows = await this.characterListView.get(
          `character:list:${options.offset}:${options.limit}`,
          {
            tags: ["character", "character:list"],
            load: () => character.list(options),
          },
        );
        return [...rows];
      },
    };
  }

  private wrapGroup(group: ISqlStorage["group"]): ISqlStorage["group"] {
    const updateGroup = (id: string, patch: Partial<GroupChatFields>) => {
      const rebuildsMembers = touchesGroupMembership(patch);
      return this.runWriteThrough({
        domain: "group",
        fields: this.groups,
        id,
        patch,
        dropPatch: rebuildsMembers
          ? {
              ...patch,
              characters: undefined,
              characterTalks: undefined,
              characterActive: undefined,
            }
          : patch,
        writePatch: rebuildsMembers ? omitGroupMembershipFields(patch) : patch,
        commit: () => group.update(id, patch),
      });
    };
    const wrapRef = (id: string): GroupChat =>
      new GroupChat(
        id,
        <K extends keyof GroupChatFields>(...keys: [K, ...K[]]) =>
          this.groups.read(id, keys, groupChatFieldsBase),
        (patch) => updateGroup(id, patch),
      );
    return {
      ...group,
      ref: wrapRef,
      load: async (id) => {
        await group.load(id);
        return wrapRef(id);
      },
      create: async (name, chaId) => {
        const created = await group.create(name, chaId);
        return wrapRef(created.id);
      },
      read: <K extends keyof GroupChatFields>(
        id: string,
        ...keys: [K, ...K[]]
      ) => this.groups.read(id, keys, groupChatFieldsBase),
      update: updateGroup,
    };
  }

  private wrapChat(chat: ISqlStorage["chat"]): ISqlStorage["chat"] {
    const updateChat = <T extends ExactChatUpdate<T>>(id: string, patch: T) =>
      this.runWriteThrough({
        domain: "chat",
        fields: this.chats,
        id,
        patch,
        commit: () => chat.update(id, patch),
      });
    const wrapRef = (id: string): Chat =>
      new Chat(
        id,
        <K extends keyof ChatFields>(...keys: [K, ...K[]]) =>
          this.chats.read(id, keys, chatFieldsBase),
        (patch: ChatUpdate) =>
          this.runWriteThrough({
            domain: "chat",
            fields: this.chats,
            id,
            patch,
            commit: () => chat.update(id, patch),
          }),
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
        this.chats.read(id, keys, chatFieldsBase),
      update: updateChat,
      count: (characterId) =>
        this.countView.get(`chat:count:${characterId}`, {
          tags: ["chat", `chat:count:${characterId}`],
          load: () => chat.count(characterId),
        }),
      list: async (characterId, options) => {
        const cacheKey = `chat:list:${characterId}\u0000${options?.offset ?? ""}\u0000${options?.limit ?? ""}`;
        const rows = await this.chatListView.get(cacheKey, {
          tags: ["chat", "chat:list", `chat:list:${characterId}`],
          load: () => chat.list(characterId, options),
        });
        return [...rows];
      },
    };
  }

  private wrapModule(module: ISqlStorage["module"]): ISqlStorage["module"] {
    const readModule = async (id: string): Promise<ModuleFields> => {
      const value = await this.moduleView.get(`module:${id}`, {
        tags: ["module", `module:${id}`],
        load: () => module.read(id),
      });
      return { ...value };
    };
    const wrapRef = (id: string): Module =>
      new Module(
        id,
        () => readModule(id),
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
      read: readModule,
      readMany: async (ids) => {
        const rows = await this.moduleManyView.get(
          `module:readMany:${ids.join("\u0000")}`,
          {
            tags: ["module", "module:readMany"],
            load: () => module.readMany(ids),
          },
        );
        return rows.map((row) => ({ ...row }));
      },
      count: () =>
        this.countView.get("module:count", {
          tags: ["module", "module:count"],
          load: () => module.count(),
        }),
      list: async (options, ...keys) => {
        const cacheKey = `module:list:${options.offset}:${options.limit}:${fieldsCacheKey("", keys)}`;
        const rows = await this.moduleListView.get(cacheKey, {
          tags: ["module", "module:list"],
          load: () => module.list(options, ...keys),
        });
        const projectKeys: Array<keyof ModuleFields> = [
          "id",
          "position",
          ...keys,
        ];
        return rows.map((row) =>
          projectPartialRow(moduleFieldsBase(), row, projectKeys),
        );
      },
    };
  }

  private wrapPrompt(prompt: ISqlStorage["prompt"]): ISqlStorage["prompt"] {
    return {
      ...prompt,
      read: async () => {
        const value = await this.promptView.get("prompt:read", {
          tags: ["prompt"],
          load: () => prompt.read(),
        });
        return { ...value };
      },
    };
  }

  private wrapMessage(message: ISqlStorage["message"]): ISqlStorage["message"] {
    return {
      ...message,
      list: async (chatId, options) => {
        const mode = options?.mode ?? "full";
        const cacheKey = `message:list:${chatId}:${mode}`;
        const rows = await this.messageListView.get(cacheKey, {
          tags: ["message", `message:${chatId}`],
          load: () => message.list(chatId, options),
        });
        this.trackCachedMessageKey(cacheKey);
        return [...rows];
      },
    };
  }

  private wrapPluginCustomStorage(
    pluginCustomStorage: ISqlStorage["pluginCustomStorage"],
  ): ISqlStorage["pluginCustomStorage"] {
    return {
      ...pluginCustomStorage,
      get: async (key) => {
        const entry = await this.pluginStorageValueView.get(
          `pluginCustomStorage:value:${key}`,
          {
            tags: ["pluginCustomStorage"],
            load: async () => {
              const value = await pluginCustomStorage.get(key);
              return {
                value,
                cacheable: shouldCachePluginStorageValue(value),
              };
            },
            shouldCache: (loaded) => loaded.cacheable,
          },
        );
        return entry.cacheable
          ? clonePluginStorageValue(entry.value)
          : entry.value;
      },
      count: () =>
        this.countView.get("pluginCustomStorage:count", {
          tags: ["pluginCustomStorage"],
          load: () => pluginCustomStorage.count(),
        }),
    };
  }

  private trackCachedMessageKey(cacheKey: string): void {
    const existingIndex = this.recentMessageKeys.indexOf(cacheKey);
    if (existingIndex !== -1) this.recentMessageKeys.splice(existingIndex, 1);
    this.recentMessageKeys.push(cacheKey);
    while (this.recentMessageKeys.length > MAX_CACHED_MESSAGE_LISTS) {
      const oldest = this.recentMessageKeys.shift();
      if (oldest !== undefined) this.cache.deleteKey(oldest);
    }
  }
}

let activeDispose: (() => void) | null = null;

/**
 * Wraps storage with the single unified `DBCache` and invalidates on storage events.
 * 저장소를 단일 통합 `DBCache`로 감싸고 저장소 이벤트 시 무효화함.
 *
 * @param storage - Mutation-wrapped SQL storage instance. 변경 추적이 적용된 SQL 저장소 인스턴스.
 * @returns Cached storage facade. `DBCache`가 적용된 저장소 파사드.
 */
export function wrapWithDBCache(storage: ISqlStorage): ISqlStorage {
  activeDispose?.();
  const context = new DBCacheStorageContext(storage);
  activeDispose = () => context.dispose();
  return context.wrap(storage);
}

/**
 * Releases the active `DBCache` subscriptions and entries.
 * 활성 `DBCache` 구독과 항목을 해제함.
 */
export function releaseDBCache(): void {
  activeDispose?.();
  activeDispose = null;
}
