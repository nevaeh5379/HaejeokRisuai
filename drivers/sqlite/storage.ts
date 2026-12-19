//TODO Files requiring code review
import type {
  NodePostgresBotChatStats,
  NodePostgresCharacterSearchResult,
  NodePostgresMessageSearchResult,
  NodePostgresRestorePreview,
  NodePostgresRevision,
  NodePostgresRevisionDetails,
  NodePostgresRevisionDiff,
  NodePostgresTableData,
  NodePostgresTableInfo,
  NodePostgresTokenUsage,
} from "../../shared/protocol/databaseApi.ts";
import {
  AuthorNote,
  type AuthorNoteFields,
  type AuthorNoteUpdate,
} from "../../shared/protocol/domain/authorNote.ts";
import {
  Character,
  type CharacterFields,
  type CharacterUpdate,
} from "../../shared/protocol/domain/character.ts";
import {
  GroupChat,
  type GroupChatFields,
  type GroupChatUpdate,
} from "../../shared/protocol/domain/groupChat.ts";
import {
  Chat,
  type ChatFields,
  type ChatFolder,
  type ChatFolderUpdate,
  type ChatUpdate,
} from "../../shared/protocol/domain/chat.ts";
import type {
  customscript,
  Message,
} from "../../shared/protocol/domain/database.ts";
import type { Database } from "../../shared/protocol/domain/legacy/database.ts";
import type {
  LorebookFields,
  LorebookUpdate,
} from "../../shared/protocol/domain/lorebook.ts";
import {
  Module,
  type ModuleFields,
  type ModuleUpdate,
} from "../../shared/protocol/domain/module.ts";
import {
  Persona,
  type PersonaFields,
  type PersonaUpdate,
} from "../../shared/protocol/domain/persona.ts";
import type {
  PluginMetadata,
  PluginScript,
  PluginStorageValue,
} from "../../shared/protocol/domain/pluginTypes.ts";
import {
  Preset,
  type PresetFields,
  type PresetUpdate,
} from "../../shared/protocol/domain/preset.ts";
import type {
  PromptFields,
  PromptUpdate,
} from "../../shared/protocol/domain/prompt.ts";
import type { SettingFields } from "../../shared/protocol/domain/setting.ts";
import type {
  SqlCommit,
  SqlCommitResult,
} from "../../shared/protocol/src/sqlCommit.ts";
import type {
  IPluginStorage,
  ISqlStorage,
  PluginLoadOptions,
  RecentChat,
  SqlBackendKind,
  SqlCharacterListItem,
  SqlChatListItem,
  SqlChatBranchGraphData,
  SqlChatBranchGraphPage,
  SqlChatBranchSummary,
  SqlCreateChatBranchInput,
  SqlDatabaseSnapshotResult,
  SqlMessagePage,
  SqlStorageSyncSummary,
  AssetCatalogInput,
  AssetCatalogPage,
  AssetCatalogState,
  AssetCatalogStats,
  RestoreApplyProgress,
  RestoreApplyResult,
  RestoreRecord,
  RestoreStagingStatus,
  State,
} from "../../shared/storage/src/sqlStorage.ts";
import type { ISqliteExecutor } from "./adapters/executor.ts";
import { SQLITE_SCHEMA_SQL } from "./schemaSql.ts";
import * as assetCatalogUtils from "./utils/assetCatalog.ts";
import * as catalogUtils from "./utils/catalog.ts";
import * as commitUtils from "./utils/commit.ts";
import * as conversationUtils from "./utils/conversation.ts";
import * as explorerUtils from "./utils/explorer.ts";
import * as restoreUtils from "./utils/restore.ts";
import * as revisionUtils from "./utils/revision.ts";
import * as settingUtils from "./utils/setting.ts";

/**
 * Unified SQLite implementation of {@link ISqlStorage} shared across
 * Web (WASM/OPFS), Tauri desktop, Capacitor Android, and Node (`node:sqlite`).
 */
export class SqliteStorage implements ISqlStorage {
  readonly backendKind: SqlBackendKind;
  private readonly executor: ISqliteExecutor;
  private enabled = false;
  private currentRevision = 0;
  private initPromise: Promise<boolean> | null = null;

  /**
   * Creates a new {@link SqliteStorage} bound to a platform-specific {@link ISqliteExecutor}.
   *
   * @param executor - SQLite execution adapter for the active runtime.
   * @param backendKind - Backend identifier (e.g. `"web-sqlite"`, `"tauri-sqlite"`, `"capacitor-sqlite"`, `"node"`).
   */
  constructor(
    executor: ISqliteExecutor,
    backendKind: SqlBackendKind = "web-sqlite",
  ) {
    this.executor = executor;
    this.backendKind = backendKind;
  }

