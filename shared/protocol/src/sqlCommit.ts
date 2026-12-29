import type { JsonObject, JsonValue } from "../json.ts";
import { parseJsonValue, parseJsonObject } from "../jsonValue.ts";

export interface SqlSettingUpsert {
  key: string;
  value: unknown;
}

export interface SqlCharacterUpsert {
  id: string;
  position: number;
  data: unknown;
}

export interface SqlCharacterTouch {
  id: string;
  lastInteraction: number;
}

export interface SqlChatUpsert {
  id: string;
  characterId: string;
  position: number;
  data: unknown;
}

export interface SqlMessageUpsert {
  id: string;
  chatId: string;
  position: number;
  data: unknown;
}

export interface SqlPresetUpsert {
  id: string;
  position?: number;
  /**
   * Preset document stored as opaque JSON.
   * 불투명 JSON으로 저장되는 프리셋 문서.
   */
  data: object;
}

export interface SqlModuleUpsert {
  id: string;
  position?: number;
  data: object;
}

export interface SqlPluginUpsert {
  id: string;
  position?: number;
  data: object;
}

export interface SqlPluginScriptUpsert {
  id: string;
  script: string;
}

export interface SqlPluginEnabledUpdate {
  id: string;
  enabled: boolean;
}

import {
  AuthorNoteError,
  parseAuthorNoteOperations,
  type AuthorNoteOperation,
  type AuthorNoteRow,
} from "./authorNotes.ts";

export interface SqlCommit {
  authorNotes?: AuthorNoteOperation[];
  baseRevision: number;
  idempotencyKey?: string;
  replaceAll?: boolean;
  action?: string;
  root: {
    upserts: SqlSettingUpsert[];
    deletes: string[];
  };
  pluginStorage?: {
    upserts: SqlSettingUpsert[];
    deletes: string[];
    clear?: boolean;
  };
  presets?: {
    upserts: SqlPresetUpsert[];
    deletes: string[];
    order?: string[];
    activeId?: string;
  };
  modules?: {
    upserts: SqlModuleUpsert[];
    deletes: string[];
    order?: string[];
  };
  plugins?: {
    upserts: SqlPluginUpsert[];
    deletes: string[];
    order?: string[];
    scripts?: SqlPluginScriptUpsert[];
    enabled?: SqlPluginEnabledUpdate[];
  };
  characters: SqlCharacterUpsert[];
  characterTouches?: SqlCharacterTouch[];
  characterIds?: string[];
  characterDeletes?: string[];
  chats: SqlChatUpsert[];
  chatManifests: { characterId: string; ids: string[] }[];
  chatDeletes?: string[];
  messages: SqlMessageUpsert[];
  messageManifests: { chatId: string; ids: string[] }[];
  messageDeletes?: { chatId: string; ids: string[] }[];
}


/**
 * @deprecated DO NOT USE IT.
 */
export interface SqlCommitResult {
  authorNotes?: Pick<AuthorNoteRow, "id" | "contentHash" | "updatedAt">[];
  revision: number;
}

type PayloadErrorConstructor = new (message: string) => Error;

export interface SqlCommitValidatorOptions {
  PayloadError: PayloadErrorConstructor;
  maxIdLength?: number;
}

export interface NormalizedSqlCommit {
  idempotencyKey?: string;
  replaceAll: boolean;
  action?: string;
  authorNotes?: AuthorNoteOperation[];
  baseRevision: number;
  rootUpserts: SqlSettingUpsert[];
  rootDeletes: string[];
  pluginStorageUpserts: SqlSettingUpsert[];
  pluginStorageDeletes: string[];
  pluginStorageClear: boolean;
  presets?: {
    upserts: SqlPresetUpsert[];
    deletes: string[];
    order?: string[];
    activeId?: string;
  };
  modules?: {
    upserts: SqlModuleUpsert[];
    deletes: string[];
    order?: string[];
  };
  plugins?: {
    upserts: SqlPluginUpsert[];
    deletes: string[];
    order?: string[];
    scripts?: SqlPluginScriptUpsert[];
    enabled?: SqlPluginEnabledUpdate[];
  };
  characters: SqlCharacterUpsert[];
  characterTouches: SqlCharacterTouch[];
  chats: SqlChatUpsert[];
  messages: SqlMessageUpsert[];
  chatManifests: { characterId: string; ids: string[] }[];
  chatDeletes?: string[];
  messageManifests: { chatId: string; ids: string[] }[];
  messageDeletes?: { chatId: string; ids: string[] }[];
  characterIds?: string[];
  characterDeletes?: string[];
}

