import type {
  AuthorNoteMetadata,
  AuthorNoteRow,
} from "@risuai/protocol/src/authorNotes.ts";
import { createSqlMessageMutations } from "../sqlCommitCoordinator";
import localforage from "localforage";

const SHARED_TEXT_ENCODER = new TextEncoder();
import { getNodeClientSessionId } from "../../../network/nodeClientSession";
import {
  Character,
  characterDefault,
  type CharacterFields,
  type CharacterUpdate,
} from "@risuai/protocol/domain/character.ts";
import {
  Chat,
  type ChatFields,
  type ChatUpdate,
} from "@risuai/protocol/domain/chat.ts";
import {
  AuthorNote,
  type AuthorNoteFields,
  type AuthorNoteUpdate,
} from "@risuai/protocol/domain/authorNote.ts";
import {
  Persona,
  type PersonaFields,
  type PersonaUpdate,
} from "@risuai/protocol/domain/persona.ts";
import {
  Preset,
  type PresetFields,
  type PresetUpdate,
} from "@risuai/protocol/domain/preset.ts";
import type {
  LorebookFields,
  LorebookUpdate,
} from "@risuai/protocol/domain/lorebook.ts";
import {
  Module,
  type ModuleFields,
  type ModuleUpdate,
} from "@risuai/protocol/domain/module.ts";
import type {
  PromptFields,
  PromptUpdate,
} from "@risuai/protocol/domain/prompt.ts";
import type { PluginStorageValue } from "@risuai/protocol/domain/pluginTypes.ts";
import type {
  Message,
  RisuPersona,
  loreBook,
  customscript,
} from "@risuai/protocol/domain/database.ts";
import type { Database } from "@risuai/protocol/domain/legacy/database.ts";
import type { RisuModule } from "@risuai/protocol/domain/modules.ts";
import type {
  INodeSqlStorageAdmin,
  State,
  SqlCharacterListItem,
  SqlChatListItem,
  SqlDatabaseSnapshotResult,
  SqlMessagePage,
  SqlStorageSyncSummary,
  RecentChat,
  SqlChatBranchSummary,
  SqlChatBranchGraphData,
  SqlChatBranchGraphPage,
  SqlCreateChatBranchInput,
  BotPresetSummary,
  StoredBotPreset,
} from "@risuai/storage-core/sqlStorage";
import {
  buildSqlReplaceCommit,
  createEmptySqlCommit,
  type SqlCommit,
  type SqlCommitResult,
} from "../sqlCommit";
import { v4 as uuidv4 } from "uuid";
import { BoundedCache } from "../../../memory/boundedCache";
import {
  decodePluginStorageRecord,
  decodePluginStorageValue,
  encodePluginStorageValue,
} from "../pluginStorageValueCodec";
import {
  createSameOriginNodeApiClient,
  type NodeApiClient,
} from "@risuai/storage-remote/nodeApiClient";
import {
  RemoteDatabaseAdminClient,
  type RemoteDatabaseConfig,
} from "@risuai/storage-remote/remoteDatabaseAdminClient";
import { RemoteColdStorageClient } from "@risuai/storage-remote/remoteColdStorageClient";
import { RemoteDatabaseBackupClient } from "@risuai/storage-remote/remoteDatabaseBackupClient";
import { RemoteLocalBackupClient } from "@risuai/storage-remote/remoteLocalBackupClient";
import {
  RemoteSqlCommitClient,
  NodeSqlPayloadTooLargeError,
  NodeSqlRevisionConflictError,
} from "@risuai/storage-remote/remoteSqlCommitClient";
import { RemoteSqlReadClient } from "@risuai/storage-remote/remoteSqlReadClient";
import { RemoteSqlDocumentClient } from "@risuai/storage-remote/remoteSqlDocumentClient";
import type { IPluginStorage } from "@risuai/protocol/domain/pluginStorage.ts";
import { NodePluginStorage } from "./nodePluginStorage";
import { encodeStorageSyncValue } from "@risuai/protocol/storageSyncValueCodec.ts";
import {
  PortableDatabaseStreamValidator,
  type PortableDatabaseStreamRestoreProgress,
} from "../../backup/portableDatabaseStreamRestore";
import type {
  PortableDatabaseStreamFragment,
  PortableDatabaseStreamManifest,
} from "../../backup/portableDatabaseStream";

import type {
  DbVendor,
  NodePostgresServerConfig,
  NodePostgresServerConfigUpdate,
  NodeSqlStorageRuntime,
  NodeSqlStorageRuntimeError,
} from "../../../../../shared/protocol/storageConfig.ts";
export type {
  DbVendor,
  NodePostgresServerConfig,
  NodePostgresServerConfigUpdate,
  NodeSqlStorageRuntime,
  NodeSqlStorageRuntimeError,
} from "../../../../../shared/protocol/storageConfig.ts";

import type {
  NodePostgresRevision,
  NodePostgresAuditLogItem,
  NodePostgresTableSummary,
  NodePostgresRevisionDetails,
  NodePostgresRevisionDiff,
  NodePostgresRestorePreview,
  NodePostgresMessageSearchResult,
  NodePostgresTokenUsage,
  NodePostgresBotChatStats,
  NodePostgresCharacterSearchResult,
  NodePostgresTableInfo,
  NodePostgresColumnInfo,
  NodePostgresTableData,
  NodeBackupMirroringConfig,
  NodeBackupSnapshotConfig,
  NodeBackupConfig,
  NodeBackupConfigUpdate,
  NodeBackupProgressEvent,
  NodeBackupFullSyncResult,
} from "../../../../../shared/protocol/databaseApi.ts";
export type {
  NodePostgresRevision,
  NodePostgresAuditLogItem,
  NodePostgresTableSummary,
  NodePostgresRevisionDetails,
  NodePostgresRevisionDiff,
  NodePostgresRestorePreview,
  NodePostgresMessageSearchResult,
  NodePostgresTokenUsage,
  NodePostgresBotChatStats,
  NodePostgresCharacterSearchResult,
  NodePostgresTableInfo,
  NodePostgresColumnInfo,
  NodePostgresTableData,
  NodeBackupMirroringConfig,
  NodeBackupSnapshotConfig,
  NodeBackupConfig,
  NodeBackupConfigUpdate,
  NodeBackupProgressEvent,
  NodeBackupFullSyncResult,
} from "../../../../../shared/protocol/databaseApi.ts";

export interface SqlVendorFormValues {
  connectionString?: string;
  server?: string;
  database?: string;
  user?: string;
  password?: string;
  tnsAlias?: string;
  walletPath?: string;
  walletPassword?: string;
  port?: number;
  poolMax: number;
}

export function buildSqlVendorParams(
  vendor: DbVendor,
  values: SqlVendorFormValues,
): Record<string, unknown> {
  if (vendor === "postgres") {
    return {
      connectionString: values.connectionString?.trim() || "",
      poolMax: values.poolMax,
    };
  }

  if (vendor === "oracle") {
    return {
      user: values.user?.trim() || "",
      password: values.password || "",
      tnsAlias: values.tnsAlias?.trim() || "",
      walletPath: values.walletPath?.trim() || undefined,
      walletPassword: values.walletPassword || undefined,
      poolMax: values.poolMax,
    };
  }

  return {
    server: values.server?.trim() || "",
    database: values.database?.trim() || "",
    user: values.user?.trim() || "",
    password: values.password || "",
    port: values.port || 1433,
    poolMax: values.poolMax,
  };
}

export function isSqlVendorParamsComplete(
  vendor: DbVendor,
  values: SqlVendorFormValues,
): boolean {
  const params = buildSqlVendorParams(vendor, values);
  if (vendor === "postgres") return Boolean(params.connectionString);

  if (vendor === "oracle") {
    return Boolean(params.user && params.password && params.tnsAlias);
  }

  return Boolean(
    params.server && params.database && params.user && params.password,
  );
}

export {
  NodeSqlPayloadTooLargeError,
  NodeSqlRevisionConflictError,
} from "@risuai/storage-remote/remoteSqlCommitClient";