  private restoreNamespace: ReturnType<
    typeof restoreUtils.createSqliteRestore
  > | null = null;

  /**
   * Restore queue operations of this instance, created on first use.
   * 이 인스턴스의 복원 큐 작업이며 처음 사용할 때 만듭니다.
   */
  private restoreOps() {
    this.restoreNamespace ??= restoreUtils.createSqliteRestore(
      this.executor,
      () => this,
    );
    return this.restoreNamespace;
  }

  private setCurrentRevision = (revision: number): void => {
    if (Number.isFinite(revision) && revision >= 0) {
      this.currentRevision = revision;
    }
  };

  /**
   * Returns whether the SQLite backend has been initialized and is active.
   *
   * @returns `true` if initialized and open.
   */
  isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * Returns the cached current storage revision number.
   *
   * @returns Current revision number.
   */
  getRevision(): number {
    return this.currentRevision;
  }

  /**
   * Reads authoritative metadata (`revision` and `initialized`) from `storage_meta`.
   *
   * @returns Current storage state.
   */
  async getState(): Promise<State> {
    const rows = await this.executor.query<{
      revision: number;
      initialized: number;
    }>("SELECT revision, initialized FROM storage_meta WHERE singleton = 1");
    const revision = Number(rows[0]?.revision ?? 0);
    this.setCurrentRevision(revision);
    return {
      revision,
      initialized: Boolean(rows[0]?.initialized),
    };
  }

