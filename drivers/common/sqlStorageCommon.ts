"use strict";

import type { NormalizedSqlCommit } from "../../shared/protocol/src/sqlCommit.ts";
import type { PluginMetadata } from "../../shared/protocol/domain/pluginTypes.ts";
import type { JsonObject, JsonValue } from "../../shared/protocol/json.ts";
import { parseJsonObject } from "../../shared/protocol/jsonValue.ts";
import type {
  ExternalSyncTransaction,
  MessageAttributeRow,
  MessageGenerationRow,
  MessagePromptInfoRow,
  MessagePromptItemRow,
  MessagePromptToggleRow,
  PluginRecordRow,
  SyncOptions,
  SyncProgressCallback,
} from "./relationalRows.ts";
import { pluginMetadataSchema } from "./domainSchemas.ts";
import { pluginApiVersion } from "./relationalRows.ts";
import {
  createSqlStorageHelpers,
  type SqlStorageHelpers,
} from "./sqlStorageHelpers.ts";
import {
  rebuildSettings,
  type SettingValueRowLike,
} from "../postgres/settingsCodec.ts";

import protocolSettings from "../../shared/protocol/settings.ts";
const {
  DEFERRED_SETTING_KEYS,
  DEFERRED_STARTUP_SETTING_KEYS,
  PROMPT_SETTING_KEYS,
  LEGACY_PERSONA_MIRROR_KEYS,
  DOMAIN_STORE_SETTING_KEYS,
  NON_SETTINGS_ROOT_KEYS,
  BOOTSTRAP_SETTING_KEYS,
} = protocolSettings;
const SETTINGS_STORE_EXCLUDED_KEYS: readonly string[] = [
  ...new Set([...NON_SETTINGS_ROOT_KEYS, ...DOMAIN_STORE_SETTING_KEYS]),
];

/** A single row as returned by any of the supported SQL drivers. */
type SqlRow = JsonObject;
/** Rows of one related table, grouped by their owner key. */
type SqlRowGroups = Map<unknown, SqlRow[]>;
/** Related rows handed to a domain rebuild callback, keyed by relation name. */
type RelatedRows = JsonObject;
/** Legacy module object still stored inside the old `modules` root setting. */
type LegacyModuleRecord = SqlRow & { id: string };

function toLegacyModule(value: unknown): LegacyModuleRecord | null {
  const record = parseJsonObject(value);
  if (!record || typeof record.id !== "string") return null;
  return { ...record, id: record.id };
}

function mergeLegacyModulesIntoPayload(
  payload: NormalizedSqlCommit,
  legacyModules: unknown,
): void {
  if (!payload.modules || !Array.isArray(legacyModules)) return;
  const modules = legacyModules.flatMap((value: unknown) => {
    const module = toLegacyModule(value);
    return module ? [module] : [];
  });
  const deleted = new Set<string>(payload.modules.deletes);
  const changed = new Set<string>(
    payload.modules.upserts.map((entry) => entry.id),
  );
  const inferredOrder: string[] = [
    ...modules.map((module) => module.id).filter((id) => !deleted.has(id)),
    ...payload.modules.upserts
      .map((entry) => entry.id)
      .filter((id) => !deleted.has(id)),
  ];
  const order: string[] = payload.modules.order || [...new Set(inferredOrder)];
  const positions = new Map<string, number>(
    order.map((id, position): [string, number] => [id, position]),
  );
  const migrated = modules.flatMap((module) => {
    if (deleted.has(module.id) || changed.has(module.id)) return [];
    return [
      { id: module.id, position: positions.get(module.id) || 0, data: module },
    ];
  });
  payload.modules.upserts = [...migrated, ...payload.modules.upserts];
  payload.modules.order = order;
  if (!payload.rootDeletes.includes("modules")) {
    payload.rootDeletes.push("modules");
  }
}

