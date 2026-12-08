import { sql } from "kysely";
import { createHash } from "node:crypto";
import {
  CHARACTER_KEYS,
  type CharacterFields,
} from "../../../../shared/protocol/domain/character.ts";
import type { ChatFields } from "../../../../shared/protocol/domain/chat.ts";
import type {
  Message,
  customscript,
} from "../../../../shared/protocol/domain/database.ts";
import type { ModuleUpdate } from "../../../../shared/protocol/domain/module.ts";
import type {
  PluginMetadata,
  PluginScript,
  PluginStorageRecord,
  PluginStorageValue,
} from "../../../../shared/protocol/domain/pluginTypes.ts";
import type { PresetFields } from "../../../../shared/protocol/domain/preset.ts";
import { PRESET_SETTING_KEYS } from "../../../../shared/protocol/domain/presetSchema.ts";
import type { SqlCommit, SqlCommitResult } from "../../../../shared/protocol/src/sqlCommit.ts";
import type { PostgresStorage } from "../../../../drivers/postgres/storage.ts";
import type {
  SqlChatBranchGraphData,
  SqlChatBranchGraphPage,
  SqlChatBranchSummary,
  SqlCreateChatBranchInput,
  SqlDatabaseSnapshotResult,
  SqlMessagePage,
} from "../../../../shared/storage/src/sqlStorage.ts";

const ALL_CHAT_KEYS: [keyof ChatFields, ...(keyof ChatFields)[]] = [
  "id",
  "characterId",
  "position",
  "lastDate",
  "activeBranchId",
  "note",
  "globalAuthorNoteId",
  "name",
  "localLore",
  "sdData",
  "supaMemoryData",
  "hypaV2Data",
  "lastMemory",
  "suggestMessages",
  "isStreaming",
  "activeStreamingDisplayOptimizationMode",
  "scriptstate",
  "modules",
  "bindedPersona",
  "fmIndex",
  "hypaV3Data",
  "folderId",
  "bookmarks",
  "useLocallySetGlobalVariables",
  "GLGlobalVariables",
  "onboardingDone",
  "btwSessions",
  "activeBtwSessionId",
];

const ALL_PRESET_KEYS: [keyof PresetFields, ...(keyof PresetFields)[]] = [
  "id",
  "position",
  "name",
  "image",
  ...PRESET_SETTING_KEYS,
];

const ALL_CHARACTER_KEYS = CHARACTER_KEYS as unknown as [
  keyof CharacterFields,
  ...(keyof CharacterFields)[],
];

function stableHash(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(value) ?? "")
    .digest("hex");
}

/**
 * Metadata carried alongside a wrapped {@link PostgresStorage} instance.
 */
export interface ServerSqlAdapterMeta {
  connectionString?: string;
  poolMax?: number;
}

/**
 * Node-server compatibility facade over {@link PostgresStorage} (`ISqlStorage`).
 * Delegates all domain operations to the `ISqlStorage` contract while providing
 * HTTP route read/write methods and asset-catalog queries required by
 * `backend/runtimes/node/server.ts`.
 */
export class ServerSqlStorageAdapter {
  readonly storage: PostgresStorage;
  readonly connectionString: string;
  readonly poolMax: number;

  constructor(storage: PostgresStorage, meta: ServerSqlAdapterMeta = {}) {
    this.storage = storage;
    this.connectionString = meta.connectionString ?? "";
    this.poolMax = meta.poolMax ?? 10;
  }

  /** Whether the underlying SQL storage is initialized and active. */
  get enabled(): boolean {
    return this.storage.isEnabled();
  }

  /** Underlying Kysely instance for server-side staging and asset catalog queries. */
  get db() {
    return this.storage.db;
  }

  /** Initializes the underlying SQL storage. */
  async initialize(): Promise<boolean> {
    return this.storage.init();
  }

  /** Closes the underlying SQL storage. */
  async close(): Promise<void> {
    return this.storage.close();
  }

  /** Returns the current storage revision and initialization state. */
  async getState() {
    return this.storage.getState();
  }

  /** Returns the storage sync summary counts. */
  async getStorageSyncSummary() {
    return this.storage.getStorageSyncSummary();
  }

  /** Commits a revision-guarded SQL payload. */
  async sync(payload: unknown, _options?: unknown): Promise<SqlCommitResult> {
    return this.storage.commit(payload as SqlCommit);
  }

