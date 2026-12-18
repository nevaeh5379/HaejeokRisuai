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
  RestoreApplyResult,
  RestoreRecord,
  RestoreStagingStatus,
  AssetCatalogInput,
  AssetCatalogPage,
  AssetCatalogState,
  AssetCatalogStats,
  SqlStorageSyncSummary,
  State,
} from "../../shared/storage/src/sqlStorage.ts";
import type { FetchTransport } from "./transport.ts";

/**
 * Transport-agnostic {@link ISqlStorage} client that communicates with any
 * `BackendApiRouter` (Dedicated Web Worker, external Node server, or Tauri
 * loopback server) over the unified `/api/v1/storage/rpc` HTTP contract.
 */
export class RpcSqlStorage implements ISqlStorage {
  readonly backendKind: SqlBackendKind;
  private readonly transport: FetchTransport;
  private readonly onClose?: () => void;
  private enabled = false;
  private currentRevision = 0;

  /**
   * Creates an {@link RpcSqlStorage} client backed by the given {@link FetchTransport}.
   *
   * @param transport - HTTP or Web Worker fetch transport.
   * @param backendKind - Backend kind reported to the frontend.
   * @param onClose - Optional teardown callback (e.g. terminating a Web Worker).
   */
  constructor(
    transport: FetchTransport,
    backendKind: SqlBackendKind = "web-sqlite",
    onClose?: () => void,
  ) {
    this.transport = transport;
    this.backendKind = backendKind;
    this.onClose = onClose;
  }

  private async rpc<T>(
    domain: string,
    method: string,
    args: unknown[] = [],
  ): Promise<T> {
    const encodedArgs = args.map((arg) =>
      arg === undefined ? { __type: "undefined" } : arg,
    );
    // Relative path so every transport resolves it: the worker ignores the host
    // and the HTTP transport prefixes its base, which keeps the call same-origin
    // and therefore free of CORS preflighting.
    // 모든 전송 계층이 해석할 수 있도록 상대 경로를 씁니다. 워커는 호스트를 무시하고
    // HTTP 전송 계층은 베이스를 앞에 붙이므로, 호출이 동일 출처로 유지되어 CORS
    // 사전 요청이 발생하지 않습니다.
    const res = await this.transport("/api/v1/storage/rpc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ domain, method, args: encodedArgs }),
    });
    const body = (await res.json()) as {
      result?: unknown;
      __type?: string;
      entries?: [unknown, unknown][];
      error?: string;
    };
    if (!res.ok) {
      throw new Error(body.error ?? `Storage RPC failed (${res.status})`);
    }
    if (body.__type === "undefined") {
      return undefined as T;
    }
    if (body.__type === "Map" && Array.isArray(body.entries)) {
      return new Map(body.entries) as unknown as T;
    }
    return body.result as T;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  getRevision(): number {
    return this.currentRevision;
  }

  async getState(): Promise<State> {
    const state = await this.rpc<State>("root", "getState");
    this.currentRevision = state.revision;
    return state;
  }

  async init(): Promise<boolean> {
    if (this.enabled) return true;
    const ok = await this.rpc<boolean>("root", "init");
    if (ok) {
      await this.getState();
      this.enabled = true;
    }
    return ok;
  }

  async close(): Promise<void> {
    this.enabled = false;
    await this.rpc<void>("root", "close").catch(() => {});
    this.onClose?.();
  }

  async getStorageSyncSummary(): Promise<SqlStorageSyncSummary | null> {
    const summary = await this.rpc<SqlStorageSyncSummary | null>(
      "root",
      "getStorageSyncSummary",
    );
    if (summary) this.currentRevision = summary.revision;
    return summary;
  }

  async exportSnapshot(): Promise<SqlDatabaseSnapshotResult | null> {
    const snap = await this.rpc<SqlDatabaseSnapshotResult | null>(
      "root",
      "exportSnapshot",
    );
    if (snap) this.currentRevision = snap.revision;
    return snap;
  }

  async commit(commit: SqlCommit): Promise<SqlCommitResult> {
    const res = await this.rpc<SqlCommitResult>("root", "commit", [commit]);
    this.currentRevision = res.revision;
    return res;
  }