/** Settings snapshot plus its content hash, as each vendor returns it. */
type SettingSnapshot = { settings: SqlRow; hash: string };
/** Chat row as loaded by a vendor, with its message rows attached. */
type ChatGraph = SqlRow & { message: JsonValue[] };
type PluginsSnapshot = { plugins: PluginMetadata[]; hash: string };
type PluginCustomStorageSnapshot = {
  pluginCustomStorage: SqlRow;
  hash: string;
};
type ModuleSnapshot = { modules: SqlRow[]; hash: string };
type BootstrapSnapshot = { database: SqlRow; hash: string };
type SettingCollectionResult = SqlRow & { hash: string };
type SettingKeyResult = {
  key: string;
  value: unknown;
  exists: boolean;
  hash: string;
};

class SqlStorageBase {
  declare objectCacheEnabled: boolean;
  declare pluginsCache: PluginsSnapshot | null;
  declare pluginCustomStorageCache: PluginCustomStorageSnapshot | null;
  declare bootstrapCache: BootstrapSnapshot | null;
  declare bootstrapCachePromise: Promise<BootstrapSnapshot> | null;
  declare bootstrapCacheGeneration: number;
  declare enabled: boolean;
  declare loadSettingKeys: (keys: readonly string[]) => Promise<SettingSnapshot>;
  declare loadPlugins: (options?: { pluginId?: string }) => Promise<PluginsSnapshot>;
  declare loadPluginCustomStorage: () => Promise<PluginCustomStorageSnapshot>;
  declare loadChat: (
    chatId?: string,
    options?: unknown,
  ) => Promise<ChatGraph | null>;
  declare loadModuleRecords?: () => Promise<ModuleSnapshot | null>;

  constructor() {
    this.objectCacheEnabled = process.env.RISUAI_SQL_OBJECT_CACHE === "1";
    this.pluginsCache = null;
    this.pluginCustomStorageCache = null;
    // Bootstrap is on every application's critical path, so keep this
    // compact settings snapshot regardless of the optional general object
    // cache. It is invalidated only by writes to bootstrap setting keys.
    this.bootstrapCache = null;
    this.bootstrapCachePromise = null;
    this.bootstrapCacheGeneration = 0;
  }

  invalidatePluginsCache(): void {
    this.pluginsCache = null;
  }

  invalidatePluginCustomStorageCache(): void {
    this.pluginCustomStorageCache = null;
  }

  invalidateBootstrapCache(changedKeys?: string[]): void {
    if (
      Array.isArray(changedKeys) &&
      !changedKeys.some((key) =>
        BOOTSTRAP_SETTING_KEYS.some((knownKey) => knownKey === key),
      )
    ) {
      return;
    }
    this.bootstrapCacheGeneration += 1;
    this.bootstrapCache = null;
    this.bootstrapCachePromise = null;
  }

  async loadChatMessages(chatId?: string): Promise<JsonValue[]> {
    const chat = await this.loadChat(chatId);
    return chat ? chat.message : [];
  }

  async loadPluginsData(): Promise<
    PluginsSnapshot & PluginCustomStorageSnapshot
  > {
    const [pluginsResult, storageResult] = await Promise.all([
      this.loadPlugins(),
      this.loadPluginCustomStorage(),
    ]);
    return {
      plugins: pluginsResult.plugins,
      pluginCustomStorage: storageResult.pluginCustomStorage,
      hash: `${pluginsResult.hash}:${storageResult.hash}`,
    };
  }

  async loadBootstrapData(): Promise<BootstrapSnapshot> {
    if (this.bootstrapCache) return this.bootstrapCache;
    if (this.bootstrapCachePromise != null) return this.bootstrapCachePromise;

    const generation = this.bootstrapCacheGeneration;
    const pending: Promise<BootstrapSnapshot> = this.loadSettingKeys(
      BOOTSTRAP_SETTING_KEYS,
    )
      .then(({ settings, hash }) => {
        const result: BootstrapSnapshot = { database: settings, hash };
        if (generation === this.bootstrapCacheGeneration) {
          this.bootstrapCache = result;
        }
        return result;
      })
      .finally(() => {
        if (this.bootstrapCachePromise === pending) {
          this.bootstrapCachePromise = null;
        }
      });
    this.bootstrapCachePromise = pending;
    return pending;
  }

