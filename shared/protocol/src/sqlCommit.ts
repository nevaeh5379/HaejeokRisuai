import { z } from "zod";
import type { PresetFields } from "../domain/preset.ts";
import type { RisuModule } from "../domain/modules.ts";
import {
  createSqlCommitPayloadSchema,
  type ParsedSqlCommitPayload,
  type SqlCharacterData,
  type SqlChatData,
  type SqlMessageData,
  type SqlPluginData,
} from "./sqlCommitPayloadSchemas.ts";

export type {
  SqlCharacterData,
  SqlChatData,
  SqlMessageData,
  SqlPluginData,
} from "./sqlCommitPayloadSchemas.ts";

/**
 * Reads one own property from an opaque object.
 * 불투명한 객체에서 자체 속성 하나를 읽는다.
 */
function opaqueProperty(obj: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(obj, key)?.value;
}

export interface SqlSettingUpsert {
  key: string;
  value: unknown;
}

export interface SqlCharacterUpsert {
  id: string;
  position: number;
  data: SqlCharacterData;
}

export interface SqlCharacterTouch {
  id: string;
  lastInteraction: number;
}

export interface SqlChatUpsert {
  id: string;
  characterId: string;
  position: number;
  data: SqlChatData;
}

export interface SqlMessageUpsert {
  id: string;
  chatId: string;
  position: number;
  data: SqlMessageData;
}

export interface SqlPresetUpsert {
  id: string;
  position?: number;
  /** Preset document payload. 프리셋 문서 페이로드. */
  data: Partial<PresetFields>;
}

export interface SqlModuleUpsert {
  id: string;
  position?: number;
  /** Module document payload. 모듈 문서 페이로드. */
  data: Partial<RisuModule>;
}

export interface SqlPluginUpsert {
  id: string;
  position?: number;
  /** Plugin metadata payload without its script. 스크립트를 제외한 플러그인 메타데이터 페이로드. */
  data: SqlPluginData;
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

const actionSchema = z.string().min(1).max(64);

class SqlCommitParser {
  private readonly PayloadError: PayloadErrorConstructor;
  private readonly payloadSchema: ReturnType<
    typeof createSqlCommitPayloadSchema
  >;

  constructor(PayloadError: PayloadErrorConstructor, maxIdLength: number) {
    this.PayloadError = PayloadError;
    this.payloadSchema = createSqlCommitPayloadSchema(maxIdLength);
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

  private root(section: ParsedSqlCommitPayload["root"]): {
    rootUpserts: SqlSettingUpsert[];
    rootDeletes: string[];
  } {
    const upserts = section?.upserts ?? [];
    const deletes = section?.deletes ?? [];
    for (const row of upserts) this.rejectReservedRoot("UPSERT", row.key);
    for (const key of deletes) this.rejectReservedRoot("DELETE", key);
    return {
      rootUpserts: upserts.map((row) => ({
        key: row.key,
        value: opaqueProperty(row, "value"),
      })),
      rootDeletes: deletes,
    };
  }

  private pluginStorage(section: ParsedSqlCommitPayload["pluginStorage"]): {
    pluginStorageUpserts: SqlSettingUpsert[];
    pluginStorageDeletes: string[];
    pluginStorageClear: boolean;
  } {
    return {
      pluginStorageUpserts: (section?.upserts ?? []).map((row) => ({
        key: row.key,
        value: opaqueProperty(row, "value"),
      })),
      pluginStorageDeletes: section?.deletes ?? [],
      pluginStorageClear: section?.clear ?? false,
    };
  }

  private presets(
    section: ParsedSqlCommitPayload["presets"],
  ): NormalizedSqlCommit["presets"] {
    if (section === undefined) return undefined;
    return {
      upserts: (section.upserts ?? []).map((row) => ({
        id: row.id,
        position: row.position,
        data: row.data,
      })),
      deletes: section.deletes ?? [],
      order: section.order,
      activeId: section.activeId,
    };
  }

  private modules(
    section: ParsedSqlCommitPayload["modules"],
  ): NormalizedSqlCommit["modules"] {
    if (section === undefined) return undefined;
    return {
      upserts: (section.upserts ?? []).map((row) => ({
        id: row.id,
        position: row.position,
        data: row.data,
      })),
      deletes: section.deletes ?? [],
      order: section.order,
    };
  }

  private plugins(
    section: ParsedSqlCommitPayload["plugins"],
  ): NormalizedSqlCommit["plugins"] {
    if (section === undefined) return undefined;
    const upserts = (section.upserts ?? []).map((row, index) => {
      if (Object.hasOwn(row.data, "script")) {
        throw new this.PayloadError(
          `plugins.upserts[${index}].data.script must be written through plugins.scripts`,
        );
      }
      return { id: row.id, position: row.position, data: row.data };
    });
    return {
      upserts,
      deletes: section.deletes ?? [],
      order: section.order,
      scripts: section.scripts?.map((row) => ({
        id: row.id,
        script: row.script,
      })),
      enabled: section.enabled?.map((row) => ({
        id: row.id,
        enabled: row.enabled,
      })),
    };
  }

  private entities(payload: ParsedSqlCommitPayload): Pick<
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
      characters: (payload.characters ?? []).map((row) => ({
        id: row.id,
        position: row.position,
        data: row.data,
      })),
      characterTouches: (payload.characterTouches ?? []).map((row) => ({
        id: row.id,
        lastInteraction: row.lastInteraction,
      })),
      chats: (payload.chats ?? []).map((row) => ({
        id: row.id,
        characterId: row.characterId,
        position: row.position,
        data: row.data,
      })),
      messages: (payload.messages ?? []).map((row) => ({
        id: row.id,
        chatId: row.chatId,
        position: row.position,
        data: row.data,
      })),
      chatManifests: (payload.chatManifests ?? []).map((row) => ({
        characterId: row.characterId,
        ids: row.ids ?? [],
      })),
      messageManifests: (payload.messageManifests ?? []).map((row) => ({
        chatId: row.chatId,
        ids: row.ids ?? [],
      })),
      messageDeletes: payload.messageDeletes?.map((row) => ({
        chatId: row.chatId,
        ids: row.ids ?? [],
      })),
      chatDeletes: payload.chatDeletes,
      characterIds: payload.characterIds,
      characterDeletes: payload.characterDeletes,
    };
  }

  private authorNotes(
    value: ParsedSqlCommitPayload["authorNotes"],
  ): AuthorNoteOperation[] | undefined {
    try {
      return parseAuthorNoteOperations(value);
    } catch (error) {
      if (error instanceof AuthorNoteError) throw error;
      throw new this.PayloadError(
        error instanceof Error ? error.message : "Invalid author note domain",
      );
    }
  }

  private action(value: string | undefined): string | undefined {
    const parsed = actionSchema.safeParse(value);
    return parsed.success ? parsed.data : undefined;
  }

  public validate(rawPayload: unknown): NormalizedSqlCommit {
    const parsed = this.payloadSchema.safeParse(rawPayload);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const location =
        issue.path.length > 0 ? issue.path.map(String).join(".") : "payload";
      throw new this.PayloadError(`${location}: ${issue.message}`);
    }
    const payload = parsed.data;
    const authorNotes = this.authorNotes(payload.authorNotes);
    return {
      ...(payload.idempotencyKey === undefined
        ? {}
        : { idempotencyKey: payload.idempotencyKey }),
      replaceAll: payload.replaceAll ?? false,
      action: this.action(payload.action),
      baseRevision: payload.baseRevision,
      ...this.root(payload.root),
      ...this.pluginStorage(payload.pluginStorage),
      authorNotes,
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