export class NodeSqlStorage implements INodeSqlStorageAdmin {
  table = {
    list: async (): Promise<NodePostgresTableInfo[]> => {
      if (!(await this.ensureEnabled())) return [];
      const tables = await this.databaseAdmin.listDbTables();
      if (tables === null) {
        this.status = "disabled";
        return [];
      }
      return tables;
    },
    data: async (
      table: string,
      options: {
        offset?: number;
        limit?: number;
        sortColumn?: string;
        sortOrder?: "asc" | "desc";
        search?: string;
        columns?: string[];
      } = {},
    ): Promise<NodePostgresTableData> => {
      if (!(await this.ensureEnabled())) {
        throw new Error("PostgreSQL storage is disabled");
      }

      const data = await this.databaseAdmin.getDbTableData(table, options);
      if (data === null) {
        this.status = "disabled";
        throw new Error("PostgreSQL storage is disabled");
      }
      return data;
    },
  };

  stats = {
    tokenUsage: async (): Promise<NodePostgresTokenUsage[]> => {
      if (!(await this.ensureEnabled())) return [];
      return await this.databaseAdmin.getTokenUsage();
    },
    botChats: async (): Promise<NodePostgresBotChatStats[]> => {
      if (!(await this.ensureEnabled())) return [];
      return await this.databaseAdmin.getBotChatStats();
    },
  };

  revision = {
    list: async (limit?: number): Promise<NodePostgresRevision[]> => {
      if (!(await this.ensureEnabled())) return [];
      return await this.databaseAdmin.listRevisions(limit);
    },
    details: async (
      revisionId: number,
    ): Promise<NodePostgresRevisionDetails | null> => {
      if (!(await this.ensureEnabled())) return null;
      return await this.databaseAdmin.getRevisionDetails(revisionId);
    },
    diff: async (
      baseId: number,
      targetId: number,
    ): Promise<NodePostgresRevisionDiff | null> => {
      if (!(await this.ensureEnabled())) return null;
      return await this.databaseAdmin.getRevisionDiff(baseId, targetId);
    },
    previewRestore: async (
      revisionId: number,
    ): Promise<NodePostgresRestorePreview | null> => {
      if (!(await this.ensureEnabled())) return null;
      return await this.databaseAdmin.previewRestoreRevision(revisionId);
    },
    restore: async (
      revisionId: number,
    ): Promise<{ revision: number; revisionId: number }> => {
      if (!(await this.ensureEnabled())) {
        throw new Error("PostgreSQL storage is disabled");
      }

      const result = await this.databaseAdmin.restoreRevision(revisionId);
      this.currentRevision = result.revision;
      return result;
    },
  };

  coldStorage = {
    count: async (): Promise<number> => {
      if (!(await this.ensureEnabled())) return 0;
      return (await this.coldStorageClient.listItems()).length;
    },
    keys: async (options: {
      offset: number;
      limit: number;
    }): Promise<string[]> => {
      if (!(await this.ensureEnabled())) return [];
      const items = await this.coldStorageClient.listItems();
      return items.slice(options.offset, options.offset + options.limit);
    },
    get: async (key: string): Promise<unknown | null> => {
      if (!(await this.ensureEnabled())) return null;
      return await this.coldStorageClient.getItem(key);
    },
    set: async (key: string, value: unknown): Promise<void> => {
      if (!(await this.ensureEnabled())) return;
      await this.coldStorageClient.setItem(key, value);
    },
    delete: async (keys: readonly string[]): Promise<number> => {
      if (!(await this.ensureEnabled()) || keys.length === 0) return 0;
      return await this.coldStorageClient.removeItems([...keys]);
    },
    prune: async (retainedKeys: readonly string[]): Promise<number> => {
      if (!(await this.ensureEnabled())) return 0;
      return await this.coldStorageClient.prune([...retainedKeys]);
    },
  };

  setting = {
    keys: async (): Promise<string[]> => {
      if (!(await this.ensureEnabled())) return [];
      return await this.readClient.listSettingKeys();
    },
    get: async (key: string): Promise<unknown> => {
      if (!(await this.ensureEnabled())) return undefined;
      return await this.readClient.loadSettingKey(key);
    },
    set: async (key: string, value: unknown): Promise<void> => {
      const commit = createEmptySqlCommit(this.currentRevision, "setting:set");
      commit.root.upserts.push({ key, value });
      await this.commit(commit);
    },
    delete: async (key: string): Promise<void> => {
      const commit = createEmptySqlCommit(
        this.currentRevision,
        "setting:delete",
      );
      commit.root.deletes.push(key);
      await this.commit(commit);
    },
    getMany: async (keys: string[]): Promise<Map<string, unknown>> => {
      const result = new Map<string, unknown>();
      if (!(await this.ensureEnabled())) return result;
      await Promise.all(
        keys.map(async (key) => {
          const val = await this.readClient.loadSettingKey(key);
          if (val !== undefined) result.set(key, val);
        }),
      );
      return result;
    },
  };

  private loadAllScriptsInternal = async (): Promise<customscript[]> => {
    if (!(await this.ensureEnabled())) return [];
    let cached = this.memoryScriptsCache;
    if (!cached) {
      try {
        cached = await this.scriptsCacheForage.getItem("cache");
      } catch {
        cached = null;
      }
    }

    const result = await this.documentClient.loadScripts<customscript>(
      cached?.hash,
    );
    if (result.status === "not-modified" && cached) {
      return cached.globalscript ?? [];
    }
    if (result.status !== "ok") return [];
    const entry = {
      hash: result.body.hash,
      globalscript: result.body.globalscript ?? [],
    };
    this.memoryScriptsCache = entry;
    try {
      await this.scriptsCacheForage.setItem("cache", entry);
    } catch {}
    return entry.globalscript;
  };

  private saveAllScriptsInternal = async (
    scripts: customscript[],
  ): Promise<void> => {
    await this.setting.set("globalscript", scripts);
    this.memoryScriptsCache = null;
  };

  script = {
    count: async (): Promise<number> => {
      return (await this.loadAllScriptsInternal()).length;
    },
    list: async (options: {
      offset: number;
      limit: number;
    }): Promise<
      Array<
        Pick<customscript, "comment" | "type" | "ableFlag"> & {
          position: number;
        }
      >
    > => {
      const all = await this.loadAllScriptsInternal();
      return all
        .slice(options.offset, options.offset + options.limit)
        .map((s, idx) => ({
          position: options.offset + idx,
          comment: s.comment,
          type: s.type,
          ableFlag: s.ableFlag,
        }));
    },
    read: async (position: number): Promise<customscript> => {
      const all = await this.loadAllScriptsInternal();
      const item = all[position];
      if (!item) throw new Error(`Script not found at position ${position}`);
      return item;
    },
    update: async (
      position: number,
      patch: Partial<customscript>,
    ): Promise<void> => {
      const all = [...(await this.loadAllScriptsInternal())];
      if (!all[position]) {
        throw new Error(`Script not found at position ${position}`);
      }
      all[position] = { ...all[position], ...patch };
      await this.saveAllScriptsInternal(all);
    },
    create: async (value: customscript, position?: number): Promise<number> => {
      const all = [...(await this.loadAllScriptsInternal())];
      const idx =
        position !== undefined && position >= 0 && position <= all.length
          ? position
          : all.length;
      all.splice(idx, 0, value);
      await this.saveAllScriptsInternal(all);
      return idx;
    },
    delete: async (position: number): Promise<void> => {
      const all = [...(await this.loadAllScriptsInternal())];
      all.splice(position, 1);
      await this.saveAllScriptsInternal(all);
    },
    move: async (position: number, to: number): Promise<void> => {
      const all = [...(await this.loadAllScriptsInternal())];
      if (position < 0 || position >= all.length) return;
      const [item] = all.splice(position, 1);
      all.splice(Math.max(0, Math.min(to, all.length)), 0, item);
      await this.saveAllScriptsInternal(all);
    },
  };