  async warmBootstrapCache(): Promise<void> {
    if (!this.enabled) return;
    await this.loadBootstrapData();
  }

  async loadPersonas(): Promise<SettingCollectionResult> {
    return this.loadSettingCollection("personas", "personas");
  }

  async loadLorebooks(): Promise<SettingCollectionResult> {
    return this.loadSettingCollection("loreBook", "loreBook");
  }

  async loadModules(): Promise<SettingCollectionResult> {
    if (typeof this.loadModuleRecords === "function") {
      const records = await this.loadModuleRecords();
      if (records) return records;
    }
    return this.loadSettingCollection("modules", "modules");
  }

  async loadSettingCollection(
    settingKey: string,
    resultKey: string,
  ): Promise<SettingCollectionResult> {
    const { settings, hash } = await this.loadSettingKeys([settingKey]);
    return { [resultKey]: settings[settingKey] || [], hash };
  }

  async loadPrompts(): Promise<SettingCollectionResult> {
    const { settings, hash } = await this.loadSettingKeys(PROMPT_SETTING_KEYS);
    return { prompts: settings, hash };
  }

  async loadScripts(): Promise<SettingCollectionResult> {
    const { settings, hash } = await this.loadSettingKeys(["globalscript"]);
    return { globalscript: settings.globalscript || [], hash };
  }

  async loadSettingKey(key: string): Promise<SettingKeyResult> {
    const { settings, hash } = await this.loadSettingKeys([key]);
    const exists = Object.hasOwn(settings, key);
    return { key, value: exists ? settings[key] : null, exists, hash };
  }
}

function groupRows<TRow extends SqlRow>(
  rows: readonly TRow[],
  key: string,
): Map<unknown, TRow[]> {
  const grouped = new Map<unknown, TRow[]>();
  for (const row of rows) {
    const id = row[key];
    const items = grouped.get(id) || [];
    items.push(row);
    grouped.set(id, items);
  }
  return grouped;
}

function groupMessageRows<
  T extends { chat_id: string; message_id: string },
>(rows: readonly T[]): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const key = `${row.chat_id}\0${row.message_id}`;
    const items = grouped.get(key) || [];
    items.push(row);
    grouped.set(key, items);
  }
  return grouped;
}

/** Chat entry carrying only the columns of the chat shell query. */
type ChatShell = SqlRow & {
  message: SqlRow[];
  messagesLoaded: boolean;
  messagesFullyLoaded: boolean;
  detailsLoaded: boolean;
};

function buildChatShell(row: SqlRow): ChatShell {
  return {
    id: row.id,
    name: row.name || "",
    note: row.note || "",
    folderId: row.folder_id,
    lastDate: row.last_message_time,
    message: [],
    messagesLoaded: false,
    messagesFullyLoaded: false,
    detailsLoaded: false,
  };
}

type CharacterRelationRows = {
  attributes: readonly SqlRow[];
  tags: readonly SqlRow[];
  greetings: readonly SqlRow[];
  biases: readonly SqlRow[];
  emotions: readonly SqlRow[];
  modules: readonly SqlRow[];
  groupMembers: readonly SqlRow[];
  chatFolders: readonly SqlRow[];
  scripts: readonly SqlRow[];
  sdData: readonly SqlRow[];
  assets: readonly SqlRow[];
  lore: readonly SqlRow[];
};
type CharacterRowGroups = Record<keyof CharacterRelationRows, SqlRowGroups>;