  /** Exports a full legacy-compatible database snapshot. */
  async exportDatabaseSnapshot(): Promise<SqlDatabaseSnapshotResult | null> {
    return this.storage.exportSnapshot();
  }

  /** Composes startup state, settings, and lightweight character list rows. */
  async loadStartupData() {
    const state = await this.storage.getState();
    const keys = await this.storage.setting.keys();
    const settingsMap =
      keys.length > 0 ? await this.storage.setting.getMany(keys) : new Map();
    const settings: Record<string, unknown> = {};
    for (const [k, v] of settingsMap.entries()) settings[k] = v;
    const count = await this.storage.character.count();
    const characters =
      count > 0
        ? await this.storage.character.list({ offset: 0, limit: count })
        : [];
    return {
      status: state.initialized ? ("ready" as const) : ("uninitialized" as const),
      revision: state.revision,
      initialized: state.initialized,
      settings,
      characters,
    };
  }

  /** Lists all root setting keys. */
  async listSettingKeys(): Promise<string[]> {
    return this.storage.setting.keys();
  }

  /** Loads a single root setting value by key with existence and hash metadata. */
  async loadSettingKey(key: string): Promise<{
    exists: boolean;
    key: string;
    value: unknown;
    hash: string;
  }> {
    const value = await this.storage.setting.get(key);
    return {
      exists: value !== undefined,
      key,
      value,
      hash: stableHash(value),
    };
  }

  /** Updates a root setting value. */
  async updateSetting(
    key: string,
    value: unknown,
  ): Promise<{ revision: number }> {
    await this.storage.setting.set(key, value);
    return { revision: this.storage.getRevision() };
  }

  /** Deletes a root setting key. */
  async deleteSetting(key: string): Promise<{ revision: number }> {
    await this.storage.setting.delete(key);
    return { revision: this.storage.getRevision() };
  }

  /** Lists all stored bot preset summaries. */
  async listBotPresets() {
    const started = Date.now();
    const count = await this.storage.preset.count();
    const rows =
      count > 0
        ? await this.storage.preset.list(
            { offset: 0, limit: count },
            "name",
            "image",
            "apiType",
            "aiModel",
          )
        : [];
    const presets = rows.map((row) => ({
      id: row.id,
      position: row.position,
      name: row.name,
      image: row.image ?? "",
      apiType: row.apiType ?? "",
      aiModel: row.aiModel ?? "",
      hash: stableHash(row),
    }));
    return { presets, hash: stableHash(presets), queryMs: Date.now() - started };
  }

  /** Loads a single bot preset by ID. */
  async loadBotPreset(id: string) {
    const started = Date.now();
    try {
      const preset = await this.storage.preset.read(id, ...ALL_PRESET_KEYS);
      return { preset, hash: stableHash(preset), queryMs: Date.now() - started };
    } catch {
      return null;
    }
  }

  /** Creates or updates a bot preset. */
  async saveBotPreset(
    preset: Partial<PresetFields> & { id?: string },
    _position?: number,
  ) {
    if (preset.id) {
      await this.storage.preset.update(preset.id, preset);
    } else {
      const created = await this.storage.preset.create(preset.name ?? "Preset");
      await this.storage.preset.update(created.id, preset);
    }
    return { revision: this.storage.getRevision() };
  }

  /** Loads all personas via `ISqlStorage.persona`. */
  async loadPersonas() {
    const count = await this.storage.persona.count();
    const list =
      count > 0
        ? await this.storage.persona.list(
            { offset: 0, limit: count },
            "name",
            "icon",
            "personaPrompt",
            "note",
            "largePortrait",
          )
        : [];
    const active = await this.storage.persona.active.get();
    return {
      personas: list,
      selectedPersonaId: active?.id ?? null,
      hash: stableHash(list),
    };
  }

  /** Loads all global lorebooks via `ISqlStorage.lorebook`. */
  async loadLorebooks() {
    const count = await this.storage.lorebook.count();
    const books = [];
    for (let i = 0; i < count; i++) {
      books.push(await this.storage.lorebook.read(i));
    }
    return { loreBook: books, lorebooks: books, hash: stableHash(books) };
  }

  /** Loads root prompt settings via `ISqlStorage.prompt`. */
  async loadPrompts() {
    const prompts = await this.storage.prompt.read();
    return { prompts, hash: stableHash(prompts) };
  }