  prompt = {
    read: async (): Promise<PromptFields> => {
      if (!(await this.ensureEnabled())) return {} as PromptFields;
      let cached = this.memoryPromptsCache;
      if (!cached) {
        try {
          cached = await this.promptsCacheForage.getItem("cache");
        } catch {
          cached = null;
        }
      }

      const result = await this.documentClient.loadPrompts<
        Record<string, unknown>
      >(cached?.hash);
      if (result.status === "not-modified" && cached) {
        return (cached.prompts ?? {}) as unknown as PromptFields;
      }
      if (result.status !== "ok") return {} as PromptFields;
      const entry = {
        hash: result.body.hash,
        prompts: result.body.prompts ?? {},
      };
      this.memoryPromptsCache = entry;
      try {
        await this.promptsCacheForage.setItem("cache", entry);
      } catch {}
      return entry.prompts as unknown as PromptFields;
    },
    update: async (patch: PromptUpdate): Promise<void> => {
      const commit = createEmptySqlCommit(
        this.currentRevision,
        "prompt:update",
      );
      for (const [key, value] of Object.entries(patch)) {
        commit.root.upserts.push({ key, value });
      }
      await this.commit(commit);
      this.memoryPromptsCache = null;
    },
  };

  private loadAllModulesInternal = async (): Promise<RisuModule[]> => {
    if (!(await this.ensureEnabled())) return [];
    let cached = this.memoryModulesCache;
    if (!cached) {
      try {
        cached = await this.modulesCacheForage.getItem("cache");
      } catch {
        cached = null;
      }
    }

    const result = await this.documentClient.loadModules<RisuModule>(
      cached?.hash,
    );
    if (result.status === "not-modified" && cached) {
      return cached.modules ?? [];
    }
    if (result.status !== "ok") return [];
    const entry = {
      hash: result.body.hash,
      modules: result.body.modules ?? [],
    };
    this.memoryModulesCache = entry;
    try {
      await this.modulesCacheForage.setItem("cache", entry);
    } catch {}
    return entry.modules;
  };

  module = {
    ref: (id: string): Module =>
      new Module(
        id,
        () => this.module.read(id),
        (patch) => this.module.update(id, patch),
      ),
    load: async (id: string): Promise<Module> => {
      await this.module.read(id);
      return this.module.ref(id);
    },
    read: async (id: string): Promise<ModuleFields> => {
      const all = await this.loadAllModulesInternal();
      const idx = all.findIndex((m) => m.id === id);
      if (idx < 0) throw new Error(`Module not found: ${id}`);
      return { ...(all[idx] as unknown as ModuleFields), position: idx };
    },
    update: async (id: string, patch: ModuleUpdate): Promise<void> => {
      const current = await this.module.read(id);
      const next = { ...current, ...patch, id };
      const commit = createEmptySqlCommit(
        this.currentRevision,
        "module:update",
      );
      commit.modules = {
        upserts: [{ id, position: current.position, data: next }],
        deletes: [],
      };
      await this.commit(commit);
      this.memoryModulesCache = null;
    },
    create: async (name: string): Promise<Module> => {
      const all = await this.loadAllModulesInternal();
      const id = uuidv4();
      const created: RisuModule = {
        name,
        description: "",
        id,
      };
      const commit = createEmptySqlCommit(
        this.currentRevision,
        "module:create",
      );
      commit.modules = {
        upserts: [{ id, position: all.length, data: created }],
        deletes: [],
      };
      await this.commit(commit);
      this.memoryModulesCache = null;
      return this.module.ref(id);
    },
    delete: async (id: string): Promise<void> => {
      const commit = createEmptySqlCommit(
        this.currentRevision,
        "module:delete",
      );
      commit.modules = { upserts: [], deletes: [id] };
      await this.commit(commit);
      this.memoryModulesCache = null;
    },
    count: async (): Promise<number> => {
      return (await this.loadAllModulesInternal()).length;
    },
    list: async <K extends keyof ModuleFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<Array<Pick<ModuleFields, K> & { id: string; position: number }>> => {
      const all = await this.loadAllModulesInternal();
      return all
        .slice(options.offset, options.offset + options.limit)
        .map((mod, idx) => {
          const full = {
            ...(mod as unknown as ModuleFields),
            position: options.offset + idx,
          };
          const row: Record<string, unknown> = {
            id: mod.id,
            position: options.offset + idx,
          };
          for (const k of keys) row[k as string] = full[k];
          return row as Pick<ModuleFields, K> & {
            id: string;
            position: number;
          };
        });
    },
    move: async (id: string, position: number): Promise<void> => {
      const all = [...(await this.loadAllModulesInternal())];
      const from = all.findIndex((m) => m.id === id);
      if (from < 0) return;
      const [item] = all.splice(from, 1);
      all.splice(Math.max(0, Math.min(position, all.length)), 0, item);
      const commit = createEmptySqlCommit(this.currentRevision, "module:move");
      commit.modules = {
        upserts: [],
        deletes: [],
        order: all.map((m) => m.id),
      };
      await this.commit(commit);
      this.memoryModulesCache = null;
    },
  };

  private loadAllLorebooksInternal = async (): Promise<
    { name: string; data: loreBook[] }[]
  > => {
    if (!(await this.ensureEnabled())) return [];
    let cached = this.memoryLoreBookCache;
    if (!cached) {
      try {
        cached = await this.loreBookCacheForage.getItem("cache");
      } catch {
        cached = null;
      }
    }

    type LorebookRecord = { name: string; data: loreBook[] };
    const result = await this.documentClient.loadLorebooks<LorebookRecord>(
      cached?.hash,
    );
    if (result.status === "not-modified" && cached) {
      return cached.loreBook ?? [];
    }
    if (result.status !== "ok") return [];
    const entry = {
      hash: result.body.hash,
      loreBook: result.body.loreBook ?? [],
    };
    this.memoryLoreBookCache = entry;
    try {
      await this.loreBookCacheForage.setItem("cache", entry);
    } catch {}
    return entry.loreBook;
  };

  lorebook = {
    count: async (): Promise<number> => {
      return (await this.loadAllLorebooksInternal()).length;
    },
    list: async (options: {
      offset: number;
      limit: number;
    }): Promise<Array<Pick<LorebookFields, "position" | "name">>> => {
      const all = await this.loadAllLorebooksInternal();
      return all
        .slice(options.offset, options.offset + options.limit)
        .map((book, idx) => ({
          position: options.offset + idx,
          name: book.name,
        }));
    },
    read: async (position: number): Promise<LorebookFields> => {
      const all = await this.loadAllLorebooksInternal();
      const book = all[position];
      if (!book) throw new Error(`Lorebook not found at position ${position}`);
      return { position, name: book.name, data: book.data };
    },
    update: async (position: number, patch: LorebookUpdate): Promise<void> => {
      const all = [...(await this.loadAllLorebooksInternal())];
      if (!all[position]) {
        throw new Error(`Lorebook not found at position ${position}`);
      }
      all[position] = {
        name: patch.name ?? all[position].name,
        data: patch.data ?? all[position].data,
      };
      await this.setting.set("loreBook", all);
      this.memoryLoreBookCache = null;
    },
    create: async (name: string): Promise<number> => {
      const all = [...(await this.loadAllLorebooksInternal())];
      all.push({ name, data: [] });
      await this.setting.set("loreBook", all);
      this.memoryLoreBookCache = null;
      return all.length - 1;
    },
    delete: async (position: number): Promise<void> => {
      const all = [...(await this.loadAllLorebooksInternal())];
      all.splice(position, 1);
      await this.setting.set("loreBook", all);
      this.memoryLoreBookCache = null;
    },
    move: async (position: number, to: number): Promise<void> => {
      const all = [...(await this.loadAllLorebooksInternal())];
      if (position < 0 || position >= all.length) return;
      const [item] = all.splice(position, 1);
      all.splice(Math.max(0, Math.min(to, all.length)), 0, item);
      await this.setting.set("loreBook", all);
      this.memoryLoreBookCache = null;
    },
  };