  async replace(
    database: Database,
    onProgress?: (status: string, progress?: number) => void,
  ): Promise<boolean> {
    onProgress?.("Replacing database...", 0.1);
    const ok = await this.rpc<boolean>("root", "replace", [database]);
    await this.getState();
    onProgress?.("Database replacement complete", 1);
    return ok;
  }

  table = {
    list: (): Promise<NodePostgresTableInfo[]> =>
      this.rpc("table", "list"),
    data: (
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
      this.rpc("table", "data", [table, options]),
  };

  stats = {
    tokenUsage: (): Promise<NodePostgresTokenUsage[]> =>
      this.rpc("stats", "tokenUsage"),
    botChats: (): Promise<NodePostgresBotChatStats[]> =>
      this.rpc("stats", "botChats"),
  };

  revision = {
    list: (limit?: number): Promise<NodePostgresRevision[]> =>
      this.rpc("revision", "list", [limit]),
    details: (revisionId: number): Promise<NodePostgresRevisionDetails | null> =>
      this.rpc("revision", "details", [revisionId]),
    diff: (
      baseId: number,
      targetId: number,
    ): Promise<NodePostgresRevisionDiff | null> =>
      this.rpc("revision", "diff", [baseId, targetId]),
    previewRestore: (
      revisionId: number,
    ): Promise<NodePostgresRestorePreview | null> =>
      this.rpc("revision", "previewRestore", [revisionId]),
    restore: async (
      revisionId: number,
    ): Promise<{ revision: number; revisionId: number }> => {
      const res = await this.rpc<{ revision: number; revisionId: number }>(
        "revision",
        "restore",
        [revisionId],
      );
      this.currentRevision = res.revision;
      return res;
    },
  };

  character = {
    count: (): Promise<number> => this.rpc("character", "count"),
    list: (options: {
      offset: number;
      limit: number;
    }): Promise<SqlCharacterListItem[]> =>
      this.rpc("character", "list", [options]),
    searchByTag: (
      tag: string,
      limit?: number,
    ): Promise<NodePostgresCharacterSearchResult[]> =>
      this.rpc("character", "searchByTag", [tag, limit]),
    searchByName: (
      name: string,
      limit?: number,
    ): Promise<NodePostgresCharacterSearchResult[]> =>
      this.rpc("character", "searchByName", [name, limit]),
    ref: (id: string): Character =>
      new Character(
        id,
        (...keys) => this.character.read(id, ...keys),
        (patch) => this.character.update(id, patch),
      ),
    load: async (id: string): Promise<Character> => {
      await this.rpc("character", "load", [id]);
      return this.character.ref(id);
    },
    create: async (name: string, chaId?: string): Promise<Character> => {
      const handle = await this.rpc<{ id: string }>("character", "create", [
        name,
        chaId,
      ]);
      return this.character.ref(handle.id);
    },
    read: <K extends keyof CharacterFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<CharacterFields, K>> =>
      this.rpc("character", "read", [id, ...keys]),
    readMany: <K extends keyof CharacterFields>(
      ids: readonly string[],
      keys: readonly K[],
    ): Promise<Array<Pick<CharacterFields, K> & { chaId: string }>> =>
      this.rpc("character", "readMany", [ids, keys]),
    update: (id: string, patch: CharacterUpdate): Promise<void> =>
      this.rpc("character", "update", [id, patch]),
    position: {
      max: (): Promise<number> => this.rpc("character.position", "max"),
    },
  };

  chat = {
    ref: (id: string): Chat =>
      new Chat(
        id,
        (...keys) => this.chat.read(id, ...keys),
        (patch) => this.chat.update(id, patch),
      ),
    load: async (id: string): Promise<Chat> => {
      await this.rpc("chat", "load", [id]);
      return this.chat.ref(id);
    },
    read: <K extends keyof ChatFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<ChatFields, K>> =>
      this.rpc("chat", "read", [id, ...keys]),
    readMany: <K extends keyof ChatFields>(
      ids: readonly string[],
      keys: readonly [K, ...K[]],
    ): Promise<Array<Pick<ChatFields, K> & { id: string }>> =>
      this.rpc("chat", "readMany", [ids, keys]),
    update: (id: string, patch: ChatUpdate): Promise<void> =>
      this.rpc("chat", "update", [id, patch]),
    count: (characterId: string): Promise<number> =>
      this.rpc("chat", "count", [characterId]),
    list: (
      characterId: string,
      options?: { offset?: number; limit?: number },
    ): Promise<SqlChatListItem[]> =>
      this.rpc("chat", "list", [characterId, options]),
    create: async (
      characterId: string,
      name: string,
      position?: number,
    ): Promise<Chat> => {
      const handle = await this.rpc<{ id: string }>("chat", "create", [
        characterId,
        name,
        position,
      ]);
      return this.chat.ref(handle.id);
    },
    delete: (id: string): Promise<void> => this.rpc("chat", "delete", [id]),
    move: (id: string, position: number): Promise<void> =>
      this.rpc("chat", "move", [id, position]),
    listRecent: (limit?: number, activeChatId?: string): Promise<RecentChat[]> =>
      this.rpc("chat", "listRecent", [limit, activeChatId]),
    position: {
      max: (id: string): Promise<number> =>
        this.rpc("chat.position", "max", [id]),
    },
    folder: {
      list: (characterId: string): Promise<ChatFolder[]> =>
        this.rpc("chat.folder", "list", [characterId]),
      create: (
        characterId: string,
        name: string,
        position?: number,
      ): Promise<ChatFolder> =>
        this.rpc("chat.folder", "create", [characterId, name, position]),
      update: (
        characterId: string,
        folderId: string,
        patch: ChatFolderUpdate,
      ): Promise<void> =>
        this.rpc("chat.folder", "update", [characterId, folderId, patch]),
      delete: (characterId: string, folderId: string): Promise<void> =>
        this.rpc("chat.folder", "delete", [characterId, folderId]),
      move: (
        characterId: string,
        folderId: string,
        position: number,
      ): Promise<void> =>
        this.rpc("chat.folder", "move", [characterId, folderId, position]),
    },
  };

  message = {
    save: async (
      chatId: string,
      message: Message & { position: number },
    ): Promise<SqlCommitResult> => {
      const res = await this.rpc<SqlCommitResult>("message", "save", [
        chatId,
        message,
      ]);
      this.currentRevision = res.revision;
      return res;
    },
    delete: async (
      chatId: string,
      messageId: string,
    ): Promise<SqlCommitResult> => {
      const res = await this.rpc<SqlCommitResult>("message", "delete", [
        chatId,
        messageId,
      ]);
      this.currentRevision = res.revision;
      return res;
    },
    list: (
      chatId: string,
      options?: { mode?: "full" | "generation" },
    ): Promise<Message[]> => this.rpc("message", "list", [chatId, options]),
    listMany: (
      chatIds: readonly string[],
      options?: { mode?: "full" | "generation" },
    ): Promise<Record<string, Message[]>> =>
      this.rpc("message", "listMany", [chatIds, options]),
    page: (
      chatId: string,
      before: number | undefined,
      limit: number,
    ): Promise<SqlMessagePage> =>
      this.rpc("message", "page", [chatId, before, limit]),
    search: (
      query: string,
      scope?: "all" | "active" | "cold",
      limit?: number,
    ): Promise<NodePostgresMessageSearchResult[]> =>
      this.rpc("message", "search", [query, scope, limit]),
  };

  branch = {
    list: (chatId: string): Promise<SqlChatBranchSummary[]> =>
      this.rpc("branch", "list", [chatId]),
    graph: (chatId: string): Promise<SqlChatBranchGraphData> =>
      this.rpc("branch", "graph", [chatId]),
    graphPage: (
      chatId: string,
      offset: number,
      limit: number,
    ): Promise<SqlChatBranchGraphPage> =>
      this.rpc("branch", "graphPage", [chatId, offset, limit]),
    messages: (
      chatId: string,
      branchId: string,
      options?: {
        messageLimit?: number;
        mode?: "full" | "generation" | "graph";
      },
    ): Promise<Message[]> =>
      this.rpc("branch", "messages", [chatId, branchId, options]),
    create: (input: SqlCreateChatBranchInput): Promise<SqlChatBranchSummary> =>
      this.rpc("branch", "create", [input]),
    activate: (chatId: string, branchId: string): Promise<void> =>
      this.rpc("branch", "activate", [chatId, branchId]),
  };

  readonly plugin: IPluginStorage = {
    script: {
      load: (pluginId: string): Promise<PluginScript | null> =>
        this.rpc("plugin.script", "load", [pluginId]),
      upsert: (script: PluginScript): Promise<void> =>
        this.rpc("plugin.script", "upsert", [script]),
      upsertMany: (scripts: readonly PluginScript[]): Promise<void> =>
        this.rpc("plugin.script", "upsertMany", [scripts]),
    },
    load: (pluginId: string): Promise<PluginMetadata | null> =>
      this.rpc("plugin", "load", [pluginId]),
    loadAll: (options?: PluginLoadOptions): Promise<PluginMetadata[]> =>
      this.rpc("plugin", "loadAll", [options]),
    upsert: (plugin: PluginMetadata): Promise<void> =>
      this.rpc("plugin", "upsert", [plugin]),
    upsertMany: (plugins: readonly PluginMetadata[]): Promise<void> =>
      this.rpc("plugin", "upsertMany", [plugins]),
    delete: (pluginId: string): Promise<void> =>
      this.rpc("plugin", "delete", [pluginId]),
    deleteMany: (pluginIds: readonly string[]): Promise<void> =>
      this.rpc("plugin", "deleteMany", [pluginIds]),
    setEnabled: (pluginId: string, enabled: boolean): Promise<void> =>
      this.rpc("plugin", "setEnabled", [pluginId, enabled]),
    reorder: (pluginIds: readonly string[]): Promise<void> =>
      this.rpc("plugin", "reorder", [pluginIds]),
  };

  authorNote = {
    ref: (id: string): AuthorNote =>
      new AuthorNote(
        id,
        () => this.authorNote.read(id),
        (patch) => this.authorNote.update(id, patch),
      ),
    load: async (id: string): Promise<AuthorNote> => {
      await this.rpc("authorNote", "load", [id]);
      return this.authorNote.ref(id);
    },
    read: (id: string): Promise<AuthorNoteFields> =>
      this.rpc("authorNote", "read", [id]),
    update: (id: string, patch: AuthorNoteUpdate): Promise<void> =>
      this.rpc("authorNote", "update", [id, patch]),
    create: async (name: string, content?: string): Promise<AuthorNote> => {
      const handle = await this.rpc<{ id: string }>("authorNote", "create", [
        name,
        content,
      ]);
      return this.authorNote.ref(handle.id);
    },
    delete: (id: string): Promise<void> =>
      this.rpc("authorNote", "delete", [id]),
    count: (): Promise<number> => this.rpc("authorNote", "count"),
    list: <K extends "name" | "updatedAt" = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<Array<Pick<AuthorNoteFields, K> & { id: string }>> =>
      this.rpc("authorNote", "list", [options, ...keys]),
    scriptWrite: {
      get: (): Promise<boolean> => this.rpc("authorNote.scriptWrite", "get"),
      set: (enabled: boolean): Promise<void> =>
        this.rpc("authorNote.scriptWrite", "set", [enabled]),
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
      await this.rpc("persona", "load", [id]);
      return this.persona.ref(id);
    },
    read: (id: string): Promise<PersonaFields> =>
      this.rpc("persona", "read", [id]),
    update: (id: string, patch: PersonaUpdate): Promise<void> =>
      this.rpc("persona", "update", [id, patch]),
    create: async (name: string): Promise<Persona> => {
      const handle = await this.rpc<{ id: string }>("persona", "create", [
        name,
      ]);
      return this.persona.ref(handle.id);
    },
    delete: (id: string): Promise<void> => this.rpc("persona", "delete", [id]),
    count: (): Promise<number> => this.rpc("persona", "count"),
    list: <K extends keyof PersonaFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<Array<Pick<PersonaFields, K> & { id: string; position: number }>> =>
      this.rpc("persona", "list", [options, ...keys]),
    move: (id: string, position: number): Promise<void> =>
      this.rpc("persona", "move", [id, position]),
    active: {
      get: async (): Promise<Persona | null> => {
        const handle = await this.rpc<{ id: string } | null>(
          "persona.active",
          "get",
        );
        return handle ? this.persona.ref(handle.id) : null;
      },
      set: (id: string): Promise<void> =>
        this.rpc("persona.active", "set", [id]),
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
      await this.rpc("preset", "load", [id]);
      return this.preset.ref(id);
    },
    read: <K extends keyof PresetFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<PresetFields, K>> =>
      this.rpc("preset", "read", [id, ...keys]),
    update: (id: string, patch: PresetUpdate): Promise<void> =>
      this.rpc("preset", "update", [id, patch]),
    create: async (name: string): Promise<Preset> => {
      const handle = await this.rpc<{ id: string }>("preset", "create", [name]);
      return this.preset.ref(handle.id);
    },
    delete: (id: string): Promise<void> => this.rpc("preset", "delete", [id]),
    count: (): Promise<number> => this.rpc("preset", "count"),
    list: <K extends keyof PresetFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<Array<Pick<PresetFields, K> & { id: string; position: number }>> =>
      this.rpc("preset", "list", [options, ...keys]),
    move: (id: string, position: number): Promise<void> =>
      this.rpc("preset", "move", [id, position]),
    active: {
      get: async (): Promise<Preset | null> => {
        const handle = await this.rpc<{ id: string } | null>(
          "preset.active",
          "get",
        );
        return handle ? this.preset.ref(handle.id) : null;
      },
      set: (id: string): Promise<void> =>
        this.rpc("preset.active", "set", [id]),
    },
  };

  lorebook = {
    count: (): Promise<number> => this.rpc("lorebook", "count"),
    list: (options: {
      offset: number;
      limit: number;
    }): Promise<Array<Pick<LorebookFields, "position" | "name">>> =>
      this.rpc("lorebook", "list", [options]),
    read: (position: number): Promise<LorebookFields> =>
      this.rpc("lorebook", "read", [position]),
    update: (position: number, patch: LorebookUpdate): Promise<void> =>
      this.rpc("lorebook", "update", [position, patch]),
    create: (name: string): Promise<number> =>
      this.rpc("lorebook", "create", [name]),
    delete: (position: number): Promise<void> =>
      this.rpc("lorebook", "delete", [position]),
    move: (position: number, to: number): Promise<void> =>
      this.rpc("lorebook", "move", [position, to]),
  };

  module = {
    ref: (id: string): Module =>
      new Module(
        id,
        () => this.module.read(id),
        (patch) => this.module.update(id, patch),
      ),
    load: async (id: string): Promise<Module> => {
      await this.rpc("module", "load", [id]);
      return this.module.ref(id);
    },
    read: (id: string): Promise<ModuleFields> =>
      this.rpc("module", "read", [id]),
    update: (id: string, patch: ModuleUpdate): Promise<void> =>
      this.rpc("module", "update", [id, patch]),
    create: async (name: string): Promise<Module> => {
      const handle = await this.rpc<{ id: string }>("module", "create", [name]);
      return this.module.ref(handle.id);
    },
    delete: (id: string): Promise<void> => this.rpc("module", "delete", [id]),
    count: (): Promise<number> => this.rpc("module", "count"),
    list: <K extends keyof ModuleFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<Array<Pick<ModuleFields, K> & { id: string; position: number }>> =>
      this.rpc("module", "list", [options, ...keys]),
    move: (id: string, position: number): Promise<void> =>
      this.rpc("module", "move", [id, position]),
  };

  prompt = {
    read: (): Promise<PromptFields> => this.rpc("prompt", "read"),
    update: (patch: PromptUpdate): Promise<void> =>
      this.rpc("prompt", "update", [patch]),
  };

  script = {
    count: (): Promise<number> => this.rpc("script", "count"),
    list: (options: {
      offset: number;
      limit: number;
    }): Promise<
      Array<
        Pick<customscript, "comment" | "type" | "ableFlag"> & {
          position: number;
        }
      >
    > => this.rpc("script", "list", [options]),
    read: (position: number): Promise<customscript> =>
      this.rpc("script", "read", [position]),
    update: (position: number, patch: Partial<customscript>): Promise<void> =>
      this.rpc("script", "update", [position, patch]),
    create: (value: customscript, position?: number): Promise<number> =>
      this.rpc("script", "create", [value, position]),
    delete: (position: number): Promise<void> =>
      this.rpc("script", "delete", [position]),
    move: (position: number, to: number): Promise<void> =>
      this.rpc("script", "move", [position, to]),
  };

  pluginCustomStorage = {
    count: (): Promise<number> => this.rpc("pluginCustomStorage", "count"),
    keys: (options: { offset: number; limit: number }): Promise<string[]> =>
      this.rpc("pluginCustomStorage", "keys", [options]),
    get: (key: string): Promise<PluginStorageValue> =>
      this.rpc("pluginCustomStorage", "get", [key]),
    set: (key: string, value: PluginStorageValue): Promise<void> =>
      this.rpc("pluginCustomStorage", "set", [key, value]),
    delete: (key: string): Promise<void> =>
      this.rpc("pluginCustomStorage", "delete", [key]),
    clear: (): Promise<void> => this.rpc("pluginCustomStorage", "clear"),
  };

  setting = {
    get: <K extends keyof SettingFields>(
      key: K,
    ): Promise<SettingFields[K] | undefined> =>
      this.rpc("setting", "get", [key]),
    set: <K extends keyof SettingFields>(
      key: K,
      value: SettingFields[K],
    ): Promise<void> => this.rpc("setting", "set", [key, value]),
    delete: <K extends keyof SettingFields>(key: K): Promise<void> =>
      this.rpc("setting", "delete", [key]),
    keys: (): Promise<Array<keyof SettingFields>> =>
      this.rpc("setting", "keys"),
    getMany: <K extends keyof SettingFields>(
      keys: readonly K[],
    ): Promise<Partial<Pick<SettingFields, K>>> =>
      this.rpc("setting", "getMany", [keys]),
  };

  coldStorage = {
    count: (): Promise<number> => this.rpc("coldStorage", "count"),
    keys: (options: { offset: number; limit: number }): Promise<string[]> =>
      this.rpc("coldStorage", "keys", [options]),
    get: (key: string): Promise<unknown | null> =>
      this.rpc("coldStorage", "get", [key]),
    set: (key: string, value: unknown): Promise<void> =>
      this.rpc("coldStorage", "set", [key, value]),
    delete: (keys: readonly string[]): Promise<number> =>
      this.rpc("coldStorage", "delete", [keys]),
    prune: (retainedKeys: readonly string[]): Promise<number> =>
      this.rpc("coldStorage", "prune", [retainedKeys]),
  };

  restore = {
    begin: (input: {
      sourceRevision: number;
      recordCount: number;
    }): Promise<void> => this.rpc("restore", "begin", [input]),
    append: (records: readonly RestoreRecord[]): Promise<void> =>
      this.rpc("restore", "append", [records]),
    // Progress is reported by the server through the realtime hub, so the RPC
    // call only resolves with the final result and the callback is ignored.
    // 진행률은 서버가 실시간 허브로 보고하므로, RPC 호출은 최종 결과만 반환하며
    // 콜백은 사용하지 않습니다.
    apply: (): Promise<RestoreApplyResult> =>
      // Progress is reported by the server through the realtime hub, so the RPC
      // call only resolves with the final result.
      // 진행률은 서버가 실시간 허브로 보고하므로, RPC 호출은 최종 결과만 반환합니다.
      this.rpc("restore", "apply", [{}]),
    abort: (): Promise<void> => this.rpc("restore", "abort"),
    status: (): Promise<RestoreStagingStatus | null> =>
      this.rpc("restore", "status"),
  };

  assetCatalog = {
    state: (): Promise<AssetCatalogState> =>
      this.rpc("assetCatalog", "state"),
    page: (
      prefix: string,
      options: { offset: number; limit: number },
    ): Promise<AssetCatalogPage> =>
      this.rpc("assetCatalog", "page", [prefix, options]),
    count: (prefix?: string): Promise<number> =>
      this.rpc("assetCatalog", "count", [prefix]),
    stats: (): Promise<AssetCatalogStats> =>
      this.rpc("assetCatalog", "stats"),
    upsert: (entries: readonly AssetCatalogInput[]): Promise<number> =>
      this.rpc("assetCatalog", "upsert", [entries]),
    remove: (keys: readonly string[]): Promise<number> =>
      this.rpc("assetCatalog", "remove", [keys]),
    replace: (
      prefix: string,
      entries: readonly AssetCatalogInput[],
    ): Promise<number> =>
      this.rpc("assetCatalog", "replace", [prefix, entries]),
    replaceAll: (
      entries: readonly AssetCatalogInput[],
      sourceId?: string | null,
    ): Promise<number> =>
      this.rpc("assetCatalog", "replaceAll", [entries, sourceId]),
  };
}