  /** Loads all global scripts via `ISqlStorage.script`. */
  async loadScripts() {
    const count = await this.storage.script.count();
    const scripts: customscript[] = [];
    for (let i = 0; i < count; i++) {
      scripts.push(await this.storage.script.read(i));
    }
    return {
      globalscript: scripts,
      scripts,
      customscript: scripts,
      hash: stableHash(scripts),
    };
  }

  /** Lists global author note metadata. */
  async listGlobalAuthorNotes() {
    const count = await this.storage.authorNote.count();
    const notes =
      count > 0
        ? await this.storage.authorNote.list(
            { offset: 0, limit: count },
            "name",
            "updatedAt",
          )
        : [];
    return { notes, hash: stableHash(notes) };
  }

  /** Reads the global author-note script-write setting. */
  async getGlobalAuthorNoteScriptWrite(): Promise<boolean> {
    return this.storage.authorNote.scriptWrite.get();
  }

  /** Reads a global author note including its content. */
  async readGlobalAuthorNote(id: string) {
    try {
      return await this.storage.authorNote.read(id);
    } catch {
      return null;
    }
  }

  /** Alias for reading a global author note by ID. */
  async getGlobalAuthorNote(id: string) {
    return this.readGlobalAuthorNote(id);
  }

  /** Loads all modules via `ISqlStorage.module`. */
  async loadModules() {
    const count = await this.storage.module.count();
    const ids =
      count > 0
        ? await this.storage.module.list({ offset: 0, limit: count })
        : [];
    const modules = await Promise.all(
      ids.map((item) => this.storage.module.read(item.id)),
    );
    return { modules, hash: stableHash(modules) };
  }

  /** Loads module records for backup streaming. */
  async loadModuleRecords() {
    return this.loadModules();
  }

  /** Creates or updates a module via `ISqlStorage.module`. */
  async saveModule(moduleData: ModuleUpdate & { id?: string; name?: string }) {
    if (moduleData?.id) {
      try {
        await this.storage.module.update(moduleData.id, moduleData);
      } catch {
        const created = await this.storage.module.create(
          moduleData.name ?? "Module",
        );
        await this.storage.module.update(created.id, moduleData);
      }
    } else {
      const created = await this.storage.module.create(
        moduleData?.name ?? "Module",
      );
      await this.storage.module.update(created.id, moduleData ?? {});
    }
    return { revision: this.storage.getRevision() };
  }

  /** Deletes a module by ID. */
  async deleteModule(moduleId: string) {
    await this.storage.module.delete(moduleId);
    return { revision: this.storage.getRevision() };
  }

  /** Loads a character's fields and chat list metadata. */
  async loadCharacter(id: string) {
    try {
      const fields = await this.storage.character.read(id, ...ALL_CHARACTER_KEYS);
      const chatCount = await this.storage.chat.count(id);
      const chats =
        chatCount > 0
          ? await this.storage.chat.list(id, { offset: 0, limit: chatCount })
          : [];
      return { ...fields, chats };
    } catch {
      return null;
    }
  }

  /** Loads only asset-related fields for a character. */
  async loadCharacterAssetFields(id: string) {
    try {
      const fields = await this.storage.character.read(
        id,
        "image",
        "emotionImages",
        "additionalAssets",
        "additionalAssetFolders",
        "additionalAssetFolderAssignments",
        "ccAssets",
      );
      return { ...fields, hash: stableHash(fields) };
    } catch {
      return null;
    }
  }

  /** Loads chat fields and optionally a bounded message window. */
  async loadChat(
    id: string,
    options?: { messageLimit?: number; mode?: "full" | "generation" },
  ) {
    try {
      const fields = await this.storage.chat.read(id, ...ALL_CHAT_KEYS);
      let message: Message[];
      let messageOffset = 0;
      let messageTotal = 0;
      let messagesFullyLoaded = true;
      if (options?.messageLimit && options.messageLimit > 0) {
        const page = await this.storage.message.page(
          id,
          undefined,
          options.messageLimit,
        );
        message = page.messages;
        messageOffset = page.offset;
        messageTotal = page.total;
        messagesFullyLoaded = !page.hasMore;
      } else {
        message = await this.storage.message.list(id, {
          mode: options?.mode ?? "full",
        });
        messageTotal = message.length;
      }
      return {
        ...fields,
        message,
        messageOffset,
        messageTotal,
        messagesLoaded: true,
        messagesFullyLoaded,
      };
    } catch {
      return null;
    }
  }