  private listAllPresetSummariesInternal = async (): Promise<
    BotPresetSummary[]
  > => {
    if (!(await this.ensureEnabled())) return [];
    let cached = this.memoryBotPresetsCache;
    if (!cached) {
      try {
        cached = await this.botPresetsCacheForage.getItem("cache");
      } catch {
        cached = null;
      }
    }

    const result = await this.documentClient.listBotPresets<BotPresetSummary>(
      cached?.hash,
    );
    if (result.status === "not-modified" && cached) {
      return cached.presets ?? [];
    }
    if (result.status !== "ok") return [];
    const entry = {
      hash: result.body.hash,
      presets: result.body.presets ?? [],
    };
    this.memoryBotPresetsCache = entry;
    try {
      await this.botPresetsCacheForage.setItem("cache", entry);
    } catch {}
    return entry.presets;
  };

  private loadRawPresetInternal = async (
    id: string,
  ): Promise<StoredBotPreset | null> => {
    if (!(await this.ensureEnabled())) return null;
    let cached = this.memoryBotPresetCache.get(id);
    if (!cached) {
      try {
        cached =
          (await this.botPresetsCacheForage.getItem(`preset:${id}`)) ??
          undefined;
      } catch {}
    }

    const result = await this.documentClient.loadBotPreset<StoredBotPreset>(
      id,
      cached?.hash,
    );
    if (result.status === "not-modified" && cached) return cached.preset;
    if (result.status !== "ok") return null;
    const entry = { hash: result.body.hash, preset: result.body.preset };
    this.memoryBotPresetCache.set(id, entry);
    void this.botPresetsCacheForage
      .setItem(`preset:${id}`, entry)
      .catch(() => {});
    return entry.preset;
  };

  preset = {
    ref: (id: string): Preset =>
      new Preset(
        id,
        (...keys) => this.preset.read(id, ...keys),
        (patch) => this.preset.update(id, patch),
      ),
    load: async (id: string): Promise<Preset> => {
      const found = await this.loadRawPresetInternal(id);
      if (!found) throw new Error(`Preset not found: ${id}`);
      return this.preset.ref(id);
    },
    read: async <K extends keyof PresetFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<PresetFields, K>> => {
      const raw = await this.loadRawPresetInternal(id);
      if (!raw) throw new Error(`Preset not found: ${id}`);
      const summaries = await this.listAllPresetSummariesInternal();
      const pos = summaries.findIndex((s) => s.id === id);
      const full = {
        ...(raw as unknown as PresetFields),
        id,
        position: pos >= 0 ? pos : 0,
      };
      const picked: Record<string, unknown> = {};
      for (const k of keys) picked[k as string] = full[k];
      return picked as Pick<PresetFields, K>;
    },
    update: async (id: string, patch: PresetUpdate): Promise<void> => {
      const raw = await this.loadRawPresetInternal(id);
      const summaries = await this.listAllPresetSummariesInternal();
      const pos = summaries.findIndex((s) => s.id === id);
      const next = { ...(raw ?? {}), ...patch, id };
      const commit = createEmptySqlCommit(
        this.currentRevision,
        "preset:update",
      );
      commit.presets = {
        upserts: [
          {
            id,
            position: pos >= 0 ? pos : summaries.length,
            data: next as unknown as StoredBotPreset,
          },
        ],
        deletes: [],
      };
      await this.commit(commit);
      this.memoryBotPresetCache.delete(id);
      this.memoryBotPresetsCache = null;
    },
    create: async (name: string): Promise<Preset> => {
      const summaries = await this.listAllPresetSummariesInternal();
      const id = uuidv4();
      const commit = createEmptySqlCommit(
        this.currentRevision,
        "preset:create",
      );
      commit.presets = {
        upserts: [
          {
            id,
            position: summaries.length,
            data: { name } as unknown as StoredBotPreset,
          },
        ],
        deletes: [],
      };
      await this.commit(commit);
      this.memoryBotPresetsCache = null;
      return this.preset.ref(id);
    },
    delete: async (id: string): Promise<void> => {
      const commit = createEmptySqlCommit(
        this.currentRevision,
        "preset:delete",
      );
      commit.presets = { upserts: [], deletes: [id] };
      await this.commit(commit);
      this.memoryBotPresetCache.delete(id);
      this.memoryBotPresetsCache = null;
    },
    count: async (): Promise<number> => {
      return (await this.listAllPresetSummariesInternal()).length;
    },
    list: async <K extends keyof PresetFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<Array<Pick<PresetFields, K> & { id: string; position: number }>> => {
      const summaries = await this.listAllPresetSummariesInternal();
      const slice = summaries.slice(
        options.offset,
        options.offset + options.limit,
      );
      return Promise.all(
        slice.map(async (summary) => {
          const row: Record<string, unknown> = {
            id: summary.id,
            position: summary.position,
          };
          const summaryRecord = summary as unknown as Record<string, unknown>;
          const missingKeys = keys.filter((k) => !(k in summaryRecord));
          if (missingKeys.length > 0) {
            const loaded = await this.preset.read(
              summary.id,
              ...(missingKeys as [K, ...K[]]),
            );
            Object.assign(row, loaded);
          }
          for (const k of keys) {
            if (k in summaryRecord) row[k as string] = summaryRecord[k as string];
          }
          return row as Pick<PresetFields, K> & {
            id: string;
            position: number;
          };
        }),
      );
    },
    move: async (id: string, position: number): Promise<void> => {
      const summaries = [...(await this.listAllPresetSummariesInternal())];
      const from = summaries.findIndex((s) => s.id === id);
      if (from < 0) return;
      const [item] = summaries.splice(from, 1);
      summaries.splice(Math.max(0, Math.min(position, summaries.length)), 0, item);
      const commit = createEmptySqlCommit(this.currentRevision, "preset:move");
      commit.presets = {
        upserts: [],
        deletes: [],
        order: summaries.map((s) => s.id),
      };
      await this.commit(commit);
      this.memoryBotPresetsCache = null;
    },
    active: {
      get: async (): Promise<Preset | null> => {
        const activeId = await this.setting.get("activeBotPresetId");
        if (typeof activeId === "string" && activeId) {
          return this.preset.ref(activeId);
        }
        const summaries = await this.listAllPresetSummariesInternal();
        return summaries[0] ? this.preset.ref(summaries[0].id) : null;
      },
      set: async (id: string): Promise<void> => {
        const commit = createEmptySqlCommit(
          this.currentRevision,
          "preset:active",
        );
        commit.presets = { upserts: [], deletes: [], activeId: id };
        await this.commit(commit);
      },
    },
  };

  private loadAllPersonasInternal = async (): Promise<RisuPersona[]> => {
    if (!(await this.ensureEnabled())) return [];
    let cached = this.memoryPersonasCache;
    if (!cached) {
      try {
        cached = await this.personasCacheForage.getItem("cache");
      } catch {
        cached = null;
      }
    }

    const result = await this.documentClient.loadPersonas<RisuPersona>(
      cached?.hash,
    );
    if (result.status === "not-modified" && cached) {
      return cached.personas ?? [];
    }
    if (result.status !== "ok") return [];
    const entry = {
      hash: result.body.hash,
      personas: result.body.personas ?? [],
    };
    this.memoryPersonasCache = entry;
    try {
      await this.personasCacheForage.setItem("cache", entry);
    } catch {}
    return entry.personas;
  };