function createCharacterRelations({
  attributes,
  tags,
  greetings,
  biases,
  emotions,
  modules,
  groupMembers,
  chatFolders,
  scripts,
  sdData,
  assets,
  lore,
}: CharacterRelationRows): CharacterRowGroups {
  return {
    attributes: groupRows(attributes, "character_id"),
    tags: groupRows(tags, "character_id"),
    greetings: groupRows(greetings, "character_id"),
    biases: groupRows(biases, "character_id"),
    emotions: groupRows(emotions, "character_id"),
    modules: groupRows(modules, "character_id"),
    groupMembers: groupRows(groupMembers, "group_id"),
    chatFolders: groupRows(chatFolders, "character_id"),
    scripts: groupRows(scripts, "character_id"),
    sdData: groupRows(sdData, "character_id"),
    assets: groupRows(assets, "character_id"),
    lore: groupRows(lore, "character_id"),
  };
}

type ChatRelationRows = {
  attributes: readonly SqlRow[];
  suggestions: readonly SqlRow[];
  modules: readonly SqlRow[];
  scriptState: readonly SqlRow[];
  bookmarks: readonly SqlRow[];
  memory: readonly SqlRow[];
  lore: readonly SqlRow[];
};
type ChatRowGroups = Record<keyof ChatRelationRows, SqlRowGroups>;

function createChatRelations({
  attributes,
  suggestions,
  modules,
  scriptState,
  bookmarks,
  memory,
  lore,
}: ChatRelationRows): ChatRowGroups {
  return {
    attributes: groupRows(attributes, "chat_id"),
    suggestions: groupRows(suggestions, "chat_id"),
    modules: groupRows(modules, "chat_id"),
    scriptState: groupRows(scriptState, "chat_id"),
    bookmarks: groupRows(bookmarks, "chat_id"),
    memory: groupRows(memory, "chat_id"),
    lore: groupRows(lore, "chat_id"),
  };
}

type MessageRelationRows = {
  attributes: readonly MessageAttributeRow[];
  generations: readonly MessageGenerationRow[];
  promptInfos: readonly MessagePromptInfoRow[];
  promptToggles: readonly MessagePromptToggleRow[];
  promptItems: readonly MessagePromptItemRow[];
};
type MessageRowGroups = {
  attributes: Map<string, MessageAttributeRow[]>;
  generation: Map<string, MessageGenerationRow>;
  promptInfo: Map<string, MessagePromptInfoRow>;
  promptToggles: Map<string, MessagePromptToggleRow[]>;
  promptItems: Map<string, MessagePromptItemRow[]>;
};

type MessageRelatedRows = {
  attributes: MessageAttributeRow[];
  generation: MessageGenerationRow | null;
  promptInfo: MessagePromptInfoRow | null;
  promptToggles: MessagePromptToggleRow[];
  promptItems: MessagePromptItemRow[];
};

function createMessageRelations({
  attributes,
  generations,
  promptInfos,
  promptToggles,
  promptItems,
}: MessageRelationRows): MessageRowGroups {
  const messageKey = (row: { chat_id: string; message_id: string }) =>
    `${row.chat_id}\0${row.message_id}`;
  return {
    attributes: groupMessageRows(attributes),
    generation: new Map(
      generations.map((row): [string, MessageGenerationRow] => [
        messageKey(row),
        row,
      ]),
    ),
    promptInfo: new Map(
      promptInfos.map((row): [string, MessagePromptInfoRow] => [
        messageKey(row),
        row,
      ]),
    ),
    promptToggles: groupMessageRows(promptToggles),
    promptItems: groupMessageRows(promptItems),
  };
}

/** Rebuilds one message, chat, or character row from its related rows. */
type RebuildRow = (
  row: SqlRow,
  related: RelatedRows,
  options?: { shallow: boolean },
) => SqlRow;

type RebuildMessageRow = (row: SqlRow, related: MessageRelatedRows) => SqlRow;