  /** Loads all messages for a chat. */
  async loadChatMessages(
    chatId: string,
    options?: { mode?: "full" | "generation" },
  ): Promise<Message[]> {
    return this.storage.message.list(chatId, options);
  }

  /** Loads a message page for a chat. */
  async loadChatMessagePage(
    chatId: string,
    before: number | undefined,
    limit: number,
  ): Promise<SqlMessagePage> {
    return this.storage.message.page(chatId, before, limit);
  }

  /** Saves a message via `ISqlStorage.message.save`. */
  async saveMessage(chatId: string, message: Message & { position: number }) {
    return this.storage.message.save(chatId, message);
  }

  /** Deletes a message via `ISqlStorage.message.delete`. */
  async deleteMessage(chatId: string, messageId: string) {
    return this.storage.message.delete(chatId, messageId);
  }

  /** Lists branches for a chat. */
  async listChatBranches(chatId: string): Promise<SqlChatBranchSummary[]> {
    return this.storage.branch.list(chatId);
  }

  /** Loads a chat branch graph. */
  async loadChatBranchGraph(chatId: string): Promise<SqlChatBranchGraphData> {
    return this.storage.branch.graph(chatId);
  }

  /** Loads a paginated chat branch graph. */
  async loadChatBranchGraphPage(
    chatId: string,
    offset: number,
    limit: number,
  ): Promise<SqlChatBranchGraphPage> {
    return this.storage.branch.graphPage(chatId, offset, limit);
  }

  /** Loads messages for a specific chat branch. */
  async loadBranchMessages(
    chatId: string,
    branchId: string,
    options?: {
      messageLimit?: number;
      mode?: "full" | "generation" | "graph";
    },
  ): Promise<Message[]> {
    return this.storage.branch.messages(chatId, branchId, options);
  }

  /** Creates a persistent chat branch. */
  async createChatBranch(
    input: SqlCreateChatBranchInput,
  ): Promise<SqlChatBranchSummary> {
    return this.storage.branch.create(input);
  }

  /** Activates a persistent chat branch. */
  async activateChatBranch(chatId: string, branchId: string): Promise<void> {
    return this.storage.branch.activate(chatId, branchId);
  }

  /** Lists recent chats via `ISqlStorage.chat.listRecent`. */
  async listRecentChats(limit?: number, activeChatId?: string) {
    return this.storage.chat.listRecent(limit, activeChatId);
  }

  /** Lists revisions via `ISqlStorage.revision.list`. */
  async listRevisions(limit?: unknown) {
    const parsed = limit === undefined ? undefined : Number(limit);
    return this.storage.revision.list(
      parsed !== undefined && Number.isFinite(parsed) ? parsed : undefined,
    );
  }

  /** Computes revision diff via `ISqlStorage.revision.diff`. */
  async getRevisionDiff(baseId: unknown, targetId: unknown) {
    return this.storage.revision.diff(Number(baseId), Number(targetId));
  }

  /** Loads revision details via `ISqlStorage.revision.details`. */
  async getRevisionDetails(revisionId: unknown) {
    return this.storage.revision.details(Number(revisionId));
  }

  /** Previews a revision restore via `ISqlStorage.revision.previewRestore`. */
  async previewRestore(revisionId: unknown) {
    return this.storage.revision.previewRestore(Number(revisionId));
  }

  /** Restores a database revision. */
  async restoreRevision(revisionId: unknown) {
    return this.storage.revision.restore(Number(revisionId));
  }

  /** Lists all cold storage summaries. */
  async listColdStorage(): Promise<Array<{ key: string }>> {
    const count = await this.storage.coldStorage.count();
    if (count <= 0) return [];
    const keys = await this.storage.coldStorage.keys({ offset: 0, limit: count });
    return keys.map((key) => ({ key }));
  }

  /** Loads one cold storage entry by key with envelope metadata. */
  async loadColdStorage(key: string): Promise<{
    key: string;
    kind: string;
    revision: number;
    updated_at: number;
    data: unknown;
  } | null> {
    const data = await this.storage.coldStorage.get(key);
    if (data === null) return null;
    return {
      key,
      kind: "archive",
      revision: this.storage.getRevision(),
      updated_at: Date.now(),
      data,
    };
  }