  persona = {
    ref: (id: string): Persona =>
      new Persona(
        id,
        () => this.persona.read(id),
        (patch) => this.persona.update(id, patch),
      ),
    load: async (id: string): Promise<Persona> => {
      await this.persona.read(id);
      return this.persona.ref(id);
    },
    read: async (id: string): Promise<PersonaFields> => {
      const all = await this.loadAllPersonasInternal();
      const idx = all.findIndex((p) => p.id === id);
      if (idx < 0) throw new Error(`Persona not found: ${id}`);
      const p = all[idx];
      return {
        id: p.id ?? id,
        position: idx,
        name: p.name,
        icon: p.icon,
        personaPrompt: p.personaPrompt,
        note: p.note,
        largePortrait: p.largePortrait,
        embeddedModule: p.embeddedModule,
      };
    },
    update: async (id: string, patch: PersonaUpdate): Promise<void> => {
      const all = [...(await this.loadAllPersonasInternal())];
      const idx = all.findIndex((p) => p.id === id);
      if (idx < 0) throw new Error(`Persona not found: ${id}`);
      all[idx] = { ...all[idx], ...patch, id };
      await this.setting.set("personas", all);
      this.memoryPersonasCache = null;
    },
    create: async (name: string): Promise<Persona> => {
      const all = [...(await this.loadAllPersonasInternal())];
      const id = uuidv4();
      all.push({ id, name, icon: "", personaPrompt: "", largePortrait: false });
      await this.setting.set("personas", all);
      this.memoryPersonasCache = null;
      return this.persona.ref(id);
    },
    delete: async (id: string): Promise<void> => {
      const all = (await this.loadAllPersonasInternal()).filter(
        (p) => p.id !== id,
      );
      await this.setting.set("personas", all);
      this.memoryPersonasCache = null;
    },
    count: async (): Promise<number> => {
      return (await this.loadAllPersonasInternal()).length;
    },
    list: async <K extends keyof PersonaFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<Array<Pick<PersonaFields, K> & { id: string; position: number }>> => {
      const all = await this.loadAllPersonasInternal();
      return all
        .slice(options.offset, options.offset + options.limit)
        .map((p, idx) => {
          const id = p.id ?? String(options.offset + idx);
          const full: PersonaFields = {
            id,
            position: options.offset + idx,
            name: p.name,
            icon: p.icon,
            personaPrompt: p.personaPrompt,
            note: p.note,
            largePortrait: p.largePortrait,
            embeddedModule: p.embeddedModule,
          };
          const row: Record<string, unknown> = {
            id,
            position: options.offset + idx,
          };
          for (const k of keys) row[k as string] = full[k];
          return row as Pick<PersonaFields, K> & {
            id: string;
            position: number;
          };
        });
    },
    move: async (id: string, position: number): Promise<void> => {
      const all = [...(await this.loadAllPersonasInternal())];
      const from = all.findIndex((p) => p.id === id);
      if (from < 0) return;
      const [item] = all.splice(from, 1);
      all.splice(Math.max(0, Math.min(position, all.length)), 0, item);
      await this.setting.set("personas", all);
      this.memoryPersonasCache = null;
    },
    active: {
      get: async (): Promise<Persona | null> => {
        const all = await this.loadAllPersonasInternal();
        const selected = await this.setting.get("selectedPersona");
        const idx = typeof selected === "number" ? selected : 0;
        const p = all[idx] ?? all[0];
        return p?.id ? this.persona.ref(p.id) : null;
      },
      set: async (id: string): Promise<void> => {
        const all = await this.loadAllPersonasInternal();
        const idx = all.findIndex((p) => p.id === id);
        if (idx >= 0) await this.setting.set("selectedPersona", idx);
      },
    },
  };

  pluginCustomStorage = {
    count: async (): Promise<number> => {
      if (!(await this.ensureEnabled())) return 0;
      return (await this.documentClient.listPluginStorageKeys()).length;
    },
    keys: async (options: {
      offset: number;
      limit: number;
    }): Promise<string[]> => {
      if (!(await this.ensureEnabled())) return [];
      const keys = await this.documentClient.listPluginStorageKeys();
      return keys.slice(options.offset, options.offset + options.limit);
    },
    get: async (key: string): Promise<PluginStorageValue> => {
      if (!(await this.ensureEnabled())) return undefined;
      let cached = this.memoryPluginKeyCache.get(key);
      if (!cached) {
        try {
          cached = (await this.pluginKeyCacheForage.getItem(key)) ?? undefined;
        } catch {
          cached = undefined;
        }
      }

      const result = await this.documentClient.loadPluginStorageKey(
        key,
        cached?.hash,
      );
      if (result.status === "not-modified" && cached) {
        return cached.value as PluginStorageValue;
      }
      if (result.status !== "ok") return undefined;
      const entry = {
        hash: result.body.hash,
        value: decodePluginStorageValue(result.body.value),
      };
      this.memoryPluginKeyCache.set(key, entry);
      try {
        await this.pluginKeyCacheForage.setItem(key, entry);
      } catch {}
      return entry.value as PluginStorageValue;
    },
    set: async (key: string, value: PluginStorageValue): Promise<void> => {
      const commit = createEmptySqlCommit(
        this.currentRevision,
        "plugin-storage:set",
      );
      commit.pluginStorage = { upserts: [{ key, value }], deletes: [] };
      await this.commit(commit);
      this.memoryPluginKeyCache.delete(key);
    },
    delete: async (key: string): Promise<void> => {
      const commit = createEmptySqlCommit(
        this.currentRevision,
        "plugin-storage:delete",
      );
      commit.pluginStorage = { upserts: [], deletes: [key] };
      await this.commit(commit);
      this.memoryPluginKeyCache.delete(key);
    },
    clear: async (): Promise<void> => {
      const keys = await this.documentClient.listPluginStorageKeys();
      if (keys.length === 0) return;
      const commit = createEmptySqlCommit(
        this.currentRevision,
        "plugin-storage:clear",
      );
      commit.pluginStorage = { upserts: [], deletes: keys };
      await this.commit(commit);
      this.memoryPluginKeyCache.clear();
    },
  };

  private loadCharacterListInternal = async (): Promise<
    SqlCharacterListItem[]
  > => {
    if (!(await this.ensureEnabled())) return [];
    const startup = await this.readClient.loadStartupData<{
      revision: number;
      initialized: boolean;
      characters?: SqlCharacterListItem[];
    }>();
    if (!startup) return [];
    this.currentRevision = startup.revision;
    return startup.characters ?? [];
  };

  character = {
    count: async (): Promise<number> => {
      return (await this.loadCharacterListInternal()).length;
    },
    list: async (options: {
      offset: number;
      limit: number;
    }): Promise<SqlCharacterListItem[]> => {
      const all = await this.loadCharacterListInternal();
      return all.slice(options.offset, options.offset + options.limit);
    },
    searchByTag: async (
      tag: string,
      limit = 100,
    ): Promise<NodePostgresCharacterSearchResult[]> => {
      if (!(await this.ensureEnabled())) return [];
      return await this.databaseAdmin.searchCharacters("tag", tag, limit);
    },
    searchByName: async (
      name: string,
      limit = 100,
    ): Promise<NodePostgresCharacterSearchResult[]> => {
      if (!(await this.ensureEnabled())) return [];
      return await this.databaseAdmin.searchCharacters("name", name, limit);
    },
    ref: (id: string): Character =>
      new Character(
        id,
        (...keys) => this.character.read(id, ...keys),
        (patch) => this.character.update(id, patch),
      ),
    load: async (id: string): Promise<Character> => {
      await this.character.read(id, "chaId");
      return this.character.ref(id);
    },
    create: async (name: string): Promise<Character> => {
      const id = uuidv4();
      const count = await this.character.count();
      const base: CharacterFields = {
        ...characterDefault(id),
        name,
      };
      const { chaId: _chaId, ...data } = base;
      const commit = createEmptySqlCommit(
        this.currentRevision,
        "character:create",
      );
      commit.characters.push({ id, position: count, data });
      await this.commit(commit);
      return this.character.ref(id);
    },
    read: async <K extends keyof CharacterFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<CharacterFields, K>> => {
      if (!(await this.ensureEnabled())) {
        throw new Error("SQL storage is not enabled");
      }
      const raw = await this.readClient.loadCharacter<CharacterFields>(id);
      if (!raw) throw new Error(`Character not found: ${id}`);
      const picked: Record<string, unknown> = {};
      for (const k of keys) picked[k as string] = raw[k];
      return picked as Pick<CharacterFields, K>;
    },
    update: async (id: string, patch: CharacterUpdate): Promise<void> => {
      if (!(await this.ensureEnabled())) {
        throw new Error("SQL storage is not enabled");
      }
      const raw = await this.readClient.loadCharacter<CharacterFields>(id);
      if (!raw) throw new Error(`Character not found: ${id}`);
      const list = await this.loadCharacterListInternal();
      const pos = list.findIndex((item) => item.chaId === id);
      const merged = { ...raw, ...patch };
      const { chaId: _chaId, ...data } = merged;
      const commit = createEmptySqlCommit(
        this.currentRevision,
        "character:update",
      );
      commit.characters.push({
        id,
        position: pos >= 0 ? pos : list.length,
        data,
      });
      await this.commit(commit);
    },
    position: {
      max: async (): Promise<number> => {
        const list = await this.loadCharacterListInternal();
        return list.length > 0 ? list.length - 1 : -1;
      },
    },
  };