/**
 * Validates a raw SQL commit body and returns the normalized commit.
 * 원시 SQL 커밋 본문을 검증하고 정규화된 커밋을 반환한다.
 */
export type SqlCommitValidator = (rawPayload: unknown) => NormalizedSqlCommit;

/**
 * Compact, payload-free summary of realtime domains and entity IDs touched by an SQL commit.
 * SQL 커밋이 변경한 실시간 영역과 엔터티 ID의 압축 요약(행 데이터 제외).
 */
export interface SqlCommitImpact {
  readonly action: string;
  readonly replaceAll: boolean;
  readonly chatIds: readonly string[];
  readonly characterIds: readonly string[];
  readonly charactersChanged: boolean;
  readonly chatsChanged: boolean;
  readonly rootUpsertKeys: readonly string[];
  readonly rootDeleteKeys: readonly string[];
  readonly rootChanged: boolean;
  readonly pluginStorageUpsertKeys: readonly string[];
  readonly pluginStorageDeleteKeys: readonly string[];
  readonly pluginStorageCleared: boolean;
  readonly presetsChanged: boolean;
  readonly modulesChanged: boolean;
  readonly pluginsChanged: boolean;
}

/**
 * Internal callback installed on mutation options to receive commit impact after validation.
 * 검증 후 커밋 영향을 전달받기 위해 뮤테이션 옵션에 설치하는 내부 콜백.
 */
export type SqlCommitImpactSink = (impact: SqlCommitImpact) => void;

/**
 * Non-enumerable `Symbol.for` key carrying the internal impact sink across bundles.
 * 번들 간 내부 영향 콜백 전달용 비열거 `Symbol.for` 키.
 */
export const SQL_COMMIT_IMPACT_CHANNEL: symbol = Symbol.for(
  "risuai.sqlCommitImpactSink",
);

/**
 * Private registry keeping the impact sink off the options object so spreads and JSON cannot leak it.
 * 스프레드나 JSON 직렬화로 노출되지 않도록 영향 콜백을 별도로 보관하는 비공개 레지스트리.
 */
const IMPACT_SINKS = new WeakMap<object, SqlCommitImpactSink>();

/**
 * Registers an internal impact sink for an options object.
 * 옵션 객체에 내부 영향 콜백을 등록한다.
 */
export function attachSqlCommitImpactSink(
  options: object,
  sink: SqlCommitImpactSink,
): void {
  IMPACT_SINKS.set(options, sink);
}

/**
 * Reads the impact sink previously attached to `options`, or `null` when absent.
 * `options`에 등록된 영향 콜백을 읽으며 없으면 `null`을 반환한다.
 */
export function readSqlCommitImpactSink(
  options: unknown,
): SqlCommitImpactSink | null {
  if (options === null) return null;
  if (typeof options !== "object" && typeof options !== "function") return null;

  const candidate: SqlCommitImpactSink | undefined = IMPACT_SINKS.get(options);
  if (typeof candidate !== "function") return null;
  return (impact: SqlCommitImpact) => {
    Reflect.apply(candidate, undefined, [impact]);
  };
}

function chatIds(commit: NormalizedSqlCommit): string[] {
  const ids = new Set<string>();
  for (const message of commit.messages) ids.add(message.chatId);
  for (const manifest of commit.messageManifests) ids.add(manifest.chatId);
  for (const deletion of commit.messageDeletes ?? []) ids.add(deletion.chatId);
  for (const chat of commit.chats) ids.add(chat.id);
  for (const chatId of commit.chatDeletes ?? []) ids.add(chatId);
  return [...ids];
}

function characterIds(commit: NormalizedSqlCommit): string[] {
  const ids = new Set<string>();
  for (const chat of commit.chats) ids.add(chat.characterId);
  for (const character of commit.characters) ids.add(character.id);
  for (const touch of commit.characterTouches) ids.add(touch.id);
  for (const characterId of commit.characterDeletes ?? []) ids.add(characterId);
  for (const manifest of commit.chatManifests) ids.add(manifest.characterId);
  return [...ids];
}

function uniqueKeys(values: readonly { key: string }[]): string[] {
  return [...new Set(values.map((value) => value.key))];
}

function hasLength(value: { length: number } | undefined): boolean {
  return (value?.length ?? 0) > 0;
}