  /** Upserts a cold storage entry. */
  async upsertColdStorage(
    key: string,
    data: unknown,
    kind = "archive",
  ): Promise<{
    key: string;
    kind: string;
    revision: number;
    updated_at: number;
  }> {
    await this.storage.coldStorage.set(key, data);
    return {
      key,
      kind,
      revision: this.storage.getRevision(),
      updated_at: Date.now(),
    };
  }

  /** Deletes specified cold storage keys. */
  async deleteColdStorage(
    keys: readonly string[],
  ): Promise<{ deleted: number }> {
    const deleted = await this.storage.coldStorage.delete(keys);
    return { deleted };
  }

  /** Prunes cold storage keys outside the retained set. */
  async pruneColdStorage(
    retainedKeys: readonly string[],
  ): Promise<{ deleted: number }> {
    const deleted = await this.storage.coldStorage.prune(retainedKeys);
    return { deleted };
  }

  /** No-op migration hook kept for legacy server startup compatibility. */
  async migrateLegacyColdStorage(_savePath?: string) {
    return { migrated: 0, skipped: 0 };
  }

  /** Searches messages via `ISqlStorage.message.search`. */
  async searchMessages(
    query: unknown,
    scope?: unknown,
    limit?: unknown,
  ) {
    const q = typeof query === "string" ? query : String(query ?? "");
    const normalizedScope =
      scope === "active" || scope === "cold" || scope === "all"
        ? scope
        : undefined;
    const parsedLimit = limit === undefined ? undefined : Number(limit);
    return this.storage.message.search(
      q,
      normalizedScope,
      parsedLimit !== undefined && Number.isFinite(parsedLimit)
        ? parsedLimit
        : undefined,
    );
  }

  /** Returns token usage stats via `ISqlStorage.stats.tokenUsage`. */
  async getTokenUsage() {
    return this.storage.stats.tokenUsage();
  }

  /** Returns bot chat stats via `ISqlStorage.stats.botChats`. */
  async getBotChatStats() {
    return this.storage.stats.botChats();
  }

  /** Searches characters by tag via `ISqlStorage.character.searchByTag`. */
  async searchCharactersByTag(tag: unknown, limit?: unknown) {
    const t = typeof tag === "string" ? tag : String(tag ?? "");
    const parsedLimit = limit === undefined ? undefined : Number(limit);
    return this.storage.character.searchByTag(
      t,
      parsedLimit !== undefined && Number.isFinite(parsedLimit)
        ? parsedLimit
        : undefined,
    );
  }

  /** Searches characters by name via `ISqlStorage.character.searchByName`. */
  async searchCharactersByName(name: unknown, limit?: unknown) {
    const n = typeof name === "string" ? name : String(name ?? "");
    const parsedLimit = limit === undefined ? undefined : Number(limit);
    return this.storage.character.searchByName(
      n,
      parsedLimit !== undefined && Number.isFinite(parsedLimit)
        ? parsedLimit
        : undefined,
    );
  }

  /** Lists all plugin custom storage keys. */
  async listPluginCustomStorageKeys(): Promise<string[]> {
    const count = await this.storage.pluginCustomStorage.count();
    if (count <= 0) return [];
    return this.storage.pluginCustomStorage.keys({ offset: 0, limit: count });
  }

  /** Loads all plugin custom storage key-value pairs. */
  async loadPluginCustomStorage(): Promise<{
    pluginCustomStorage: PluginStorageRecord;
    hash: string;
  }> {
    const keys = await this.listPluginCustomStorageKeys();
    const record: PluginStorageRecord = {};
    for (const key of keys) {
      record[key] = await this.storage.pluginCustomStorage.get(key);
    }
    return { pluginCustomStorage: record, hash: stableHash(record) };
  }

  /** Loads a single plugin custom storage key. */
  async loadPluginCustomStorageKey(key: string): Promise<{
    exists: boolean;
    hash: string;
    key: string;
    value: PluginStorageValue;
  }> {
    const value = await this.storage.pluginCustomStorage.get(key);
    return {
      exists: value !== undefined,
      hash: stableHash(value),
      key,
      value,
    };
  }

  /** Lists plugins via `ISqlStorage.plugin.loadAll`. */
  async loadPlugins(options?: { pluginId?: string }): Promise<{
    hash: string;
    plugins: PluginMetadata[];
  }> {
    const all = await this.storage.plugin.loadAll();
    const plugins = options?.pluginId
      ? all.filter((p) => p.id === options.pluginId)
      : all;
    return { hash: stableHash(plugins), plugins };
  }