  authorNote = {
    ref: (id: string): AuthorNote =>
      new AuthorNote(
        id,
        () => this.authorNote.read(id),
        (patch) => this.authorNote.update(id, patch),
      ),
    load: async (id: string): Promise<AuthorNote> => {
      await this.authorNote.read(id);
      return this.authorNote.ref(id);
    },
    read: async (id: string): Promise<AuthorNoteFields> => {
      const row = await this.requestAuthorNote<AuthorNoteRow | null>(
        `/${encodeURIComponent(id)}/content`,
      );
      if (!row) throw new Error(`Author note not found: ${id}`);
      return {
        id: row.id,
        name: row.name,
        content: row.content,
        updatedAt: row.updatedAt,
      };
    },
    update: async (id: string, patch: AuthorNoteUpdate): Promise<void> => {
      const commit = createEmptySqlCommit(
        this.currentRevision,
        "authorNote:update",
      );
      commit.authorNotes = [];
      if (patch.name !== undefined) {
        commit.authorNotes.push({ type: "rename", id, name: patch.name });
      }
      if (patch.content !== undefined) {
        commit.authorNotes.push({
          type: "content",
          id,
          content: patch.content,
          expectedHash: null,
          force: true,
        });
      }
      if (commit.authorNotes.length > 0) await this.commit(commit);
    },
    create: async (name: string, content = ""): Promise<AuthorNote> => {
      const id = uuidv4();
      const commit = createEmptySqlCommit(
        this.currentRevision,
        "authorNote:create",
      );
      commit.authorNotes = [{ type: "create", id, name, content }];
      await this.commit(commit);
      return this.authorNote.ref(id);
    },
    delete: async (id: string): Promise<void> => {
      const commit = createEmptySqlCommit(
        this.currentRevision,
        "authorNote:delete",
      );
      commit.authorNotes = [{ type: "remove", id }];
      await this.commit(commit);
    },
    count: async (): Promise<number> => {
      return (await this.requestAuthorNote<AuthorNoteMetadata[]>("")).length;
    },
    list: async <K extends "name" | "updatedAt" = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<Array<Pick<AuthorNoteFields, K> & { id: string }>> => {
      const all = await this.requestAuthorNote<AuthorNoteMetadata[]>("");
      return all
        .slice(options.offset, options.offset + options.limit)
        .map((note) => {
          const row: Record<string, unknown> = { id: note.id };
          for (const k of keys) row[k as string] = note[k];
          return row as Pick<AuthorNoteFields, K> & { id: string };
        });
    },
    scriptWrite: {
      get: async (): Promise<boolean> => {
        return this.requestAuthorNote<boolean>("/script-write");
      },
      set: async (enabled: boolean): Promise<void> => {
        const commit = createEmptySqlCommit(
          this.currentRevision,
          "authorNote:scriptWrite",
        );
        commit.authorNotes = [{ type: "settings", allowScriptWrite: enabled }];
        await this.commit(commit);
      },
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
      await this.chat.read(id, "id");
      return this.chat.ref(id);
    },
    read: async <K extends keyof ChatFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<ChatFields, K>> => {
      if (!(await this.ensureEnabled())) {
        throw new Error("SQL storage is not enabled");
      }
      const raw = await this.readClient.loadChat<ChatFields>(id, {
        messageLimit: 1,
      });
      if (!raw) throw new Error(`Chat not found: ${id}`);
      const picked: Record<string, unknown> = {};
      for (const k of keys) picked[k as string] = raw[k];
      return picked as Pick<ChatFields, K>;
    },
    update: async (id: string, patch: ChatUpdate): Promise<void> => {
      if (!(await this.ensureEnabled())) {
        throw new Error("SQL storage is not enabled");
      }
      const raw = await this.readClient.loadChat<ChatFields>(id, {
        messageLimit: 1,
      });
      if (!raw) throw new Error(`Chat not found: ${id}`);
      const merged = { ...raw, ...patch };
      const { id: _id, ...data } = merged;
      const commit = createEmptySqlCommit(this.currentRevision, "chat:update");
      commit.chats.push({
        id,
        characterId: raw.characterId,
        position: raw.position ?? 0,
        data,
      });
      await this.commit(commit);
    },
    count: async (characterId: string): Promise<number> => {
      if (!(await this.ensureEnabled())) return 0;
      const char = await this.readClient.loadCharacter<{
        chats?: Array<{ id: string; position: number }>;
      }>(characterId);
      return char?.chats?.length ?? 0;
    },
    list: async (
      characterId: string,
      options?: { offset?: number; limit?: number },
    ): Promise<SqlChatListItem[]> => {
      if (!(await this.ensureEnabled())) return [];
      const char = await this.readClient.loadCharacter<{
        chats?: Array<{
          id: string;
          position?: number;
          name?: string;
          folderId?: string;
          lastDate?: number;
        }>;
      }>(characterId);
      const rows = (char?.chats ?? []).map((c, idx) => ({
        id: c.id,
        position: c.position ?? idx,
        name: c.name ?? "",
        folderId: c.folderId,
        lastDate: c.lastDate,
      }));
      const offset = options?.offset ?? 0;
      const limit = options?.limit ?? rows.length;
      return rows.slice(offset, offset + limit);
    },
    create: async (
      characterId: string,
      name: string,
      position?: number,
    ): Promise<Chat> => {
      const id = uuidv4();
      const count = await this.chat.count(characterId);
      const pos = position ?? count;
      const commit = createEmptySqlCommit(this.currentRevision, "chat:create");
      commit.chats.push({
        id,
        characterId,
        position: pos,
        data: { name, note: "", localLore: [] },
      });
      await this.commit(commit);
      return this.chat.ref(id);
    },
    delete: async (id: string): Promise<void> => {
      const commit = createEmptySqlCommit(this.currentRevision, "chat:delete");
      commit.chatDeletes = [id];
      await this.commit(commit);
    },
    move: async (id: string, position: number): Promise<void> => {
      const { characterId } = await this.chat.read(id, "characterId");
      const list = [...(await this.chat.list(characterId))];
      const from = list.findIndex((c) => c.id === id);
      if (from < 0) return;
      const [item] = list.splice(from, 1);
      list.splice(Math.max(0, Math.min(position, list.length)), 0, item);
      const commit = createEmptySqlCommit(this.currentRevision, "chat:move");
      commit.chatManifests.push({
        characterId,
        ids: list.map((c) => c.id),
      });
      await this.commit(commit);
    },
    listRecent: async (
      limit?: number,
      activeChatId?: string,
    ): Promise<RecentChat[]> => {
      if (!(await this.ensureEnabled())) return [];
      return await this.readClient.listRecentChats<RecentChat>(
        limit,
        activeChatId,
      );
    },
    position: {
      max: async (characterId: string): Promise<number> => {
        const list = await this.chat.list(characterId);
        return list.length > 0 ? list.length - 1 : -1;
      },
    },
  };

  message = {
    ...createSqlMessageMutations(this),
    list: async (
      chatId: string,
      options: { mode?: "full" | "generation" } = {},
    ): Promise<Message[]> => {
      if (!(await this.ensureEnabled())) return [];
      return await this.readClient.loadChatMessages<Message>(chatId, options);
    },
    page: async (
      chatId: string,
      before: number | undefined,
      limit: number,
    ): Promise<SqlMessagePage> => {
      if (!(await this.ensureEnabled())) {
        return { messages: [], offset: 0, total: 0, hasMore: false };
      }

      return await this.readClient.loadChatMessagePage<{
        messages: Message[];
        offset: number;
        total: number;
        hasMore: boolean;
      }>(chatId, before, limit);
    },
    search: async (
      query: string,
      scope: "all" | "active" | "cold" = "all",
      limit = 50,
    ): Promise<NodePostgresMessageSearchResult[]> => {
      if (!(await this.ensureEnabled())) return [];
      return await this.databaseAdmin.searchMessages(query, scope, limit);
    },
  };