function sectionChanged(
  replaceAll: boolean,
  section:
    | {
        upserts: { length: number };
        deletes: { length: number };
        order?: { length: number };
      }
    | undefined,
): boolean {
  if (replaceAll) return true;
  if (!section) return false;
  return (
    hasLength(section.upserts) ||
    hasLength(section.deletes) ||
    section.order !== undefined
  );
}

function pluginCollectionsChanged(plugins: NonNullable<NormalizedSqlCommit["plugins"]>) {
  return (
    hasLength(plugins.scripts) || hasLength(plugins.enabled)
  );
}

function pluginsChanged(commit: NormalizedSqlCommit, replaceAll: boolean) {
  if (replaceAll) return true;
  const { plugins } = commit;
  if (!plugins) return false;
  return (
    hasLength(plugins.upserts) ||
    hasLength(plugins.deletes) ||
    plugins.order !== undefined ||
    pluginCollectionsChanged(plugins)
  );
}

/**
 * Checks whether a normalized commit changes character records.
 * 정규화된 커밋이 캐릭터 레코드를 변경하는지 확인함.
 *
 * @param commit - Normalized commit to inspect. 검사할 정규화된 커밋.
 * @param replaceAll - Whether the commit replaces the whole database. 전체 데이터베이스를 교체하는지 여부.
 * @returns True when character state changed. 캐릭터 상태가 변경되면 true.
 */
function characterCommitChanged(
  commit: NormalizedSqlCommit,
  replaceAll: boolean,
): boolean {
  return (
    replaceAll ||
    commit.characters.length > 0 ||
    commit.characterTouches.length > 0 ||
    (commit.characterDeletes?.length ?? 0) > 0 ||
    commit.characterIds !== undefined
  );
}

/**
 * Checks whether a normalized commit changes chats or chat manifests.
 * 정규화된 커밋이 채팅이나 채팅 매니페스트를 변경하는지 확인함.
 *
 * @param commit - Normalized commit to inspect. 검사할 정규화된 커밋.
 * @param replaceAll - Whether the commit replaces the whole database. 전체 데이터베이스를 교체하는지 여부.
 * @returns True when chat state changed. 채팅 상태가 변경되면 true.
 */
function chatCommitChanged(
  commit: NormalizedSqlCommit,
  replaceAll: boolean,
): boolean {
  return (
    replaceAll ||
    commit.chats.length > 0 ||
    commit.chatManifests.length > 0 ||
    (commit.chatDeletes?.length ?? 0) > 0
  );
}

/**
 * Derives a compact realtime impact summary from a normalized commit.
 * 정규화된 커밋에서 압축된 실시간 영향 요약을 도출한다.
 */
export function deriveSqlCommitImpact(
  commit: NormalizedSqlCommit,
): SqlCommitImpact {
  const replaceAll = commit.replaceAll;
  const rootUpsertKeys = uniqueKeys(commit.rootUpserts);
  const rootDeleteKeys = [...new Set(commit.rootDeletes)];
  return {
    action: commit.action ?? "sync",
    replaceAll,
    chatIds: chatIds(commit),
    characterIds: characterIds(commit),
    charactersChanged: characterCommitChanged(commit, replaceAll),
    chatsChanged: chatCommitChanged(commit, replaceAll),
    rootUpsertKeys,
    rootDeleteKeys,
    rootChanged:
      replaceAll || rootUpsertKeys.length > 0 || rootDeleteKeys.length > 0,
    pluginStorageUpsertKeys: uniqueKeys(commit.pluginStorageUpserts),
    pluginStorageDeleteKeys: [...new Set(commit.pluginStorageDeletes)],
    pluginStorageCleared: commit.pluginStorageClear,
    presetsChanged: sectionChanged(replaceAll, commit.presets),
    modulesChanged: sectionChanged(replaceAll, commit.modules),
    pluginsChanged: pluginsChanged(commit, replaceAll),
  };
}
export const RESERVED_ROOT_SETTING_KEYS = Object.freeze([
  "botPresets",
  "botPresetsId",
  "plugins",
  "globalAuthorNotes",
  "globalAuthorNoteSettings",
] as const);

function isReservedRootSettingKey(key: string): boolean {
  return RESERVED_ROOT_SETTING_KEYS.some((reserved) => reserved === key);
}

const ERROR_MESSAGES = {
  UPSERT: (key: string) => `${key} must be written through presets`,
  DELETE: (key: string) => `${key} is not a root setting`,
} as const;
type RejectReservedRootType = keyof typeof ERROR_MESSAGES;