  /** Loads plugins and plugin custom storage together. */
  async loadPluginsData(): Promise<{
    hash: string;
    pluginCustomStorage: PluginStorageRecord;
    plugins: PluginMetadata[];
  }> {
    const [{ plugins }, { pluginCustomStorage }] = await Promise.all([
      this.loadPlugins(),
      this.loadPluginCustomStorage(),
    ]);
    return {
      hash: stableHash({ plugins, pluginCustomStorage }),
      pluginCustomStorage,
      plugins,
    };
  }

  /** Loads a plugin's script text. */
  async loadPluginScript(
    pluginId: PluginScript["pluginId"],
  ): Promise<PluginScript["script"] | null> {
    const loaded = await this.storage.plugin.script.load(pluginId);
    return loaded ? loaded.script : null;
  }

  /** Checks whether the PostgreSQL asset catalog has been initialized for a source. */
  async isAssetCatalogInitialized(sourceId = ""): Promise<boolean> {
    const res = await sql<{ initialized: boolean; source_id: string | null }>`
      SELECT initialized, source_id
      FROM system.asset_catalog_state
      WHERE singleton = TRUE
      LIMIT 1
    `.execute(this.storage.db);
    const row = res.rows[0];
    if (!row?.initialized) return false;
    if (sourceId && row.source_id && row.source_id !== sourceId) return false;
    return true;
  }

  /** Lists asset catalog keys matching an optional prefix. */
  async listAssetCatalog(prefix = ""): Promise<string[]> {
    const res = prefix
      ? await sql<{ key: string }>`
          SELECT key FROM system.asset_catalog
          WHERE key LIKE ${`${prefix}%`}
          ORDER BY key ASC
        `.execute(this.storage.db)
      : await sql<{ key: string }>`
          SELECT key FROM system.asset_catalog
          ORDER BY key ASC
        `.execute(this.storage.db);
    return res.rows.map((r) => r.key);
  }

  /** Lists asset catalog entries with size metadata. */
  async listAssetCatalogEntries(prefix = ""): Promise<
    Array<{ key: string; size: number | null; updatedAt?: number }>
  > {
    const res = prefix
      ? await sql<{
          key: string;
          size: number | null;
          updated_at: number | null;
        }>`
          SELECT key, size, updated_at FROM system.asset_catalog
          WHERE key LIKE ${`${prefix}%`}
          ORDER BY key ASC
        `.execute(this.storage.db)
      : await sql<{
          key: string;
          size: number | null;
          updated_at: number | null;
        }>`
          SELECT key, size, updated_at FROM system.asset_catalog
          ORDER BY key ASC
        `.execute(this.storage.db);
    return res.rows.map((r) => ({
      key: r.key,
      size: r.size ?? null,
      updatedAt: r.updated_at ?? undefined,
    }));
  }

  /** Replaces the PostgreSQL asset catalog atomically for the given prefix. */
  async replaceAssetCatalog(
    prefix: string,
    entries: Array<{ key: string; size?: number | null }>,
    sourceId = "",
  ): Promise<number> {
    const now = Date.now();
    await this.storage.db.transaction().execute(async (trx) => {
      if (prefix) {
        await sql`DELETE FROM system.asset_catalog WHERE key LIKE ${`${prefix}%`}`.execute(
          trx,
        );
      } else {
        await sql`DELETE FROM system.asset_catalog`.execute(trx);
      }
      for (const entry of entries) {
        await sql`
          INSERT INTO system.asset_catalog (key, size, updated_at)
          VALUES (${entry.key}, ${entry.size ?? null}, ${now})
          ON CONFLICT (key) DO UPDATE SET
            size = EXCLUDED.size,
            updated_at = EXCLUDED.updated_at
        `.execute(trx);
      }
      await sql`
        UPDATE system.asset_catalog_state
        SET initialized = TRUE, source_id = ${sourceId || null}, updated_at = ${now}
        WHERE singleton = TRUE
      `.execute(trx);
    });
    return entries.length;
  }

  /** Upserts entries into the PostgreSQL asset catalog. */
  async upsertAssetCatalog(
    entries: Array<{ key: string; size?: number | null }>,
  ): Promise<void> {
    if (entries.length === 0) return;
    const now = Date.now();
    await this.storage.db.transaction().execute(async (trx) => {
      for (const entry of entries) {
        await sql`
          INSERT INTO system.asset_catalog (key, size, updated_at)
          VALUES (${entry.key}, ${entry.size ?? null}, ${now})
          ON CONFLICT (key) DO UPDATE SET
            size = EXCLUDED.size,
            updated_at = EXCLUDED.updated_at
        `.execute(trx);
      }
    });
  }