  branch = {
    list: async (chatId: string): Promise<SqlChatBranchSummary[]> => {
      if (!(await this.ensureEnabled())) return [];
      return await this.readClient.listChatBranches<SqlChatBranchSummary>(
        chatId,
      );
    },
    graph: async (chatId: string): Promise<SqlChatBranchGraphData> => {
      if (!(await this.ensureEnabled())) {
        return { branches: [], messages: [], links: [] };
      }

      return (
        (await this.readClient.loadChatBranchGraph<SqlChatBranchGraphData>(
          chatId,
        )) ?? { branches: [], messages: [], links: [] }
      );
    },
    graphPage: async (
      chatId: string,
      offset: number,
      limit: number,
    ): Promise<SqlChatBranchGraphPage> => {
      const empty = {
        branches: [],
        messages: [],
        links: [],
        offset: 0,
        total: 0,
        hasMore: false,
      };
      if (!(await this.ensureEnabled())) return empty;
      return (
        (await this.readClient.loadChatBranchGraphPage<SqlChatBranchGraphPage>(
          chatId,
          offset,
          limit,
        )) ?? empty
      );
    },
    messages: async (
      chatId: string,
      branchId: string,
      options: {
        messageLimit?: number;
        mode?: "full" | "generation" | "graph";
      } = {},
    ): Promise<Message[]> => {
      if (!(await this.ensureEnabled())) return [];
      return await this.readClient.loadBranchMessages<Message>(
        chatId,
        branchId,
        options,
      );
    },
    create: async (
      input: SqlCreateChatBranchInput,
    ): Promise<SqlChatBranchSummary> => {
      if (!(await this.ensureEnabled())) {
        throw new Error("SQL storage is not enabled");
      }

      return await this.readClient.createChatBranch<SqlChatBranchSummary>(
        input,
      );
    },
    activate: async (chatId: string, branchId: string): Promise<void> => {
      if (!(await this.ensureEnabled())) {
        throw new Error("SQL storage is not enabled");
      }

      await this.readClient.activateChatBranch(chatId, branchId);
    },
  };

  readonly backendKind = "node" as const;
  readonly plugin: IPluginStorage;
  private status: "unknown" | "enabled" | "disabled" | "degraded" = "unknown";
  private currentRevision = 0;
  private readonly clientId = getNodeClientSessionId();
  private readonly databaseAdmin: RemoteDatabaseAdminClient;
  private readonly coldStorageClient: RemoteColdStorageClient;
  private readonly backupClient: RemoteDatabaseBackupClient;
  private readonly localBackupClient: RemoteLocalBackupClient;
  private readonly commitClient: RemoteSqlCommitClient;
  private readonly readClient: RemoteSqlReadClient;
  private readonly documentClient: RemoteSqlDocumentClient;
  private pluginStorageCacheForage = localforage.createInstance({
    name: "risuaiPostgresPluginStorage",
  });

  private personasCacheForage = localforage.createInstance({
    name: "risuaiPostgresPersonas",
  });
  private botPresetsCacheForage = localforage.createInstance({
    name: "risuaiPostgresBotPresets",
  });
  private loreBookCacheForage = localforage.createInstance({
    name: "risuaiPostgresLoreBook",
  });
  private modulesCacheForage = localforage.createInstance({
    name: "risuaiPostgresModules",
  });
  private promptsCacheForage = localforage.createInstance({
    name: "risuaiPostgresPrompts",
  });
  private scriptsCacheForage = localforage.createInstance({
    name: "risuaiPostgresScripts",
  });

  private memoryPluginStorageCache: {
    hash: string;
    pluginCustomStorage: Record<string, unknown>;
  } | null = null;
  private memoryPersonasCache: {
    hash: string;
    personas: RisuPersona[];
  } | null = null;
  private memoryBotPresetsCache: {
    hash: string;
    presets: BotPresetSummary[];
  } | null = null;
  private memoryBotPresetCache = new BoundedCache<
    string,
    { hash: string; preset: StoredBotPreset }
  >({ maxEntries: 8 });
  private memoryLoreBookCache: {
    hash: string;
    loreBook: { name: string; data: loreBook[] }[];
  } | null = null;
  private memoryModulesCache: { hash: string; modules: RisuModule[] } | null =
    null;
  private memoryPromptsCache: {
    hash: string;
    prompts: Record<string, unknown>;
  } | null = null;
  private memoryScriptsCache: {
    hash: string;
    globalscript: customscript[];
  } | null = null;

  constructor(
    private readonly getAuth: () => Promise<string>,
    private readonly apiClient: NodeApiClient = createSameOriginNodeApiClient(),
  ) {
    this.databaseAdmin = new RemoteDatabaseAdminClient(
      this.apiClient,
      this.getAuth,
      this.clientId,
    );
    this.coldStorageClient = new RemoteColdStorageClient(
      this.apiClient,
      this.getAuth,
      this.clientId,
    );
    this.backupClient = new RemoteDatabaseBackupClient(
      this.apiClient,
      this.getAuth,
      this.clientId,
    );
    this.localBackupClient = new RemoteLocalBackupClient(
      this.apiClient,
      this.getAuth,
      this.clientId,
    );
    this.commitClient = new RemoteSqlCommitClient(
      this.apiClient,
      this.getAuth,
      this.clientId,
    );
    this.readClient = new RemoteSqlReadClient(
      this.apiClient,
      this.getAuth,
      this.clientId,
    );
    this.documentClient = new RemoteSqlDocumentClient(
      this.apiClient,
      this.getAuth,
      this.clientId,
    );
    this.plugin = new NodePluginStorage(this, this.documentClient);
  }

  isEnabled() {
    return this.status === "enabled";
  }

  async init(): Promise<boolean> {
    if (this.status === "unknown") {
      try {
        const config = await this.getDatabaseConfig();
        this.status =
          config.runtime?.status === "ready"
            ? "enabled"
            : config.runtime?.status === "degraded"
              ? "degraded"
              : "disabled";
      } catch {
        this.status = "disabled";
        return false;
      }
    }

    return this.status === "enabled";
  }

  getClientId(): string {
    return this.clientId;
  }

  applyRemoteRevision(revision: number): void {
    if (Number.isSafeInteger(revision) && revision > this.currentRevision) {
      this.currentRevision = revision;
    }
  }

  private async ensureEnabled() {
    if (this.status === "unknown") await this.init();
    return this.status === "enabled";
  }

  async getServerConfig(): Promise<NodePostgresServerConfig> {
    const config = await this.databaseAdmin.getPostgresConfig();
    this.status = config.enabled ? "enabled" : "disabled";
    this.currentRevision = config.revision ?? 0;
    return config;
  }

  async configureServer(
    update: NodePostgresServerConfigUpdate,
  ): Promise<NodePostgresServerConfig> {
    const config = await this.databaseAdmin.configurePostgres(update);
    this.status = config.enabled ? "enabled" : "disabled";
    this.currentRevision = config.revision ?? 0;
    return config;
  }

  // ── 범용 DB 설정 API (postgres / oracle / azure 공통) ──

  async getDatabaseConfig(): Promise<RemoteDatabaseConfig> {
    const config = await this.databaseAdmin.getDatabaseConfig();
    this.status =
      config.runtime?.status === "ready"
        ? "enabled"
        : config.runtime?.status === "degraded"
          ? "degraded"
          : config.enabled
            ? "enabled"
            : "disabled";
    if (config.revision != null) this.currentRevision = config.revision;
    return config;
  }

  async close(): Promise<void> {
    // HTTP-backed client has no local connection pool to release.
  }

  async getState(): Promise<State> {
    const body = await this.readClient.loadStartupData<{
      revision: number;
      initialized: boolean;
    }>();
    if (!body) {
      this.status = "disabled";
      return { revision: this.currentRevision, initialized: false };
    }
    this.status = "enabled";
    this.currentRevision = body.revision;
    return { revision: body.revision, initialized: body.initialized };
  }