interface RebuildDatabaseGraphOptions {
  database: SqlRow;
  characters: readonly SqlRow[];
  chats: readonly SqlRow[];
  messages?: readonly SqlRow[];
  characterRelations: Record<string, SqlRowGroups>;
  chatRelations: Record<string, SqlRowGroups>;
  messageRelations?: MessageRowGroups | null;
  rebuildCharacter: RebuildRow;
  rebuildChat: RebuildRow;
  rebuildMessage: RebuildMessageRow;
  shallow?: boolean;
}

/** Reassembles normalized relational rows into the application database graph. */
function buildMessagesByChat(
  messages: readonly SqlRow[],
  messageRelations: MessageRowGroups | null,
  shallow: boolean,
  rebuildMessage: RebuildMessageRow,
): Map<string, SqlRow[]> {
  const result = new Map<string, SqlRow[]>();
  if (shallow || !messageRelations) return result;
  for (const row of messages) {
    const key = `${row.chat_id}\0${row.id}`;
    const related: MessageRelatedRows = {
      attributes: messageRelations.attributes.get(key) || [],
      generation: messageRelations.generation.get(key) || null,
      promptInfo: messageRelations.promptInfo.get(key) || null,
      promptToggles: messageRelations.promptToggles.get(key) || [],
      promptItems: messageRelations.promptItems.get(key) || [],
    };
    const chatId = String(row.chat_id);
    const items = result.get(chatId) || [];
    items.push(rebuildMessage(row, related));
    result.set(chatId, items);
  }
  return result;
}

function relatedWithGroups(
  row: SqlRow,
  groups: Record<string, SqlRowGroups>,
  base: RelatedRows,
): RelatedRows {
  const result: RelatedRows = { ...base };
  for (const [name, grouped] of Object.entries(groups)) {
    result[name] = grouped.get(row.id) || [];
  }
  return result;
}

interface ChatGraphBuild {
  chats: readonly SqlRow[];
  messagesByChat: Map<string, SqlRow[]>;
  relations: Record<string, SqlRowGroups>;
  rebuild: RebuildRow;
  shallow: boolean;
}

interface CharacterGraphBuild {
  characters: readonly SqlRow[];
  chatsByCharacter: Map<string, SqlRow[]>;
  relations: Record<string, SqlRowGroups>;
  rebuild: RebuildRow;
  shallow: boolean;
}

function buildChatsByCharacter(build: ChatGraphBuild): Map<string, SqlRow[]> {
  const result = new Map<string, SqlRow[]>();
  for (const row of build.chats) {
    const related = relatedWithGroups(
      row,
      build.relations,
      { messages: build.messagesByChat.get(String(row.id)) || [] },
    );
    const rebuilt = build.rebuild(row, related);
    rebuilt.messagesLoaded = !build.shallow;
    rebuilt.detailsLoaded = !build.shallow;
    const characterId = String(row.character_id);
    const items = result.get(characterId) || [];
    items.push(rebuilt);
    result.set(characterId, items);
  }
  return result;
}

function buildCharacterRows(build: CharacterGraphBuild): SqlRow[] {
  return build.characters.map((row) => {
    const related = relatedWithGroups(
      row,
      build.relations,
      { chats: build.chatsByCharacter.get(String(row.id)) || [] },
    );
    const rebuilt = build.rebuild(row, related, { shallow: build.shallow });
    rebuilt.detailsLoaded = !build.shallow;
    return rebuilt;
  });
}

function rebuildDatabaseGraph(options: RebuildDatabaseGraphOptions): SqlRow {
  const {
    database,
    characters,
    chats,
    messages = [],
    characterRelations,
    chatRelations,
    messageRelations = null,
    rebuildCharacter,
    rebuildChat,
    rebuildMessage,
    shallow = false,
  } = options;
  const messagesByChat = buildMessagesByChat(
    messages,
    messageRelations,
    shallow,
    rebuildMessage,
  );
  const chatsByCharacter = buildChatsByCharacter({
    chats,
    messagesByChat,
    relations: chatRelations,
    rebuild: rebuildChat,
    shallow,
  });
  database.characters = buildCharacterRows({
    characters,
    chatsByCharacter,
    relations: characterRelations,
    rebuild: rebuildCharacter,
    shallow,
  });
  return database;
}