  /** Removes keys from the PostgreSQL asset catalog. */
  async removeAssetCatalog(keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    await sql`
      DELETE FROM system.asset_catalog
      WHERE key = ANY(${keys})
    `.execute(this.storage.db);
  }

  /** Returns asset catalog stats. */
  async getAssetCatalogStats() {
    const res = await sql<{ count: string; total_size: string | null }>`
      SELECT COUNT(*)::text AS count, COALESCE(SUM(size), 0)::text AS total_size
      FROM system.asset_catalog
    `.execute(this.storage.db);
    const row = res.rows[0];
    const totalObjects = Number(row?.count ?? 0);
    const totalSizeBytes = Number(row?.total_size ?? 0);
    return {
      count: totalObjects,
      totalSize: totalSizeBytes,
      totalObjects,
      totalSizeBytes,
    };
  }

  /** Lists database explorer tables via `ISqlStorage.table`. */
  async listDbExplorerTables() {
    return this.storage.table.list();
  }

  /** Reads database explorer table rows via `ISqlStorage.table`. */
  async getDbExplorerTableRows(
    table: string,
    offset?: number,
    limit?: number,
    sortColumn?: string,
    sortOrder?: string,
    search?: string,
    columns?: string[] | null,
  ) {
    return this.storage.table.data(table, {
      offset,
      limit,
      sortColumn,
      sortOrder: sortOrder === "desc" ? "desc" : "asc",
      search,
      columns: columns ?? undefined,
    });
  }

  /** Runs a storage-sync finalization callback inside a PostgreSQL transaction. */
  async runStorageSyncFinalizeTransaction<T>(
    expectedRevision: number,
    callback: (
      client?: unknown,
      transactionContext?: { expectedRevision: number; currentRevision: number },
    ) => Promise<T>,
  ): Promise<T> {
    return this.storage.db.transaction().execute(async (trx) => {
      const currentRevision = this.storage.getRevision();
      return callback(trx, { expectedRevision, currentRevision });
    });
  }

  // Forward core ISqlStorage domain namespaces so callers can use ISqlStorage directly too.
  get backendKind() {
    return this.storage.backendKind;
  }
  get table() {
    return this.storage.table;
  }
  get stats() {
    return this.storage.stats;
  }
  get revision() {
    return this.storage.revision;
  }
  get chat() {
    return this.storage.chat;
  }
  get message() {
    return this.storage.message;
  }
  get branch() {
    return this.storage.branch;
  }
  get plugin() {
    return this.storage.plugin;
  }
  get character() {
    return this.storage.character;
  }
  get authorNote() {
    return this.storage.authorNote;
  }
  get persona() {
    return this.storage.persona;
  }
  get preset() {
    return this.storage.preset;
  }
  get lorebook() {
    return this.storage.lorebook;
  }
  get module() {
    return this.storage.module;
  }
  get prompt() {
    return this.storage.prompt;
  }
  get script() {
    return this.storage.script;
  }
  get pluginCustomStorage() {
    return this.storage.pluginCustomStorage;
  }
  get setting() {
    return this.storage.setting;
  }
  get coldStorage() {
    return this.storage.coldStorage;
  }
  isEnabled() {
    return this.storage.isEnabled();
  }
  getRevision() {
    return this.storage.getRevision();
  }
  init() {
    return this.storage.init();
  }
  commit(commit: SqlCommit) {
    return this.storage.commit(commit);
  }
  exportSnapshot() {
    return this.storage.exportSnapshot();
  }
  replace(
    database: Parameters<PostgresStorage["replace"]>[0],
    onProgress?: Parameters<PostgresStorage["replace"]>[1],
  ) {
    return this.storage.replace(database, onProgress);
  }
}

/**
 * Wraps a {@link PostgresStorage} instance with the Node server HTTP/sync
 * compatibility adapter.
 */
export function createServerSqlStorageAdapter(
  storage: PostgresStorage,
  meta?: ServerSqlAdapterMeta,
): ServerSqlStorageAdapter {
  return new ServerSqlStorageAdapter(storage, meta);
}