  async applyDatabaseConfig(
    vendor: DbVendor,
    params: Record<string, unknown>,
    migrate = false,
  ): Promise<RemoteDatabaseConfig> {
    const config = await this.databaseAdmin.applyDatabaseConfig(
      vendor,
      params,
      migrate,
    );
    this.status =
      config.runtime?.status === "ready" || config.enabled
        ? "enabled"
        : config.runtime?.status === "degraded"
          ? "degraded"
          : "disabled";
    if (config.revision != null) this.currentRevision = config.revision;
    return config;
  }

  async retryDatabaseConnection(): Promise<RemoteDatabaseConfig> {
    const config = await this.databaseAdmin.retryDatabaseConnection();
    this.status = config.runtime?.status === "ready" ? "enabled" : "degraded";
    if (config.revision != null) this.currentRevision = config.revision;
    return config;
  }

  async testConnection(
    vendor: DbVendor,
    params: Record<string, unknown>,
  ): Promise<{ success: boolean; error?: string }> {
    return await this.databaseAdmin.testConnection(vendor, params);
  }

  async migrateLegacyData(): Promise<{
    success: boolean;
    migrated: number;
    skipped: number;
  }> {
    if (!(await this.ensureEnabled())) {
      throw new Error("SQL storage is not enabled");
    }

    return await this.databaseAdmin.migrateLegacyData();
  }

  getRevision(): number {
    return this.currentRevision;
  }

  async getStorageSyncSummary(): Promise<SqlStorageSyncSummary | null> {
    const summary = await this.apiClient.getStorageSyncSummary(
      await this.getAuth(),
    );
    this.currentRevision = summary.revision;
    return {
      revision: summary.revision,
      initialized: summary.initialized,
      records: summary.records,
    };
  }

  private pluginKeyCacheForage = localforage.createInstance({
    name: "risuaiPostgresPluginKeyStorage",
  });
  private memoryPluginKeyCache = new BoundedCache<
    string,
    { hash: string; value: unknown }
  >({ maxEntries: 64 });

  private async requestAuthorNote<T>(path: string): Promise<T> {
    if (!(await this.ensureEnabled())) {
      throw new Error("SQL storage is not enabled");
    }
    const response = await this.apiClient.request(
      `/api/database-v2/author-notes${path}`,
      { headers: { "risu-auth": await this.getAuth() }, cache: "no-store" },
    );
    if (!response.ok) {
      throw new Error(
        (await response.json().catch(() => null))?.error ||
          "Author note query failed",
      );
    }
    return (await response.json()).value as T;
  }

  async exportSnapshot(): Promise<SqlDatabaseSnapshotResult | null> {
    if (!(await this.ensureEnabled())) return null;
    const body =
      await this.readClient.exportDatabaseSnapshot<SqlDatabaseSnapshotResult>();
    if (body.database?.pluginCustomStorage) {
      body.database.pluginCustomStorage = decodePluginStorageRecord(
        body.database.pluginCustomStorage,
      );
    }

    this.currentRevision = body.revision;
    return body;
  }

  async commit(commit: SqlCommit): Promise<SqlCommitResult> {
    if (!(await this.ensureEnabled())) {
      throw new Error("SQL storage is not enabled");
    }

    const wireCommit = commit.pluginStorage
      ? {
          ...commit,
          pluginStorage: {
            ...commit.pluginStorage,
            upserts: commit.pluginStorage.upserts.map((upsert) => ({
              ...upsert,
              value: encodePluginStorageValue(upsert.value),
            })),
          },
        }
      : commit;
    const result = await this.commitClient.commit(
      wireCommit,
      this.currentRevision,
    );
    this.currentRevision = result.revision;
    return result;
  }

  async replace(
    database: Database,
    onProgress?: (status: string, progress?: number) => void,
  ): Promise<boolean> {
    onProgress?.("Replacing SQL database...");
    await this.commit(buildSqlReplaceCommit(database, this.currentRevision));
    return true;
  }

  async beginPortableDatabaseStreamRestore(
    onProgress?: (progress: PortableDatabaseStreamRestoreProgress) => void,
  ) {
    if (!(await this.ensureEnabled())) {
      throw new Error("SQL storage is not enabled");
    }

    const remoteSession =
      await this.localBackupClient.createDatabaseStreamSession();
    const validator = new PortableDatabaseStreamValidator();
    const maxBatchRecords = 64;
    const maxBatchBytes = 4 * 1024 * 1024;
    const maxRecordBytes = 16 * 1024 * 1024;
    let closed = false;

    const sendRecords = async (
      fragmentIndex: number,
      records: unknown[],
      fragmentComplete: boolean,
    ) => {
      if (closed) {
        throw new Error("Portable database restore session is already closed");
      }

      const state = await this.localBackupClient.appendDatabaseStreamRecords(
        remoteSession.id,
        { fragmentIndex, records, fragmentComplete },
      );
      onProgress?.({ appliedRecords: state.recordCount });
    };

    return {
      writeFragment: async (fragment: PortableDatabaseStreamFragment) => {
        validator.acceptFragment(fragment);

        let batch: unknown[] = [];
        let batchBytes = 0;
        const flush = async (fragmentComplete: boolean) => {
          if (batch.length === 0) return;
          const records = batch;
          batch = [];
          batchBytes = 0;
          await sendRecords(fragment.index, records, fragmentComplete);
        };

        for (let index = 0; index < fragment.records.length; index++) {
          const record = fragment.records[index];
          const encoded = encodeStorageSyncValue(record);
          const serialized = JSON.stringify(encoded);
          const recordBytes =
            typeof Buffer !== "undefined"
              ? Buffer.byteLength(serialized, "utf8")
              : SHARED_TEXT_ENCODER.encode(serialized).byteLength;
          if (recordBytes > maxRecordBytes) {
            throw new Error(
              `Portable database record exceeds ${maxRecordBytes} bytes`,
            );
          }

          if (
            batch.length > 0 &&
            (batch.length >= maxBatchRecords ||
              batchBytes + recordBytes > maxBatchBytes)
          ) {
            await flush(false);
          }

          batch.push(encoded);
          batchBytes += recordBytes;
          if (batch.length >= maxBatchRecords) {
            await flush(index === fragment.records.length - 1);
          }
        }
        if (batch.length > 0) await flush(true);
      },
      finish: async (manifest: PortableDatabaseStreamManifest) => {
        if (closed) {
          throw new Error(
            "Portable database restore session is already closed",
          );
        }

        validator.finish(manifest);
        const result = await this.localBackupClient.finalizeDatabaseStream(
          remoteSession.id,
          manifest,
        );
        closed = true;
        this.currentRevision = result.revision;
      },
      abort: async () => {
        if (closed) return;
        closed = true;
        await this.localBackupClient
          .cancelDatabaseStream(remoteSession.id)
          .catch(() => {});
      },
    };
  }

  // ── 백업 데이터베이스 API ──

  async getBackupStatus(): Promise<NodeBackupConfig> {
    return await this.backupClient.getStatus();
  }

  async testBackupConnection(
    vendor: DbVendor,
    params: Record<string, unknown>,
  ): Promise<{ success: boolean; error?: string }> {
    return await this.backupClient.testConnection(vendor, params);
  }

  async configureBackup(
    update: NodeBackupConfigUpdate,
  ): Promise<NodeBackupConfig> {
    return await this.backupClient.configure(update);
  }

  async resyncBackup(
    onProgress?: (event: NodeBackupProgressEvent) => void,
  ): Promise<NodeBackupFullSyncResult> {
    return await this.backupClient.resync(onProgress);
  }

  async restoreFromBackup(
    onProgress?: (event: NodeBackupProgressEvent) => void,
  ): Promise<NodeBackupFullSyncResult> {
    return await this.backupClient.restore(onProgress);
  }

  async removeBackup(): Promise<NodeBackupConfig> {
    return await this.backupClient.remove();
  }
}