  /**
   * Applies the idempotent SQLite schema and loads the initial revision.
   *
   * @returns `true` once the database is ready.
   */
  async init(): Promise<boolean> {
    if (this.enabled) return true;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      await this.executor.execBatch(SQLITE_SCHEMA_SQL);
      await this.getState();
      this.enabled = true;
      return true;
    })().finally(() => {
      this.initPromise = null;
    });

    return this.initPromise;
  }

  /** Closes the underlying SQLite connection and releases resources. */
  async close(): Promise<void> {
    this.enabled = false;
    this.initPromise = null;
    await this.executor.close();
  }

  /**
   * Returns a lightweight summary of synchronized record counts and revision.
   *
   * @returns Storage sync summary, or `null` if metadata is absent.
   */
  async getStorageSyncSummary(): Promise<SqlStorageSyncSummary | null> {
    const rows = await this.executor.query<{
      revision: number;
      initialized: number;
      settings_count: number;
      characters_count: number;
      chats_count: number;
      messages_count: number;
    }>(`
      SELECT m.revision,
             m.initialized,
             (SELECT COUNT(*) FROM settings) AS settings_count,
             (SELECT COUNT(*) FROM characters) AS characters_count,
             (SELECT COUNT(*) FROM chats) AS chats_count,
             (SELECT COUNT(*) FROM messages) AS messages_count
      FROM storage_meta m
      WHERE m.singleton = 1
    `);
    const row = rows[0];
    if (!row) return null;
    const revision = Number(row.revision ?? 0);
    this.setCurrentRevision(revision);
    const settings = Number(row.settings_count ?? 0);
    const characters = Number(row.characters_count ?? 0);
    const chats = Number(row.chats_count ?? 0);
    const messages = Number(row.messages_count ?? 0);
    return {
      revision,
      initialized: Boolean(row.initialized),
      records: {
        settings,
        characters,
        chats,
        messages,
        total: settings + characters + chats + messages,
      },
    };
  }

  /**
   * Exports a full legacy aggregate `Database` snapshot.
   *
   * @returns Snapshot result or `null`.
   */
  async exportSnapshot(): Promise<SqlDatabaseSnapshotResult | null> {
    const res = await commitUtils.exportDatabaseSnapshot(this.executor);
    if (res) this.setCurrentRevision(res.revision);
    return res;
  }

  /**
   * Executes a revision-guarded atomic storage commit.
   *
   * @param commit - Commit payload.
   * @returns Commit result containing the incremented revision.
   */
  async commit(commit: SqlCommit): Promise<SqlCommitResult> {
    return commitUtils.commitChanges(
      this.executor,
      commit,
      this.setCurrentRevision,
    );
  }

  /**
   * Replaces all database contents from a legacy `Database` snapshot.
   *
   * @param database - Full snapshot object.
   * @param onProgress - Optional progress callback.
   * @returns `true` on completion.
   */
  async replace(
    database: Database,
    onProgress?: (status: string, progress?: number) => void,
  ): Promise<boolean> {
    return commitUtils.replaceDatabase(
      this.executor,
      database,
      onProgress,
      this.setCurrentRevision,
    );
  }

  table = {
    list: async (): Promise<NodePostgresTableInfo[]> =>
      explorerUtils.listExplorerTables(this.executor),
    data: async (
      table: string,
      options?: {
        offset?: number;
        limit?: number;
        sortColumn?: string;
        sortOrder?: "asc" | "desc";
        search?: string;
        columns?: string[];
      },
    ): Promise<NodePostgresTableData> =>
      explorerUtils.getExplorerTableData(this.executor, table, options),
  };

  stats = {
    tokenUsage: async (): Promise<NodePostgresTokenUsage[]> =>
      explorerUtils.getTokenUsageStats(this.executor),
    botChats: async (): Promise<NodePostgresBotChatStats[]> =>
      explorerUtils.getBotChatStats(this.executor),
  };

  revision = {
    list: async (limit?: number): Promise<NodePostgresRevision[]> =>
      revisionUtils.listRevisions(this.executor, limit),
    details: async (
      revisionId: number,
    ): Promise<NodePostgresRevisionDetails | null> =>
      revisionUtils.getRevisionDetails(this.executor, revisionId),
    diff: async (
      baseId: number,
      targetId: number,
    ): Promise<NodePostgresRevisionDiff | null> =>
      revisionUtils.getRevisionDiff(this.executor, baseId, targetId),
    previewRestore: async (
      revisionId: number,
    ): Promise<NodePostgresRestorePreview | null> =>
      revisionUtils.previewRestoreRevision(this.executor, revisionId),
    restore: async (
      revisionId: number,
    ): Promise<{ revision: number; revisionId: number }> => {
      const res = await revisionUtils.restoreRevision(
        this.executor,
        revisionId,
      );
      this.setCurrentRevision(res.revision);
      return res;
    },
  };

  character = {
    count: async (): Promise<number> =>
      conversationUtils.countCharacters(this.executor),
    list: async (options: {
      offset: number;
      limit: number;
    }): Promise<SqlCharacterListItem[]> =>
      conversationUtils.listCharacters(this.executor, options),
    searchByTag: async (
      tag: string,
      limit?: number,
    ): Promise<NodePostgresCharacterSearchResult[]> =>
      conversationUtils.searchCharactersByTag(this.executor, tag, limit),
    searchByName: async (
      name: string,
      limit?: number,
    ): Promise<NodePostgresCharacterSearchResult[]> =>
      conversationUtils.searchCharactersByName(this.executor, name, limit),
    ref: (id: string): Character =>
      new Character(
        id,
        (...keys) => this.character.read(id, ...keys),
        (patch) => this.character.update(id, patch),
      ),
    load: async (id: string): Promise<Character> => {
      await conversationUtils.assertCharacterExists(this.executor, id);
      return this.character.ref(id);
    },
    create: async (name: string, chaId?: string): Promise<Character> => {
      const id = await conversationUtils.createCharacter(
        this.executor,
        name,
        this.setCurrentRevision,
        chaId,
      );
      return this.character.ref(id);
    },
    read: async <K extends keyof CharacterFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<CharacterFields, K>> =>
      conversationUtils.readCharacter(this.executor, id, keys),
    readMany: async <K extends keyof CharacterFields>(
      ids: readonly string[],
      keys: readonly K[],
    ): Promise<Array<Pick<CharacterFields, K> & { chaId: string }>> =>
      conversationUtils.readManyCharacters(this.executor, ids, keys),
    update: async (id: string, patch: CharacterUpdate): Promise<void> =>
      conversationUtils.updateCharacter(
        this.executor,
        id,
        patch,
        this.setCurrentRevision,
      ),
    position: {
      max: async (): Promise<number> =>
        conversationUtils.maxCharacterPosition(this.executor),
    },
  };

  group: ISqlStorage["group"] = {
    ref: (id: string): GroupChat =>
      new GroupChat(
        id,
        (...keys) => this.group.read(id, ...keys),
        (patch) => this.group.update(id, patch),
      ),
    load: async (id: string): Promise<GroupChat> => {
      await conversationUtils.assertGroupExists(this.executor, id);
      return this.group.ref(id);
    },
    create: async (name: string, chaId?: string): Promise<GroupChat> => {
      const id = await conversationUtils.createGroup(
        this.executor,
        name,
        this.setCurrentRevision,
        chaId,
      );
      return this.group.ref(id);
    },
    read: async <K extends keyof GroupChatFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<GroupChatFields, K>> =>
      conversationUtils.readGroup(this.executor, id, keys),
    readMany: async <K extends keyof GroupChatFields>(
      ids: readonly string[],
      keys: readonly K[],
    ): Promise<Array<Pick<GroupChatFields, K> & { chaId: string }>> =>
      conversationUtils.readManyGroups(this.executor, ids, keys),
    update: async (id: string, patch: GroupChatUpdate): Promise<void> =>
      conversationUtils.updateGroup(
        this.executor,
        id,
        patch,
        this.setCurrentRevision,
      ),
  };

  chat = {
    ref: (id: string): Chat =>
      new Chat(
        id,
        (...keys) => this.chat.read(id, ...keys),
        (patch) => this.chat.update(id, patch),
      ),
    load: async (id: string): Promise<Chat> => {
      await conversationUtils.assertChatExists(this.executor, id);
      return this.chat.ref(id);
    },
    read: async <K extends keyof ChatFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<ChatFields, K>> =>
      conversationUtils.readChat(this.executor, id, keys),
    readMany: async <K extends keyof ChatFields>(
      ids: readonly string[],
      keys: readonly [K, ...K[]],
    ): Promise<Array<Pick<ChatFields, K> & { id: string }>> =>
      conversationUtils.readManyChats(this.executor, ids, keys),
    update: async (id: string, patch: ChatUpdate): Promise<void> =>
      conversationUtils.updateChat(
        this.executor,
        id,
        patch,
        this.setCurrentRevision,
      ),
    count: async (characterId: string): Promise<number> =>
      conversationUtils.countChats(this.executor, characterId),
    list: async (
      characterId: string,
      options?: { offset?: number; limit?: number },
    ): Promise<SqlChatListItem[]> =>
      conversationUtils.listChats(this.executor, characterId, options),
    create: async (
      characterId: string,
      name: string,
      position?: number,
    ): Promise<Chat> => {
      const id = await conversationUtils.createChat(
        this.executor,
        characterId,
        name,
        position,
        this.setCurrentRevision,
      );
      return this.chat.ref(id);
    },
    delete: async (id: string): Promise<void> =>
      conversationUtils.deleteChat(this.executor, id, this.setCurrentRevision),
    move: async (id: string, position: number): Promise<void> =>
      conversationUtils.moveChat(
        this.executor,
        id,
        position,
        this.setCurrentRevision,
      ),
    listRecent: async (
      limit?: number,
      activeChatId?: string,
    ): Promise<RecentChat[]> =>
      conversationUtils.listRecentChats(this.executor, limit, activeChatId),
    position: {
      max: async (characterId: string): Promise<number> =>
        conversationUtils.maxChatPosition(this.executor, characterId),
    },
    folder: {
      list: async (characterId: string): Promise<ChatFolder[]> =>
        conversationUtils.listChatFolders(this.executor, characterId),
      create: async (
        characterId: string,
        name: string,
        position?: number,
      ): Promise<ChatFolder> =>
        conversationUtils.createChatFolder(
          this.executor,
          characterId,
          name,
          position,
          this.setCurrentRevision,
        ),
      update: async (
        characterId: string,
        folderId: string,
        patch: ChatFolderUpdate,
      ): Promise<void> =>
        conversationUtils.updateChatFolder(
          this.executor,
          characterId,
          folderId,
          patch,
          this.setCurrentRevision,
        ),
      delete: async (characterId: string, folderId: string): Promise<void> =>
        conversationUtils.deleteChatFolder(
          this.executor,
          characterId,
          folderId,
          this.setCurrentRevision,
        ),
      move: async (
        characterId: string,
        folderId: string,
        position: number,
      ): Promise<void> =>
        conversationUtils.moveChatFolder(
          this.executor,
          characterId,
          folderId,
          position,
          this.setCurrentRevision,
        ),
    },
  };

  message = {
    save: async (
      chatId: string,
      message: Message & { position: number },
    ): Promise<SqlCommitResult> =>
      conversationUtils.saveMessage(
        this.executor,
        chatId,
        message,
        this.setCurrentRevision,
      ),
    delete: async (
      chatId: string,
      messageId: string,
    ): Promise<SqlCommitResult> =>
      conversationUtils.deleteMessage(
        this.executor,
        chatId,
        messageId,
        this.setCurrentRevision,
      ),
    list: async (
      chatId: string,
      _options?: { mode?: "full" | "generation" },
    ): Promise<Message[]> =>
      conversationUtils.listMessages(this.executor, chatId),
    listMany: async (
      chatIds: readonly string[],
    ): Promise<Record<string, Message[]>> =>
      conversationUtils.listMessagesMany(this.executor, chatIds),
    page: async (
      chatId: string,
      before: number | undefined,
      limit: number,
    ): Promise<SqlMessagePage> =>
      conversationUtils.pageMessages(this.executor, chatId, before, limit),
    search: async (
      query: string,
      scope?: "all" | "active" | "cold",
      limit?: number,
    ): Promise<NodePostgresMessageSearchResult[]> =>
      conversationUtils.searchMessages(this.executor, query, scope, limit),
  };

  branch = {
    list: async (chatId: string): Promise<SqlChatBranchSummary[]> =>
      conversationUtils.listChatBranches(this.executor, chatId),
    graph: async (chatId: string): Promise<SqlChatBranchGraphData> =>
      conversationUtils.loadChatBranchGraph(this.executor, chatId),
    graphPage: async (
      chatId: string,
      offset: number,
      limit: number,
    ): Promise<SqlChatBranchGraphPage> =>
      conversationUtils.loadChatBranchGraphPage(
        this.executor,
        chatId,
        offset,
        limit,
      ),
    messages: async (
      chatId: string,
      branchId: string,
      options?: {
        messageLimit?: number;
        mode?: "full" | "generation" | "graph";
      },
    ): Promise<Message[]> =>
      conversationUtils.loadBranchMessages(
        this.executor,
        chatId,
        branchId,
        options,
      ),
    create: async (
      input: SqlCreateChatBranchInput,
    ): Promise<SqlChatBranchSummary> =>
      conversationUtils.createChatBranch(
        this.executor,
        input,
        this.setCurrentRevision,
      ),
    activate: async (chatId: string, branchId: string): Promise<void> =>
      conversationUtils.activateChatBranch(
        this.executor,
        chatId,
        branchId,
        this.setCurrentRevision,
      ),
  };

  readonly plugin: IPluginStorage = {
    script: {
      load: async (pluginId: string): Promise<PluginScript | null> =>
        catalogUtils.loadPluginScript(this.executor, pluginId),
      upsert: async (script: PluginScript): Promise<void> =>
        catalogUtils.upsertPluginScripts(
          this.executor,
          [script],
          this.setCurrentRevision,
        ),
      upsertMany: async (scripts: readonly PluginScript[]): Promise<void> =>
        catalogUtils.upsertPluginScripts(
          this.executor,
          scripts,
          this.setCurrentRevision,
        ),
    },
    load: async (pluginId: string): Promise<PluginMetadata | null> =>
      catalogUtils.loadPlugin(this.executor, pluginId),
    loadAll: async (options?: PluginLoadOptions): Promise<PluginMetadata[]> =>
      catalogUtils.loadAllPlugins(this.executor, options),
    upsert: async (plugin: PluginMetadata): Promise<void> =>
      catalogUtils.upsertPlugins(
        this.executor,
        [plugin],
        this.setCurrentRevision,
      ),
    upsertMany: async (plugins: readonly PluginMetadata[]): Promise<void> =>
      catalogUtils.upsertPlugins(
        this.executor,
        plugins,
        this.setCurrentRevision,
      ),
    delete: async (pluginId: string): Promise<void> =>
      catalogUtils.deletePlugins(
        this.executor,
        [pluginId],
        this.setCurrentRevision,
      ),
    deleteMany: async (pluginIds: readonly string[]): Promise<void> =>
      catalogUtils.deletePlugins(
        this.executor,
        pluginIds,
        this.setCurrentRevision,
      ),
    setEnabled: async (pluginId: string, enabled: boolean): Promise<void> =>
      catalogUtils.setPluginEnabled(
        this.executor,
        pluginId,
        enabled,
        this.setCurrentRevision,
      ),
    reorder: async (pluginIds: readonly string[]): Promise<void> =>
      catalogUtils.reorderPlugins(
        this.executor,
        pluginIds,
        this.setCurrentRevision,
      ),
  };

  authorNote = {
    ref: (id: string): AuthorNote =>
      new AuthorNote(
        id,
        () => this.authorNote.read(id),
        (patch) => this.authorNote.update(id, patch),
      ),
    load: async (id: string): Promise<AuthorNote> => {
      await catalogUtils.assertAuthorNoteExists(this.executor, id);
      return this.authorNote.ref(id);
    },
    read: async (id: string): Promise<AuthorNoteFields> =>
      catalogUtils.readAuthorNote(this.executor, id),
    update: async (id: string, patch: AuthorNoteUpdate): Promise<void> =>
      catalogUtils.updateAuthorNote(
        this.executor,
        id,
        patch,
        this.setCurrentRevision,
      ),
    create: async (name: string, content?: string): Promise<AuthorNote> => {
      const id = await catalogUtils.createAuthorNote(
        this.executor,
        name,
        content,
        this.setCurrentRevision,
      );
      return this.authorNote.ref(id);
    },
    delete: async (id: string): Promise<void> =>
      catalogUtils.deleteAuthorNote(
        this.executor,
        id,
        this.setCurrentRevision,
      ),
    count: async (): Promise<number> =>
      catalogUtils.countAuthorNotes(this.executor),
    list: async <K extends "name" | "updatedAt" = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<Array<Pick<AuthorNoteFields, K> & { id: string }>> =>
      catalogUtils.listAuthorNotes(this.executor, options, keys),
    scriptWrite: {
      get: async (): Promise<boolean> =>
        catalogUtils.getAuthorNoteScriptWrite(this.executor),
      set: async (enabled: boolean): Promise<void> =>
        catalogUtils.setAuthorNoteScriptWrite(
          this.executor,
          enabled,
          this.setCurrentRevision,
        ),
    },
  };

  persona = {
    ref: (id: string): Persona =>
      new Persona(
        id,
        () => this.persona.read(id),
        (patch) => this.persona.update(id, patch),
      ),
    load: async (id: string): Promise<Persona> => {
      await settingUtils.assertPersonaExists(this.executor, id);
      return this.persona.ref(id);
    },
    read: async (id: string): Promise<PersonaFields> =>
      settingUtils.readPersona(this.executor, id),
    update: async (id: string, patch: PersonaUpdate): Promise<void> =>
      settingUtils.updatePersona(
        this.executor,
        id,
        patch,
        this.setCurrentRevision,
      ),
    create: async (name: string): Promise<Persona> => {
      const id = await settingUtils.createPersona(
        this.executor,
        name,
        this.setCurrentRevision,
      );
      return this.persona.ref(id);
    },
    delete: async (id: string): Promise<void> =>
      settingUtils.deletePersona(this.executor, id, this.setCurrentRevision),
    count: async (): Promise<number> =>
      settingUtils.countPersonas(this.executor),
    list: async <K extends keyof PersonaFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<Array<Pick<PersonaFields, K> & { id: string; position: number }>> =>
      settingUtils.listPersonas(this.executor, options, keys),
    move: async (id: string, position: number): Promise<void> =>
      settingUtils.movePersona(
        this.executor,
        id,
        position,
        this.setCurrentRevision,
      ),
    active: {
      get: async (): Promise<Persona | null> => {
        const activeId = await settingUtils.getActivePersonaId(this.executor);
        return activeId ? this.persona.ref(activeId) : null;
      },
      set: async (id: string): Promise<void> =>
        settingUtils.setActivePersonaId(
          this.executor,
          id,
          this.setCurrentRevision,
        ),
    },
  };

  preset = {
    ref: (id: string): Preset =>
      new Preset(
        id,
        (...keys) => this.preset.read(id, ...keys),
        (patch) => this.preset.update(id, patch),
      ),
    load: async (id: string): Promise<Preset> => {
      await catalogUtils.assertPresetExists(this.executor, id);
      return this.preset.ref(id);
    },
    read: async <K extends keyof PresetFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<PresetFields, K>> =>
      catalogUtils.readPreset(this.executor, id, keys),
    update: async (id: string, patch: PresetUpdate): Promise<void> =>
      catalogUtils.updatePreset(
        this.executor,
        id,
        patch,
        this.setCurrentRevision,
      ),
    create: async (name: string): Promise<Preset> => {
      const id = await catalogUtils.createPreset(
        this.executor,
        name,
        this.setCurrentRevision,
      );
      return this.preset.ref(id);
    },
    delete: async (id: string): Promise<void> =>
      catalogUtils.deletePreset(this.executor, id, this.setCurrentRevision),
    count: async (): Promise<number> =>
      catalogUtils.countPresets(this.executor),
    list: async <K extends keyof PresetFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<Array<Pick<PresetFields, K> & { id: string; position: number }>> =>
      catalogUtils.listPresets(this.executor, options, keys),
    move: async (id: string, position: number): Promise<void> =>
      catalogUtils.movePreset(
        this.executor,
        id,
        position,
        this.setCurrentRevision,
      ),
    active: {
      get: async (): Promise<Preset | null> => {
        const activeId = await catalogUtils.getActivePresetId(this.executor);
        return activeId ? this.preset.ref(activeId) : null;
      },
      set: async (id: string): Promise<void> =>
        catalogUtils.setActivePresetId(
          this.executor,
          id,
          this.setCurrentRevision,
        ),
    },
  };

  lorebook = {
    count: async (): Promise<number> =>
      settingUtils.countLorebooks(this.executor),
    list: async (options: {
      offset: number;
      limit: number;
    }): Promise<Array<Pick<LorebookFields, "position" | "name">>> =>
      settingUtils.listLorebooks(this.executor, options),
    read: async (position: number): Promise<LorebookFields> =>
      settingUtils.readLorebook(this.executor, position),
    update: async (position: number, patch: LorebookUpdate): Promise<void> =>
      settingUtils.updateLorebook(
        this.executor,
        position,
        patch,
        this.setCurrentRevision,
      ),
    create: async (name: string): Promise<number> =>
      settingUtils.createLorebook(
        this.executor,
        name,
        this.setCurrentRevision,
      ),
    delete: async (position: number): Promise<void> =>
      settingUtils.deleteLorebook(
        this.executor,
        position,
        this.setCurrentRevision,
      ),
    move: async (position: number, to: number): Promise<void> =>
      settingUtils.moveLorebook(
        this.executor,
        position,
        to,
        this.setCurrentRevision,
      ),
  };

  module = {
    ref: (id: string): Module =>
      new Module(
        id,
        () => this.module.read(id),
        (patch) => this.module.update(id, patch),
      ),
    load: async (id: string): Promise<Module> => {
      await catalogUtils.assertModuleExists(this.executor, id);
      return this.module.ref(id);
    },
    read: async (id: string): Promise<ModuleFields> =>
      catalogUtils.readModule(this.executor, id),
    readMany: async (ids: readonly string[]): Promise<ModuleFields[]> =>
      catalogUtils.readManyModules(this.executor, ids),
    update: async (id: string, patch: ModuleUpdate): Promise<void> =>
      catalogUtils.updateModule(
        this.executor,
        id,
        patch,
        this.setCurrentRevision,
      ),
    create: async (name: string): Promise<Module> => {
      const id = await catalogUtils.createModule(
        this.executor,
        name,
        this.setCurrentRevision,
      );
      return this.module.ref(id);
    },
    delete: async (id: string): Promise<void> =>
      catalogUtils.deleteModule(this.executor, id, this.setCurrentRevision),
    count: async (): Promise<number> =>
      catalogUtils.countModules(this.executor),
    list: async <K extends keyof ModuleFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<Array<Pick<ModuleFields, K> & { id: string; position: number }>> =>
      catalogUtils.listModules(this.executor, options, keys),
    move: async (id: string, position: number): Promise<void> =>
      catalogUtils.moveModule(
        this.executor,
        id,
        position,
        this.setCurrentRevision,
      ),
  };

  prompt = {
    read: async (): Promise<PromptFields> =>
      settingUtils.readPromptSettings(this.executor),
    update: async (patch: PromptUpdate): Promise<void> =>
      settingUtils.updatePromptSettings(
        this.executor,
        patch,
        this.setCurrentRevision,
      ),
  };

  script = {
    count: async (): Promise<number> =>
      settingUtils.countScripts(this.executor),
    list: async (options: {
      offset: number;
      limit: number;
    }): Promise<
      Array<
        Pick<customscript, "comment" | "type" | "ableFlag"> & {
          position: number;
        }
      >
    > => settingUtils.listScripts(this.executor, options),
    read: async (position: number): Promise<customscript> =>
      settingUtils.readScript(this.executor, position),
    update: async (
      position: number,
      patch: Partial<customscript>,
    ): Promise<void> =>
      settingUtils.updateScript(
        this.executor,
        position,
        patch,
        this.setCurrentRevision,
      ),
    create: async (value: customscript, position?: number): Promise<number> =>
      settingUtils.createScript(
        this.executor,
        value,
        position,
        this.setCurrentRevision,
      ),
    delete: async (position: number): Promise<void> =>
      settingUtils.deleteScript(
        this.executor,
        position,
        this.setCurrentRevision,
      ),
    move: async (position: number, to: number): Promise<void> =>
      settingUtils.moveScript(
        this.executor,
        position,
        to,
        this.setCurrentRevision,
      ),
  };

  pluginCustomStorage = {
    count: async (): Promise<number> =>
      catalogUtils.countPluginCustomStorage(this.executor),
    keys: async (options: {
      offset: number;
      limit: number;
    }): Promise<string[]> =>
      catalogUtils.listPluginCustomStorageKeys(this.executor, options),
    get: async (key: string): Promise<PluginStorageValue> =>
      catalogUtils.getPluginCustomStorageValue(this.executor, key),
    set: async (key: string, value: PluginStorageValue): Promise<void> =>
      catalogUtils.setPluginCustomStorageValue(
        this.executor,
        key,
        value,
        this.setCurrentRevision,
      ),
    delete: async (key: string): Promise<void> =>
      catalogUtils.deletePluginCustomStorageValue(
        this.executor,
        key,
        this.setCurrentRevision,
      ),
    clear: async (): Promise<void> =>
      catalogUtils.clearPluginCustomStorage(
        this.executor,
        this.setCurrentRevision,
      ),
  };

  setting = {
    get: <K extends keyof SettingFields>(
      key: K,
    ): Promise<SettingFields[K] | undefined> =>
      settingUtils.readSetting(this.executor, key),
    set: <K extends keyof SettingFields>(
      key: K,
      value: SettingFields[K],
    ): Promise<void> =>
      settingUtils.setSetting(
        this.executor,
        key,
        value,
        this.setCurrentRevision,
      ),
    delete: <K extends keyof SettingFields>(key: K): Promise<void> =>
      settingUtils.deleteSetting(this.executor, key, this.setCurrentRevision),
    keys: (): Promise<Array<keyof SettingFields>> =>
      settingUtils.listSettingKeys(this.executor),
    getMany: <K extends keyof SettingFields>(
      keys: readonly K[],
    ): Promise<Partial<Pick<SettingFields, K>>> =>
      settingUtils.readSettingsMany(this.executor, keys),
  };

  coldStorage = {
    count: async (): Promise<number> =>
      catalogUtils.countColdStorage(this.executor),
    keys: async (options: {
      offset: number;
      limit: number;
    }): Promise<string[]> =>
      catalogUtils.listColdStorageKeys(this.executor, options),
    get: async (key: string): Promise<unknown | null> =>
      catalogUtils.getColdStorageItem(this.executor, key),
    set: async (key: string, value: unknown): Promise<void> =>
      catalogUtils.setColdStorageItem(this.executor, key, value),
    delete: async (keys: readonly string[]): Promise<number> =>
      catalogUtils.deleteColdStorageItems(this.executor, keys),
    prune: async (retainedKeys: readonly string[]): Promise<number> =>
      catalogUtils.pruneColdStorageItems(this.executor, retainedKeys),
  };

  /** Durable queue for a portable backup restore */
  restore = {
    begin: (input: {
      sourceRevision: number;
      recordCount: number;
    }): Promise<void> => this.restoreOps().begin(input),
    append: (records: readonly RestoreRecord[]): Promise<void> =>
      this.restoreOps().append(records),
    apply: (options?: {
      onProgress?: (progress: RestoreApplyProgress) => void;
    }): Promise<RestoreApplyResult> => this.restoreOps().apply(options),
    abort: (): Promise<void> => this.restoreOps().abort(),
    status: (): Promise<RestoreStagingStatus | null> =>
      this.restoreOps().status(),
  };

  /** SQL index of the external blob store */
  assetCatalog = {
    /** Reads the catalog mirror state without touching catalog rows */
    state: async (): Promise<AssetCatalogState> =>
      assetCatalogUtils.readCatalogState(this.executor),

    /** Reads one ordered slice of the catalog under a prefix */
    page: async (
      prefix: string,
      options: { offset: number; limit: number },
    ): Promise<AssetCatalogPage> =>
      assetCatalogUtils.listCatalogPage(this.executor, prefix, options),

    /** Counts catalog rows under a prefix without reading them */
    count: async (prefix = ""): Promise<number> =>
      assetCatalogUtils.countCatalogRows(this.executor, prefix),

    /** Reports catalog object count and total byte size */
    stats: async (): Promise<AssetCatalogStats> =>
      assetCatalogUtils.readCatalogStats(this.executor),

    /** Writes entries, overwriting rows with the same key */
    upsert: async (entries: readonly AssetCatalogInput[]): Promise<number> =>
      assetCatalogUtils.upsertCatalogEntries(this.executor, entries),

    /** Deletes the given keys and returns the number removed */
    remove: async (keys: readonly string[]): Promise<number> =>
      assetCatalogUtils.removeCatalogKeys(this.executor, keys),

    /** Replaces every catalog row inside a non-empty prefix */
    replace: async (
      prefix: string,
      entries: readonly AssetCatalogInput[],
    ): Promise<number> =>
      assetCatalogUtils.replaceCatalogPrefix(this.executor, prefix, entries),

    /** Replaces the whole catalog and records the mirror state */
    replaceAll: async (
      entries: readonly AssetCatalogInput[],
      sourceId: string | null = null,
    ): Promise<number> =>
      assetCatalogUtils.replaceAllCatalogEntries(
        this.executor,
        entries,
        sourceId,
      ),
  };
}