interface VersionedRow {
  id: string;
  position?: number;
  data: object;
}

class SqlCommitParser {
  private readonly PayloadError: PayloadErrorConstructor;
  private readonly maxIdLength: number;

  constructor(PayloadError: PayloadErrorConstructor, maxIdLength: number) {
    this.PayloadError = PayloadError;
    this.maxIdLength = maxIdLength;
  }

  private object(value: unknown, field: string): JsonObject {
    const result = parseJsonObject(value);
    if (!result) throw new this.PayloadError(`${field} must be an object`);
    return result;
  }

  private array(value: unknown, field: string): JsonValue[] {
    if (value === undefined) return [];
    if (!Array.isArray(value)) {
      throw new this.PayloadError(`${field} must be an array`);
    }
    const result: JsonValue[] = [];
    for (const item of value) {
      const parsed = parseJsonValue(item);
      if (parsed === null) {
        throw new this.PayloadError(`${field} must contain JSON values`);
      }
      result.push(parsed);
    }
    return result;
  }

  private id(value: unknown, field: string): string {
    if (
      typeof value !== "string" ||
      value.length === 0 ||
      value.length > this.maxIdLength
    ) {
      throw new this.PayloadError(
        `${field} must be a non-empty string of at most ${this.maxIdLength} characters`,
      );
    }
    return value;
  }

  private position(value: unknown, field: string): number {
    if (
      typeof value !== "number" ||
      !Number.isSafeInteger(value) ||
      value < 0
    ) {
      throw new this.PayloadError(`${field} must be a non-negative integer`);
    }
    return value;
  }

  private optionalPosition(
    value: unknown,
    field: string,
  ): number | undefined {
    return value === undefined ? undefined : this.position(value, field);
  }

  private data(row: JsonObject, field: string): object {
    return this.object(row.data, `${field}.data must be a JSON object`);
  }

  private rows<T>(
    value: unknown,
    field: string,
    parseRow: (row: JsonObject, index: number) => T,
  ): T[] {
    return this.array(value, field).map((row, index) =>
      parseRow(this.object(row, `${field}[${index}]`), index),
    );
  }

  private ids(
    value: unknown,
    field: string,
    validateId?: (id: string, index: number) => void,
  ): string[] {
    return this.array(value, field).map((id, index) => {
      const parsed = this.id(id, `${field}[${index}]`);
      validateId?.(parsed, index);
      return parsed;
    });
  }

  private optionalIds(
    value: unknown,
    field: string,
  ): string[] | undefined {
    return value === undefined ? undefined : this.ids(value, field);
  }

  private settingUpserts(
    value: unknown,
    field: string,
    validateKey?: (key: string, index: number) => void,
  ): SqlSettingUpsert[] {
    return this.rows(value, field, (row, index) => {
      const key = this.id(row.key, `${field}[${index}].key`);
      validateKey?.(key, index);
      return { key, value: row.value };
    });
  }

  private versionedRows(
    value: unknown,
    field: string,
    validateData?: (data: object, index: number) => void,
  ): VersionedRow[] {
    return this.rows(value, field, (row, index) => {
      const rowField = `${field}[${index}]`;
      const id = this.id(row.id, `${rowField}.id`);
      const position = this.optionalPosition(row.position, `${rowField}.position`);
      const data = this.data(row, rowField);
      validateData?.(data, index);
      return { id, position, data };
    });
  }

  private characterRows(value: unknown): SqlCharacterUpsert[] {
    return this.rows(value, "characters", (row, index) => {
      const field = `characters[${index}]`;
      return {
        id: this.id(row.id, `${field}.id`),
        position: this.position(row.position, `${field}.position`),
        data: this.data(row, field),
      };
    });
  }

  private chatRows(value: unknown): SqlChatUpsert[] {
    return this.rows(value, "chats", (row, index) => {
      const field = `chats[${index}]`;
      return {
        id: this.id(row.id, `${field}.id`),
        characterId: this.id(row.characterId, `${field}.characterId`),
        position: this.position(row.position, `${field}.position`),
        data: this.data(row, field),
      };
    });
  }

  private messageRows(value: unknown): SqlMessageUpsert[] {
    return this.rows(value, "messages", (row, index) => {
      const field = `messages[${index}]`;
      return {
        id: this.id(row.id, `${field}.id`),
        chatId: this.id(row.chatId, `${field}.chatId`),
        position: this.position(row.position, `${field}.position`),
        data: this.data(row, field),
      };
    });
  }