// Vendor-neutral row mappers shared across SQL drivers.
// SQL 드라이버 간에 공유하는 벤더 중립 행 매퍼.

/** Extension columns of one `system.plugin_values`-backed plugin record. */
function pluginExtensionData(data: unknown): SqlRow {
  const source = parseJsonObject(data) ?? {};
  return {
    arguments: source.arguments || {},
    realArg: source.realArg || {},
    customLink: source.customLink || [],
    argMeta: source.argMeta || {},
    allowedIPC: source.allowedIPC || [],
  };
}

/** Rebuilds plugin metadata from its record rows and extension values. */
function rebuildPluginRecords(
  records: readonly PluginRecordRow[],
  valueRows: readonly SettingValueRowLike[],
): PluginMetadata[] {
  const extension: SqlRow = rebuildSettings(
    records.map((row) => ({ key: row.plugin_id })),
    valueRows,
  );
  return records.map((row) => {
    const rawExtension = extension[row.plugin_id];
    if (
      !rawExtension ||
      typeof rawExtension !== "object" ||
      Array.isArray(rawExtension)
    ) {
      throw new Error(`Invalid plugin extension payload: ${row.plugin_id}`);
    }
    return pluginMetadataSchema.parse({
      ...rawExtension,
      id: row.plugin_id,
      position: Number(row.position),
      name: row.name,
      displayName: row.display_name ?? undefined,
      version: pluginApiVersion(row.api_version),
      versionOfPlugin: row.plugin_version ?? undefined,
      updateURL: row.update_url ?? undefined,
      enabled: Boolean(row.enabled),
    });
  });
}

/** Pattern the database explorer accepts for table and column names. */
const DB_EXPLORER_IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Builds the database-explorer identifier validator with vendor-specific error wording.
 * 벤더별 에러 타입과 문구로 데이터베이스 탐색기 식별자 검증기를 만든다.
 */
function createDbExplorerIdentifierValidator(options: {
  PayloadError: new (message?: string) => Error;
  tooLong: (field: string) => string;
  invalid: (field: string) => string;
}): (value: unknown, field: string) => string {
  return (value, field) => {
    if (typeof value !== "string" || value.length === 0 || value.length > 128) {
      throw new options.PayloadError(options.tooLong(field));
    }

    const parts = value.split(".");
    if (parts.length === 1 && DB_EXPLORER_IDENTIFIER_PATTERN.test(parts[0])) {
      return value;
    }

    if (
      parts.length === 2 &&
      DB_EXPLORER_IDENTIFIER_PATTERN.test(parts[0]) &&
      DB_EXPLORER_IDENTIFIER_PATTERN.test(parts[1])
    ) {
      return value;
    }

    throw new options.PayloadError(options.invalid(field));
  };
}

/** Scalar columns shared by every vendor's settings row. */
type ScalarSettingColumns<TBoolean> = {
  text_val: string | null;
  num_val: number | null;
  bool_val: TBoolean | null;
};

/** Scalar settings row shared by every vendor, with a vendor boolean column. */
type ScalarSettingRow<TBoolean> = ScalarSettingColumns<TBoolean> & {
  key: string;
};

/**
 * Builds scalar setting column mappers around a vendor's boolean encoding.
 * 벤더별 불리언 인코딩에 맞춘 스칼라 설정 컬럼 매퍼를 만든다.
 */