  private characterManifests(
    value: unknown,
  ): Array<{ characterId: string; ids: string[] }> {
    return this.rows(value, "chatManifests", (row, index) => {
      const field = `chatManifests[${index}]`;
      return {
        characterId: this.id(row.characterId, `${field}.characterId`),
        ids: this.ids(row.ids, `${field}.ids`),
      };
    });
  }

  private messageManifests(
    value: unknown,
  ): Array<{ chatId: string; ids: string[] }> {
    return this.rows(value, "messageManifests", (row, index) => {
      const field = `messageManifests[${index}]`;
      return {
        chatId: this.id(row.chatId, `${field}.chatId`),
        ids: this.ids(row.ids, `${field}.ids`),
      };
    });
  }

  private messageDeletes(
    value: unknown,
  ): Array<{ chatId: string; ids: string[] }> | undefined {
    if (value === undefined) return undefined;
    return this.rows(value, "messageDeletes", (row, index) => {
      const field = `messageDeletes[${index}]`;
      return {
        chatId: this.id(row.chatId, `${field}.chatId`),
        ids: this.ids(row.ids, `${field}.ids`),
      };
    });
  }

  private rejectReservedRoot(action: RejectReservedRootType, key: string) {
    if (!isReservedRootSettingKey(key)) return;
    if (action === "DELETE" && key === "plugins") return;
    throw new this.PayloadError(
      key === "plugins" && action === "UPSERT"
        ? "plugins must be written through the plugins domain"
        : ERROR_MESSAGES[action](key),
    );
  }

  private root(value: unknown): {
    rootUpserts: SqlSettingUpsert[];
    rootDeletes: string[];
  } {
    if (value === undefined) return { rootUpserts: [], rootDeletes: [] };
    const section = this.object(value, "root");
    return {
      rootUpserts: this.settingUpserts(section.upserts, "root.upserts", (key) =>
        this.rejectReservedRoot("UPSERT", key),
      ),
      rootDeletes: this.ids(section.deletes, "root.deletes", (key) =>
        this.rejectReservedRoot("DELETE", key),
      ),
    };
  }

  private presets(value: unknown): NormalizedSqlCommit["presets"] {
    if (value === undefined) return undefined;
    const section = this.object(value, "presets");
    const activeId = Object.hasOwn(section, "activeId")
      ? this.id(section.activeId, "presets.activeId")
      : undefined;
    return {
      upserts: this.versionedRows(section.upserts, "presets.upserts"),
      deletes: this.ids(section.deletes, "presets.deletes"),
      order: this.optionalIds(section.order, "presets.order"),
      activeId,
    };
  }

  private modules(value: unknown): NormalizedSqlCommit["modules"] {
    if (value === undefined) return undefined;
    const section = this.object(value, "modules");
    return {
      upserts: this.versionedRows(section.upserts, "modules.upserts"),
      deletes: this.ids(section.deletes, "modules.deletes"),
      order: this.optionalIds(section.order, "modules.order"),
    };
  }

  private pluginScripts(value: unknown): SqlPluginScriptUpsert[] | undefined {
    if (value === undefined) return undefined;
    return this.rows(value, "plugins.scripts", (row, index) => {
      const field = `plugins.scripts[${index}]`;
      const script = row.script;
      if (typeof script !== "string") {
        throw new this.PayloadError(`${field}.script must be a string`);
      }
      return { id: this.id(row.id, `${field}.id`), script };
    });
  }

  private pluginEnabled(value: unknown): SqlPluginEnabledUpdate[] | undefined {
    if (value === undefined) return undefined;
    return this.rows(value, "plugins.enabled", (row, index) => {
      const field = `plugins.enabled[${index}]`;
      const enabled = row.enabled;
      if (typeof enabled !== "boolean") {
        throw new this.PayloadError(`${field}.enabled must be a boolean`);
      }
      return { id: this.id(row.id, `${field}.id`), enabled };
    });
  }

  private rejectPluginScript(data: object, index: number) {
    if (Object.hasOwn(data, "script")) {
      throw new this.PayloadError(
        `plugins.upserts[${index}].data.script must be written through plugins.scripts`,
      );
    }
  }

  private plugins(value: unknown): NormalizedSqlCommit["plugins"] {
    if (value === undefined) return undefined;
    const section = this.object(value, "plugins");
    return {
      upserts: this.versionedRows(
        section.upserts,
        "plugins.upserts",
        (data, index) => this.rejectPluginScript(data, index),
      ),
      deletes: this.ids(section.deletes, "plugins.deletes"),
      order: this.optionalIds(section.order, "plugins.order"),
      scripts: this.pluginScripts(section.scripts),
      enabled: this.pluginEnabled(section.enabled),
    };
  }

  private pluginStorage(value: unknown): {
    pluginStorageUpserts: SqlSettingUpsert[];
    pluginStorageDeletes: string[];
    pluginStorageClear: boolean;
  } {
    if (value === undefined) {
      return {
        pluginStorageUpserts: [],
        pluginStorageDeletes: [],
        pluginStorageClear: false,
      };
    }
    const section = this.object(value, "pluginStorage");
    return {
      pluginStorageUpserts: this.settingUpserts(
        section.upserts,
        "pluginStorage.upserts",
      ),
      pluginStorageDeletes: this.ids(section.deletes, "pluginStorage.deletes"),
      pluginStorageClear: Boolean(section.clear),
    };
  }

  private characterTouches(value: unknown): SqlCharacterTouch[] {
    return this.rows(value, "characterTouches", (row, index) => {
      const field = `characterTouches[${index}]`;
      return {
        id: this.id(row.id, `${field}.id`),
        lastInteraction: this.position(
          row.lastInteraction,
          `${field}.lastInteraction`,
        ),
      };
    });
  }

  private action(value: unknown): string | undefined {
    return typeof value === "string" && value.length > 0 && value.length <= 64
      ? value
      : undefined;
  }

  private entities(payload: JsonObject): Pick<
    NormalizedSqlCommit,
    | "characters"
    | "characterTouches"
    | "characterIds"
    | "characterDeletes"
    | "chats"
    | "chatManifests"
    | "chatDeletes"
    | "messages"
    | "messageManifests"
    | "messageDeletes"
  > {
    return {
      characters: this.characterRows(payload.characters),
      characterTouches: this.characterTouches(payload.characterTouches),
      chats: this.chatRows(payload.chats),
      messages: this.messageRows(payload.messages),
      chatManifests: this.characterManifests(payload.chatManifests),
      messageManifests: this.messageManifests(payload.messageManifests),
      messageDeletes: this.messageDeletes(payload.messageDeletes),
      chatDeletes: this.optionalIds(payload.chatDeletes, "chatDeletes"),
      characterIds: this.optionalIds(payload.characterIds, "characterIds"),
      characterDeletes: this.optionalIds(
        payload.characterDeletes,
        "characterDeletes",
      ),
    };
  }

  private authorNotes(value: unknown): AuthorNoteOperation[] | undefined {
    try {
      return parseAuthorNoteOperations(value);
    } catch (error) {
      if (error instanceof AuthorNoteError) throw error;
      throw new this.PayloadError(
        error instanceof Error ? error.message : "Invalid author note domain",
      );
    }
  }

  private idempotencyKey(value: unknown): string | undefined {
    if (value === undefined) return undefined;
    const key = this.id(value, "idempotencyKey");
    if (key.length > 128) {
      throw new this.PayloadError(
        "idempotencyKey must be at most 128 characters",
      );
    }
    return key;
  }

  public validate(rawPayload: unknown): NormalizedSqlCommit {
    const payload = this.object(rawPayload, "Sync payload");
    const idempotencyKey = this.idempotencyKey(payload.idempotencyKey);
    return {
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      replaceAll: Boolean(payload.replaceAll),
      action: this.action(payload.action),
      baseRevision: this.position(payload.baseRevision, "baseRevision"),
      ...this.root(payload.root),
      ...this.pluginStorage(payload.pluginStorage),
      authorNotes: this.authorNotes(payload.authorNotes),
      presets: this.presets(payload.presets),
      modules: this.modules(payload.modules),
      plugins: this.plugins(payload.plugins),
      ...this.entities(payload),
    };
  }
}

export function createSqlCommitValidator(
  options: SqlCommitValidatorOptions,
): SqlCommitValidator {
  const { PayloadError, maxIdLength = 4000 } = options;
  if (typeof PayloadError !== "function") {
    throw new TypeError("PayloadError must be an error constructor");
  }
  const parser = new SqlCommitParser(PayloadError, maxIdLength);
  return parser.validate.bind(parser);
}