function createSettingColumnMappers<TBoolean>(options: {
  encodeBool: (value: boolean) => TBoolean;
  decodeBool: (value: TBoolean) => unknown;
  /** Drivers that hand `num_val` back as a string need `Number`. */
  decodeNumber?: (value: number) => unknown;
}) {
  function mapSettingValueToColumns(
    value: unknown,
  ): ScalarSettingColumns<TBoolean> {
    if (typeof value === "boolean") {
      return {
        text_val: null,
        num_val: null,
        bool_val: options.encodeBool(value),
      };
    }

    if (typeof value === "number" && Number.isFinite(value)) {
      return { text_val: null, num_val: value, bool_val: null };
    }

    if (typeof value === "string") {
      return { text_val: value, num_val: null, bool_val: null };
    }

    return { text_val: null, num_val: null, bool_val: null };
  }

  function mapColumnsToSettingValue(
    row: Omit<ScalarSettingRow<TBoolean>, "key">,
  ): unknown {
    if (row.bool_val !== null) return options.decodeBool(row.bool_val);
    if (row.num_val !== null) {
      return options.decodeNumber
        ? options.decodeNumber(row.num_val)
        : row.num_val;
    }

    if (row.text_val === null) return null;
    const text = row.text_val;
    if (text.startsWith("{") || text.startsWith("[") || text === "null") {
      try {
        return JSON.parse(text);
      } catch {
        return text;
      }
    }

    return text;
  }

  return { mapSettingValueToColumns, mapColumnsToSettingValue };
}

// Vendor-neutral sync helpers shared across SQL drivers.
// SQL 드라이버 간에 공유하는 벤더 중립 sync 헬퍼.

/** Progress sink of `sync`, accepting both the legacy and current option form. */
type SyncProgressOptions = SyncOptions & {
  onProgress?: SyncProgressCallback;
};

function readSyncProgress(
  options: SyncProgressOptions | SyncProgressCallback,
): SyncProgressCallback | null {
  if (typeof options === "function") return options;
  return options.onProgress ?? null;
}

/** Reused transaction context supplied by the storage-sync importer. */
type TransactionSyncOptions<TClient> = SyncOptions & {
  externalTransaction?: ExternalSyncTransaction<TClient>;
};

function readExternalTransaction<TClient>(
  options: TransactionSyncOptions<TClient> | SyncProgressCallback,
): ExternalSyncTransaction<TClient> | null {
  if (typeof options === "function") return null;
  return options.externalTransaction ?? null;
}

/** Chats whose message rows changed in this sync, for `last_message_time`. */
function collectAffectedMessageChatIds(payload: {
  messages?: readonly { chatId: string }[];
  messageDeletes?: readonly { chatId: string }[];
}): Set<string> {
  return new Set<string>([
    ...(payload.messages || []).map((item) => item.chatId),
    ...(payload.messageDeletes || []).map((item) => item.chatId),
  ]);
}

/** Author-note summary carried by the sync result and the stored receipt. */
function summarizeAuthorNotes<
  TNote extends { id: string; contentHash: string; updatedAt: unknown },
>(
  authorNotes: readonly TNote[],
): { id: string; contentHash: string; updatedAt: TNote["updatedAt"] }[] {
  return authorNotes.map(({ id, contentHash, updatedAt }) => ({
    id,
    contentHash,
    updatedAt,
  }));
}

/** Cache invalidations implied by an already committed sync payload. */
function resolveSyncCacheInvalidation(payload: {
  plugins?: unknown;
  rootUpserts?: readonly { key: string }[];
  rootDeletes?: readonly string[];
}): {
  plugins: boolean;
  pluginCustomStorage: boolean;
  bootstrapKeys: string[];
} {
  const changedKeys = (payload.rootUpserts || []).map((row) => row.key);
  const rootDeletes = payload.rootDeletes || [];
  return {
    plugins:
      Boolean(payload.plugins) ||
      changedKeys.includes("plugins") ||
      rootDeletes.includes("plugins"),
    pluginCustomStorage:
      changedKeys.includes("pluginCustomStorage") ||
      rootDeletes.includes("pluginCustomStorage"),
    bootstrapKeys: [...changedKeys, ...rootDeletes],
  };
}

/** Drops the caches a committed sync payload invalidated. */
function invalidateSyncCaches(
  storage: SqlStorageBase,
  payload: Parameters<typeof resolveSyncCacheInvalidation>[0],
): void {
  const invalidation = resolveSyncCacheInvalidation(payload);
  if (invalidation.plugins) storage.invalidatePluginsCache();
  if (invalidation.pluginCustomStorage) {
    storage.invalidatePluginCustomStorageCache();
  }

  storage.invalidateBootstrapCache(invalidation.bootstrapKeys);
}

/** Compact change counts reported by `sync`. */
type SyncChangeCounts = {
  root: number;
  characters: number;
  chats: number;
  messages: number;
};

/** Author-note summary carried by the sync result and the stored receipt. */
type AuthorNoteSummary<TNote extends { updatedAt: unknown }> = {
  id: string;
  contentHash: string;
  updatedAt: TNote["updatedAt"];
};

/** Standard `sync` result: revision, author-note summary, change counts. */
type SyncResult<TNote extends { updatedAt: unknown }> = {
  revision: number;
  authorNotes: AuthorNoteSummary<TNote>[];
  changed: SyncChangeCounts;
};

/** Standard `sync` result with the compact change counts clients read. */
function buildSyncResult<
  TNote extends { id: string; contentHash: string; updatedAt: unknown },
>(options: {
  payload: {
    rootUpserts: readonly JsonValue[];
    rootDeletes: readonly JsonValue[];
    characters?: readonly JsonValue[];
    chats?: readonly JsonValue[];
    messages?: readonly JsonValue[];
  };
  revision: number;
  authorNotes: readonly TNote[];
  extra?: JsonObject;
}): SyncResult<TNote> {
  const { payload } = options;
  return {
    revision: options.revision,
    authorNotes: summarizeAuthorNotes(options.authorNotes),
    changed: {
      root: payload.rootUpserts.length + payload.rootDeletes.length,
      characters: (payload.characters || []).length,
      chats: (payload.chats || []).length,
      messages: (payload.messages || []).length,
    },
    ...(options.extra ?? {}),
  };
}

/**
 * Builds a `sync` result for vendors that do not report change counts.
 * 변경 카운트를 보고하지 않는 벤더용 `sync` 결과를 만든다.
 */
function buildRevisionResult<
  TNote extends { id: string; contentHash: string; updatedAt: unknown },
>(options: {
  revision: number;
  authorNotes: readonly TNote[];
  extra?: JsonObject;
}): { revision: number; authorNotes: AuthorNoteSummary<TNote>[] } {
  return {
    revision: options.revision,
    authorNotes: summarizeAuthorNotes(options.authorNotes),
    ...(options.extra ?? {}),
  };
}

export {
  DEFERRED_SETTING_KEYS,
  DEFERRED_STARTUP_SETTING_KEYS,
  PROMPT_SETTING_KEYS,
  LEGACY_PERSONA_MIRROR_KEYS,
  DOMAIN_STORE_SETTING_KEYS,
  SETTINGS_STORE_EXCLUDED_KEYS,
  BOOTSTRAP_SETTING_KEYS,
  SqlStorageBase,
  createSqlStorageHelpers,
  groupRows,
  groupMessageRows,
  buildChatShell,
  createCharacterRelations,
  createChatRelations,
  createMessageRelations,
  rebuildDatabaseGraph,
  mergeLegacyModulesIntoPayload,
  pluginExtensionData,
  rebuildPluginRecords,
  createSettingColumnMappers,
  createDbExplorerIdentifierValidator,
  readSyncProgress,
  readExternalTransaction,
  collectAffectedMessageChatIds,
  summarizeAuthorNotes,
  resolveSyncCacheInvalidation,
  invalidateSyncCaches,
  buildSyncResult,
  buildRevisionResult,
};

export type {
  SqlStorageHelpers,
  ScalarSettingColumns,
  ScalarSettingRow,
  SyncChangeCounts,
  SyncResult,
};
