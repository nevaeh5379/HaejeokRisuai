import { encodeJsonValue } from "./jsonCodec.ts";
import {
  Character,
  validateCharacterKeys,
  validateCharacterUpdate,
  type CharacterFields,
  type CharacterUpdate,
} from "../../shared/protocol/domain/character.ts";
import {
  CHARACTER_FIELD_COLUMNS,
  CHARACTER_RELATIONS,
  CHAT_FIELD_STORAGE,
  containsNul,
  decodeCharacterReadRow,
  isCharacterAttributeKey,
  type CharacterReadRow,
  type ChatRelationKey,
} from "./relationalCodec.ts";
import type {
  ISqlStorage,
  SqlBackendKind,
  State,
  SqlDatabaseSnapshotResult,
  SqlStorageSyncSummary,
  SqlMessagePage,
  SqlChatBranchSummary,
  SqlChatBranchGraphData,
  SqlChatBranchGraphPage,
  SqlCreateChatBranchInput,
  SqlCharacterListItem,
  SqlChatListItem,
  RecentChat,
  IPluginStorage,
  PluginLoadOptions,
  AssetCatalogInput,
  AssetCatalogPage,
  AssetCatalogState,
  AssetCatalogStats,
  RestoreApplyProgress,
  RestoreApplyResult,
  RestoreRecord,
  RestoreStagingStatus,
} from "../../shared/storage/src/sqlStorage.ts";
import type { Database } from "../../shared/protocol/domain/legacy/database.ts";
import type {
  Message,
  customscript,
} from "../../shared/protocol/domain/database.ts";
import {
  Chat,
  type ChatFields,
  type ChatFolder,
  type ChatFolderUpdate,
  type ChatUpdate,
} from "../../shared/protocol/domain/chat.ts";
import {
  AuthorNote,
  type AuthorNoteFields,
  type AuthorNoteUpdate,
} from "../../shared/protocol/domain/authorNote.ts";
import { AuthorNoteError } from "../../shared/protocol/src/authorNotes.ts";
import {
  Persona,
  type PersonaFields,
  type PersonaUpdate,
} from "../../shared/protocol/domain/persona.ts";
import {
  Preset,
  type PresetFields,
  type PresetUpdate,
} from "../../shared/protocol/domain/preset.ts";
import type {
  LorebookFields,
  LorebookUpdate,
} from "../../shared/protocol/domain/lorebook.ts";
import {
  Module,
  type ModuleFields,
  type ModuleUpdate,
} from "../../shared/protocol/domain/module.ts";
import type {
  PromptFields,
  PromptUpdate,
} from "../../shared/protocol/domain/prompt.ts";
import type { SettingFields } from "../../shared/protocol/domain/setting.ts";
import type {
  PluginMetadata,
  PluginScript,
  PluginStorageValue,
} from "../../shared/protocol/domain/pluginTypes.ts";
import type {
  SqlCommit,
  SqlCommitResult,
} from "../../shared/protocol/src/sqlCommit.ts";
import type {
  NodePostgresTableInfo,
  NodePostgresTableData,
  NodePostgresTokenUsage,
  NodePostgresBotChatStats,
  NodePostgresRevision,
  NodePostgresRevisionDetails,
  NodePostgresRevisionDiff,
  NodePostgresRestorePreview,
  NodePostgresMessageSearchResult,
  NodePostgresCharacterSearchResult,
} from "../../shared/protocol/databaseApi.ts";
import {
  Kysely,
  PostgresDialect as KyselyPostgresDialect,
  sql,
  Transaction,
  type ExpressionBuilder,
  type Insertable,
  type PostgresPool,
  type Selectable,
} from "kysely";
import { Pool } from "pg";
import { getLogger } from "@logtape/logtape";
import { characterPatch } from "./patch/character/index.ts";
import { chatPatch } from "./patch/chat/index.ts";
import { CHAT_RELATIONS } from "./patch/chat/relation.ts";

/**
 * Module object passed to `saveModule`. The module body is app-defined JSON, so
 * the record stays open beyond the two columns the writer reads.
 */

const BULK_INSERT_BATCH_ROWS = Math.max(
  1,
  Number.parseInt(process.env.RISUAI_SQL_BATCH_ROWS || "1000", 10) || 1000,
);

// PostgreSQL limits one query to 65,535 bind parameters.
const MAX_SQL_QUERY_PARAMS = 60_000;

/**
 * Inserts rows in bounded batches; wide rows shrink the batch to stay within
 * the query parameter limit.
 */
async function insertBatched<TB extends keyof PostgresDatabase & string>(
  trx: Transaction<PostgresDatabase>,
  table: TB,
  rows: readonly Insertable<PostgresDatabase[TB]>[],
): Promise<void> {
  const columns = Math.max(1, Object.keys(rows[0] ?? {}).length);
  const batchRows = Math.max(
    1,
    Math.min(
      BULK_INSERT_BATCH_ROWS,
      Math.floor(MAX_SQL_QUERY_PARAMS / columns),
    ),
  );

  for (let start = 0; start < rows.length; start += batchRows) {
    await trx
      .insertInto(table)
      .values(rows.slice(start, start + batchRows))
      .execute();
  }
}

import type { CharacterTables } from "../../shared/protocol/tables/character.ts";
import type { SystemTables } from "../../shared/protocol/tables/system.ts";
import type {
  AttributesTable,
  ChatTables,
  LoreEntriesTable,
} from "../../shared/protocol/tables/chat.ts";
import type { ColdTables } from "../../shared/protocol/tables/cold.ts";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PostgresDatabase } from "./type.ts";
import { PostgresPayloadError } from "../common/storageErrors.ts";
import * as authorNoteUtils from "./utils/authorNote.ts";
import * as assetCatalogUtils from "./utils/assetCatalog.ts";
import * as branchUtils from "./utils/branch.ts";
import * as characterUtils from "./utils/character.ts";
import * as chat from "./utils/chat.ts";
import * as coldStorageUtils from "./utils/coldStorage.ts";
import * as commitUtils from "./utils/commit.ts";
import * as explorerUtils from "./utils/explorer.ts";
import { typedKeys } from "./utils/keys.ts";
import * as messageUtils from "./utils/message.ts";
import * as moduleUtils from "./utils/module.ts";
import * as pluginUtils from "./utils/plugin.ts";
import * as presetUtils from "./utils/preset.ts";
import * as restoreUtils from "./utils/restore.ts";
import * as revisionUtils from "./utils/revision.ts";
import { beginRevision, lockStorageRevision } from "./utils/revision.ts";
import * as settingUtils from "./utils/setting.ts";

const POSTGRES_DIR = path.dirname(fileURLToPath(import.meta.url));
const POSTGRES_SCHEMA_VERSION = 4;
const RELATIONAL_SCHEMA_LAYOUT = "relational-schema-v3";

/**
 * Root logger of the PostgreSQL driver; namespace loggers hang under it.
 * PostgreSQL 드라이버의 루트 로거이며 네임스페이스 로거가 그 아래 붙습니다.
 */
const driverLog = getLogger(["haejeok", "storage", "postgres"]);

/**
 * Creates the logger of one storage namespace under the driver category.
 * 드라이버 카테고리 아래 저장소 네임스페이스 하나의 로거를 만듭니다.
 *
 * @param namespace - Namespace name appended to the driver category.
 *   드라이버 카테고리에 덧붙일 네임스페이스 이름입니다.
 * @returns The namespace logger. 네임스페이스 로거입니다.
 */
function namespaceLogger(namespace: string) {
  return getLogger(["haejeok", "storage", "postgres", namespace]);
}

const tableLog = namespaceLogger("table");
const statsLog = namespaceLogger("stats");
const revisionLog = namespaceLogger("revision");
const chatLog = namespaceLogger("chat");
const messageLog = namespaceLogger("message");
const branchLog = namespaceLogger("branch");
const pluginLog = namespaceLogger("plugin");
const characterLog = namespaceLogger("character");
const authorNoteLog = namespaceLogger("authorNote");
const personaLog = namespaceLogger("persona");
const presetLog = namespaceLogger("preset");
const lorebookLog = namespaceLogger("lorebook");
const moduleLog = namespaceLogger("module");
const promptLog = namespaceLogger("prompt");
const scriptLog = namespaceLogger("script");
const pluginStorageLog = namespaceLogger("pluginCustomStorage");

function canonicalizeRelationValue(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
      try {
        return canonicalizeRelationValue(JSON.parse(trimmed));
      } catch {
        return value;
      }
    }
    return value;
  }
  if (Array.isArray(value)) return value.map(canonicalizeRelationValue);
  if (typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonicalizeRelationValue(
        (value as Record<string, unknown>)[key],
      );
    }
    return sorted;
  }
  return value;
}

/**
 * Compares existing relation table rows with incoming insertable rows to skip
 * no-op delete+insert cycles that would otherwise pollute `system.audit_log`.
 * 기존 관계 테이블 행과 새로 들어온 삽입 대상 행을 비교하여, `system.audit_log`를
 * 오염시키는 무변경 삭제+삽입 사이클을 건너뜁니다.
 *
 * @param existingRows - Rows currently stored in PostgreSQL. 현재 PostgreSQL에 저장된 행들입니다.
 * @param nextRows - Candidate replacement rows. 교체 후보 행들입니다.
 * @returns `true` when both row sets are equivalent. 두 행 집합이 동등하면 `true`입니다.
 */
function sameRelationRows(
  existingRows: readonly Record<string, unknown>[],
  nextRows: readonly Record<string, unknown>[],
): boolean {
  if (existingRows.length !== nextRows.length) return false;
  if (existingRows.length === 0) return true;
  const existingKeys = existingRows
    .map((row) => JSON.stringify(canonicalizeRelationValue(row)))
    .sort();
  const nextKeys = nextRows
    .map((row) => JSON.stringify(canonicalizeRelationValue(row)))
    .sort();
  for (let i = 0; i < existingKeys.length; i++) {
    if (existingKeys[i] !== nextKeys[i]) return false;
  }
  return true;
}
const settingLog = namespaceLogger("setting");
const coldStorageLog = namespaceLogger("coldStorage");
const restoreLog = namespaceLogger("restore");
const assetCatalogLog = namespaceLogger("assetCatalog");

/** Cold-storage value shape produced by the shared splitter. */

export type PostgresStorageContract = PostgresStorage;

/** Minimal injectable pool for character statement execution. */
type PoolLike = {
  connect(): Promise<{
    query(
      text: string,
      parameters: readonly unknown[],
    ): Promise<{
      rows: Record<string, unknown>[];
      rowCount?: number | null;
      command?: string;
    }>;
    release(): void;
  }>;
  end(): Promise<void>;
  options?: object;
};
export class PostgresStorage implements ISqlStorage {
  db: Kysely<PostgresDatabase>;

  readonly backendKind: SqlBackendKind = "node";

  private enabled = false;
  private currentRevision = 0;
  private initPromise: Promise<boolean> | null = null;
  private readonly hasConnection: boolean;

  constructor(
    connectionString: string,
    poolMax = 10,
    options?: {
      pool?: PoolLike;
    },
  ) {
    this.hasConnection =
      Boolean(options?.pool) ||
      (typeof connectionString === "string" &&
        connectionString.trim().length > 0);
    this.db = this.createDatabase(connectionString, poolMax, options?.pool);
  }

  private restoreNamespace: ReturnType<
    typeof restoreUtils.createPostgresRestore
  > | null = null;

  /**
   * Restore queue operations of this instance, created on first use because the
   * namespace needs the Kysely handle the constructor assigns.
   * 이 인스턴스의 복원 큐 작업입니다. 네임스페이스가 생성자가 할당하는 Kysely
   * 핸들을 필요로 하므로 처음 사용할 때 만듭니다.
   */
  private restoreOps() {
    this.restoreNamespace ??= restoreUtils.createPostgresRestore(
      this.db,
      () => this,
    );
    return this.restoreNamespace;
  }

  private setCurrentRevision = (revision: number): void => {
    if (Number.isFinite(revision) && revision >= 0) {
      this.currentRevision = revision;
    }
  };

  private createDatabase(
    connectionString: string,
    poolMax: number,
    injected?: PoolLike,
  ) {
    const pool = injected ?? new Pool({ max: poolMax, connectionString });
    return new Kysely<PostgresDatabase>({
      dialect: new KyselyPostgresDialect({
        pool: {
          connect: () => pool.connect(),
          end: () => pool.end(),
          options: pool.options ?? {},
        } as PostgresPool,
      }),
    });
  }

  /**
   * Release backend resources before a page reload or application shutdown
   */
  async close(): Promise<void> {
    const startedAt = Date.now();
    driverLog.debug("close start");
    this.enabled = false;
    this.initPromise = null;
    await this.db.destroy();
    driverLog.debug("close done", { ms: Date.now() - startedAt });
  }

  /**
   * Check if storage backend is enabled
   */
  isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * Get current storage revision
   */
  getRevision(): number {
    return this.currentRevision;
  }

  /**
   * Reads authoritative metadata for initial loading and cross-query consistency checks
   */
  async getState(): Promise<State> {
    const startedAt = Date.now();
    driverLog.debug("getState start");
    const row = await this.db
      .selectFrom("system.storage_meta")
      .select(["revision", "initialized"])
      .where("singleton", "=", true)
      .executeTakeFirstOrThrow();

    const revision = Number(row.revision ?? 0);
    this.setCurrentRevision(revision);
    driverLog.debug("getState done", {
      revision,
      initialized: Boolean(row.initialized),
      ms: Date.now() - startedAt,
    });
    return {
      revision,
      initialized: Boolean(row.initialized),
    };
  }

  /**
   * Initialise the backend (open DB, apply schema, connect to remote)
   */
  async init(): Promise<boolean> {
    if (this.enabled) return true;
    if (!this.hasConnection) return false;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      const startedAt = Date.now();
      driverLog.debug("init start");
      const schemaSql = await fs.readFile(
        path.join(POSTGRES_DIR, "schema.sql"),
        "utf8",
      );
      await sql.raw(schemaSql).execute(this.db);

      const meta = await this.db
        .selectFrom("system.storage_meta")
        .select(["schema_version", "schema_layout", "revision"])
        .where("singleton", "=", true)
        .executeTakeFirstOrThrow();

      if (
        Number(meta.schema_version) !== POSTGRES_SCHEMA_VERSION ||
        meta.schema_layout !== RELATIONAL_SCHEMA_LAYOUT
      ) {
        throw new Error(
          `Unsupported PostgreSQL schema ${meta.schema_version}/${meta.schema_layout}; ` +
            `expected ${POSTGRES_SCHEMA_VERSION}/${RELATIONAL_SCHEMA_LAYOUT}.`,
        );
      }
      driverLog.debug("init schema checked", {
        schemaVersion: Number(meta.schema_version),
        schemaLayout: meta.schema_layout,
      });

      const existingTrigger = await sql`
        SELECT 1 FROM pg_trigger
        WHERE tgrelid = 'chat.messages'::regclass
          AND tgname = 'messages_last_message_time_after_insert'
          AND NOT tgisinternal
      `.execute(this.db);

      if (existingTrigger.rows.length === 0) {
        await sql`
          UPDATE chat.chats AS ch
          SET last_message_time = (
            SELECT m.sent_time
            FROM chat.messages AS m
            WHERE m.chat_id = ch.id
            ORDER BY m.position DESC, m.sent_time DESC NULLS LAST, m.id DESC
            LIMIT 1
          ),
          updated_at = NOW()
        `.execute(this.db);
        driverLog.debug("init messages trigger created");
      }

      const lastMessageTimeSql = await fs.readFile(
        path.join(POSTGRES_DIR, "last-message-time.sql"),
        "utf8",
      );
      await sql.raw(lastMessageTimeSql).execute(this.db);

      this.setCurrentRevision(Number(meta.revision ?? 0));
      this.enabled = true;
      driverLog.debug("init done", {
        revision: this.currentRevision,
        ms: Date.now() - startedAt,
      });
      return true;
    })().finally(() => {
      this.initPromise = null;
    });

    return this.initPromise;
  }

  /**
   * Get summary of synchronized storage records and revision
   */
  async getStorageSyncSummary(): Promise<SqlStorageSyncSummary | null> {
    const startedAt = Date.now();
    driverLog.debug("getStorageSyncSummary start");
    const result = await sql<{
      revision: string;
      initialized: boolean;
      settings_count: string;
      characters_count: string;
      chats_count: string;
      messages_count: string;
    }>`
      SELECT meta.revision,
             meta.initialized,
             (SELECT COUNT(*)::bigint FROM system.settings) AS settings_count,
             (SELECT COUNT(*)::bigint FROM character.characters) AS characters_count,
             (SELECT COUNT(*)::bigint FROM chat.chats) AS chats_count,
             (SELECT COUNT(*)::bigint FROM chat.messages) AS messages_count
      FROM system.storage_meta meta
      WHERE meta.singleton = TRUE
    `.execute(this.db);

    const row = result.rows[0];
    if (!row) {
      driverLog.debug("getStorageSyncSummary done", {
        found: false,
        ms: Date.now() - startedAt,
      });
      return null;
    }

    const revision = Number(row.revision ?? 0);
    this.setCurrentRevision(revision);
    const settings = Number(row.settings_count ?? 0);
    const characters = Number(row.characters_count ?? 0);
    const chats = Number(row.chats_count ?? 0);
    const messages = Number(row.messages_count ?? 0);

    const summary: SqlStorageSyncSummary = {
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
    driverLog.debug("getStorageSyncSummary done", {
      ...summary,
      ms: Date.now() - startedAt,
    });
    return summary;
  }

  /**
   * Export aggregate database snapshot
   */
  async exportSnapshot(): Promise<SqlDatabaseSnapshotResult | null> {
    const startedAt = Date.now();
    driverLog.debug("exportSnapshot start");
    const snapshot = await commitUtils.exportDatabaseSnapshot(this.db);
    if (snapshot) {
      this.setCurrentRevision(snapshot.revision);
    }
    driverLog.debug("exportSnapshot done", {
      found: Boolean(snapshot),
      revision: snapshot?.revision ?? null,
      ms: Date.now() - startedAt,
    });
    return snapshot;
  }

  /**
   * Commit atomic storage mutations
   */
  async commit(commit: SqlCommit): Promise<SqlCommitResult> {
    const startedAt = Date.now();
    driverLog.debug("commit start", {
      baseRevision: commit.baseRevision,
      action: commit.action ?? null,
      replaceAll: commit.replaceAll ?? false,
      characters: commit.characters.length,
      chats: commit.chats.length,
      messages: commit.messages.length,
    });
    const result = await commitUtils.commitChanges(
      this.db,
      commit,
      this.setCurrentRevision,
    );
    driverLog.debug("commit done", {
      revision: result.revision,
      ms: Date.now() - startedAt,
    });
    return result;
  }

  /**
   * Replace database contents entirely from a snapshot
   */
  async replace(
    database: Database,
    onProgress?: (status: string, progress?: number) => void,
  ): Promise<boolean> {
    const startedAt = Date.now();
    driverLog.debug("replace start");
    const replaced = await commitUtils.replaceDatabase(
      this.db,
      database,
      onProgress,
      this.setCurrentRevision,
    );
    driverLog.debug("replace done", {
      replaced,
      ms: Date.now() - startedAt,
    });
    return replaced;
  }

  /** Database explorer table metadata and rows */
  table = {
    /**
     * List all database tables and column schemas
     */
    list: async (): Promise<NodePostgresTableInfo[]> => {
      const startedAt = Date.now();
      tableLog.debug("table.list start");
      const tables = await explorerUtils.listExplorerTables(this.db);
      tableLog.debug("table.list done", {
        count: tables.length,
        ms: Date.now() - startedAt,
      });
      return tables;
    },

    /**
     * Fetch paged table data with sorting and filtering
     */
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
    ): Promise<NodePostgresTableData> => {
      const startedAt = Date.now();
      tableLog.debug("table.data start", {
        table,
        offset: options?.offset ?? null,
        limit: options?.limit ?? null,
        sortColumn: options?.sortColumn ?? null,
        sortOrder: options?.sortOrder ?? null,
        hasSearch: options?.search !== undefined,
        columns: options?.columns ?? null,
      });
      const data = await explorerUtils.getExplorerTableData(
        this.db,
        table,
        options,
      );
      tableLog.debug("table.data done", {
        table,
        rows: data.rows.length,
        total: data.total,
        ms: Date.now() - startedAt,
      });
      return data;
    },
  };

  /** Usage statistics and metrics */
  stats = {
    /**
     * Aggregated token usage by model
     */
    tokenUsage: async (): Promise<NodePostgresTokenUsage[]> => {
      const startedAt = Date.now();
      statsLog.debug("stats.tokenUsage start");
      const usage = await explorerUtils.getTokenUsageStats(this.db);
      statsLog.debug("stats.tokenUsage done", {
        count: usage.length,
        ms: Date.now() - startedAt,
      });
      return usage;
    },

    /**
     * Chat statistics per bot
     */
    botChats: async (): Promise<NodePostgresBotChatStats[]> => {
      const startedAt = Date.now();
      statsLog.debug("stats.botChats start");
      const bots = await explorerUtils.getBotChatStats(this.db);
      statsLog.debug("stats.botChats done", {
        count: bots.length,
        ms: Date.now() - startedAt,
      });
      return bots;
    },
  };

  /** Revision history and point-in-time restore */
  revision = {
    /**
     * List recent storage revisions
     */
    list: async (limit?: number): Promise<NodePostgresRevision[]> => {
      const startedAt = Date.now();
      revisionLog.debug("revision.list start", { limit: limit ?? null });
      const revisions = await revisionUtils.listRevisions(this.db, limit);
      revisionLog.debug("revision.list done", {
        count: revisions.length,
        ms: Date.now() - startedAt,
      });
      return revisions;
    },

    /**
     * Get revision details and changed entities
     */
    details: async (
      revisionId: number,
    ): Promise<NodePostgresRevisionDetails | null> => {
      const startedAt = Date.now();
      revisionLog.debug("revision.details start", { revisionId });
      const details = await revisionUtils.getRevisionDetails(
        this.db,
        revisionId,
      );
      revisionLog.debug("revision.details done", {
        revisionId,
        found: details !== null,
        ms: Date.now() - startedAt,
      });
      return details;
    },

    /**
     * Compute diff between two revisions
     */
    diff: async (
      baseId: number,
      targetId: number,
    ): Promise<NodePostgresRevisionDiff | null> => {
      const startedAt = Date.now();
      revisionLog.debug("revision.diff start", { baseId, targetId });
      const diff = await revisionUtils.getRevisionDiff(
        this.db,
        baseId,
        targetId,
      );
      revisionLog.debug("revision.diff done", {
        baseId,
        targetId,
        found: diff !== null,
        totalChanges: diff?.totalChanges ?? null,
        ms: Date.now() - startedAt,
      });
      return diff;
    },

    /**
     * Preview changes before restoring revision
     */
    previewRestore: async (
      revisionId: number,
    ): Promise<NodePostgresRestorePreview | null> => {
      const startedAt = Date.now();
      revisionLog.debug("revision.previewRestore start", { revisionId });
      const preview = await revisionUtils.previewRestoreRevision(
        this.db,
        revisionId,
      );
      revisionLog.debug("revision.previewRestore done", {
        revisionId,
        found: preview !== null,
        ms: Date.now() - startedAt,
      });
      return preview;
    },

    /**
     * Restore storage state to a specific revision
     */
    restore: async (
      revisionId: number,
    ): Promise<{ revision: number; revisionId: number }> => {
      const startedAt = Date.now();
      revisionLog.debug("revision.restore start", { revisionId });
      const result = await revisionUtils.restoreRevision(this.db, revisionId);
      this.setCurrentRevision(result.revision);
      revisionLog.debug("revision.restore done", {
        revisionId,
        revision: result.revision,
        ms: Date.now() - startedAt,
      });
      return result;
    },
  };

  /** Chat sessions and metadata */
  chat = {
    /**
     * Creates a handle without querying or checking existence
     */
    ref: (id: string): Chat => {
      return new Chat(
        id,
        (...keys) => this.chat.read(id, ...keys),
        (patch) => this.chat.update(id, patch),
      );
    },

    /**
     * Checks existence and returns a handle; rejects for a missing chat
     */
    load: async (id: string): Promise<Chat> => {
      const startedAt = Date.now();
      chatLog.debug("chat.load start", { id });
      const row = await this.db
        .selectFrom("chat.chats")
        .select("id")
        .where("id", "=", id)
        .executeTakeFirst();
      if (!row) {
        throw new Error(`Chat not found: ${id}`);
      }
      chatLog.debug("chat.load done", { id, ms: Date.now() - startedAt });
      return this.chat.ref(id);
    },

    /**
     * Reads only requested fields; does not hydrate messages or unrelated large fields
     * TODO: Implement projection query for chat columns
     */
    read: async <K extends keyof ChatFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<ChatFields, K>> => {
      const startedAt = Date.now();
      chatLog.debug("chat.read start", { id, keys });
      const plan = chat.planChatRead(keys);

      const row = await this.db
        .selectFrom("chat.chats")
        .select(plan.columns)
        .where("chat.chats.id", "=", id)
        .executeTakeFirst();

      if (row === undefined) {
        throw new Error(`Chat not found: ${id}`);
      }

      const attributes = await this.readChatAttributes(id, keys);
      const related = await this.readChatRelations(id, plan.relationKeys);
      const activeBranch = plan.needsActiveBranch
        ? await this.readChatActiveBranch(id)
        : undefined;

      const rebuilt = chat.rebuild(row, {
        ...related,
        attributes,
      });
      if (activeBranch !== undefined) {
        rebuilt.activeBranchId = activeBranch.branch_id;
      }

      const result: Record<string, unknown> = {};
      for (const key of keys) {
        const value = rebuilt[key];
        if (value !== undefined && value !== null) {
          result[key] = structuredClone(value);
          continue;
        }
        const storage = CHAT_FIELD_STORAGE[key];
        result[key] =
          "fallback" in storage && storage.fallback
            ? storage.fallback()
            : undefined;
      }
      chatLog.debug("chat.read done", {
        id,
        keys,
        ms: Date.now() - startedAt,
      });
      return result as Pick<ChatFields, K>;
    },

    /**
     * Reads requested fields for multiple chats in batched queries; missing IDs are omitted.
     * 여러 채팅의 요청 필드를 배치 쿼리로 조회하며, 존재하지 않는 ID는 생략합니다.
     *
     * @param ids - Chat IDs to read. 조회할 채팅 ID 목록입니다.
     * @param keys - Chat fields to project. 조회할 채팅 필드 키 목록입니다.
     * @returns Projected chat records ordered by requested IDs. 요청 ID 순서의 채팅 필드 목록입니다.
     */
    readMany: async <K extends keyof ChatFields>(
      ids: readonly string[],
      keys: readonly [K, ...K[]],
    ): Promise<Array<Pick<ChatFields, K> & { id: string }>> => {
      const startedAt = Date.now();
      const uniqueIds = [
        ...new Set(ids.filter((id) => typeof id === "string" && id.length > 0)),
      ];
      chatLog.debug("chat.readMany start", {
        count: uniqueIds.length,
        keys,
      });
      if (uniqueIds.length === 0) {
        chatLog.debug("chat.readMany done", { count: 0, ms: 0 });
        return [];
      }

      const plan = chat.planChatRead(keys);
      const rows = await this.db
        .selectFrom("chat.chats")
        .select(plan.columns)
        .where("chat.chats.id", "in", uniqueIds)
        .execute();

      if (rows.length === 0) {
        chatLog.debug("chat.readMany done", {
          count: 0,
          ms: Date.now() - startedAt,
        });
        return [];
      }

      const foundIds = rows.map((row) => String(row.id));
      const [attributesByChat, relationsByChat, activeBranchByChat] =
        await Promise.all([
          this.readChatAttributesMany(foundIds, plan.attributeKeys),
          this.readChatRelationsMany(foundIds, plan.relationKeys),
          plan.needsActiveBranch
            ? this.readChatActiveBranchesMany(foundIds)
            : Promise.resolve(new Map<string, string>()),
        ]);

      const byId = new Map<string, Pick<ChatFields, K> & { id: string }>();
      for (const row of rows) {
        const chatId = String(row.id);
        const rebuilt = chat.rebuild(row, {
          ...relationsByChat.get(chatId),
          attributes: attributesByChat.get(chatId) ?? [],
        });
        const activeBranchId = activeBranchByChat.get(chatId);
        if (activeBranchId !== undefined) {
          rebuilt.activeBranchId = activeBranchId;
        }

        const projected: Record<string, unknown> = { id: chatId };
        for (const key of keys) {
          const value = rebuilt[key];
          if (value !== undefined && value !== null) {
            projected[key] = structuredClone(value);
            continue;
          }
          const fieldStorage = CHAT_FIELD_STORAGE[key];
          projected[key] =
            "fallback" in fieldStorage && fieldStorage.fallback
              ? fieldStorage.fallback()
              : undefined;
        }
        byId.set(chatId, projected as Pick<ChatFields, K> & { id: string });
      }

      const ordered: Array<Pick<ChatFields, K> & { id: string }> = [];
      for (const id of uniqueIds) {
        const item = byId.get(id);
        if (item) ordered.push(item);
      }

      chatLog.debug("chat.readMany done", {
        count: ordered.length,
        ms: Date.now() - startedAt,
      });
      return ordered;
    },

    /**
     * Atomic patch: omitted fields survive; supplied collections replace only that field
     */
    update: async (id: string, patch: ChatUpdate): Promise<void> => {
      const startedAt = Date.now();
      chatLog.debug("chat.update start", {
        id,
        patchKeys: Object.keys(patch),
      });
      // undefined는 생략된 필드로 취급합니다. 모든 필드가 undefined인 경우 건너 뜁니다.
      if (Object.values(patch).every((value) => value === undefined)) {
        chatLog.debug("chat.update skipped: empty patch", { id });
        return;
      }

      if (containsNul(patch)) {
        throw new Error("includes \\0.");
      }
      await this.db.transaction().execute(async (trx) => {
        await lockStorageRevision(trx);
        if (!(await chat.exists(id, trx))) {
          throw new Error(`Chat not found: ${id}`);
        }

        const encoded = chatPatch(id, patch);
        await beginRevision(trx, "chat:update");
        if (Object.keys(encoded.columns).length > 0) {
          await chat.updateColumns(id, encoded.columns, trx);
        }
        const relationsKeys = typedKeys(encoded.relations);

        for (const key of relationsKeys) {
          if (key === "hypaV2Data" || key === "hypaV3Data") {
            const memoryRows = encoded.relations[key];
            if (!memoryRows) continue;
            await trx
              .insertInto("chat.memory")
              .values(memoryRows)
              .onConflict((oc) =>
                oc
                  .columns(["chat_id", "memory_type"])
                  .doUpdateSet((eb) => ({
                    payload: eb.ref("excluded.payload"),
                  }))
                  .where((eb) =>
                    eb(
                      eb.ref("chat.memory.payload"),
                      "is distinct from",
                      eb.ref("excluded.payload"),
                    ),
                  ),
              )
              .execute();
            continue;
          }

          const rows = encoded.relations[key];
          if (!rows) continue;

          const { table } = CHAT_RELATIONS[key];
          const existingRows = await trx
            .selectFrom(table)
            .selectAll()
            .where("chat_id", "=", id)
            .execute();
          if (sameRelationRows(existingRows, rows)) {
            continue;
          }
          if (existingRows.length > 0) {
            await trx.deleteFrom(table).where("chat_id", "=", id).execute();
          }
          if (rows.length > 0) {
            await insertBatched(trx, table, rows);
          }
        }

        if (encoded.attributes.length) {
          await trx
            .insertInto("chat.attributes")
            .values(encoded.attributes)
            .onConflict((oc) =>
              oc
                .columns(["chat_id", "key"])
                .doUpdateSet((eb) => ({ value: eb.ref("excluded.value") }))
                .where((eb) =>
                  eb(
                    eb.ref("chat.attributes.value"),
                    "is distinct from",
                    eb.ref("excluded.value"),
                  ),
                ),
            )
            .execute();
        }
      });
      chatLog.debug("chat.update done", {
        id,
        ms: Date.now() - startedAt,
      });
    },

    /**
     * Count chats for a character
     */
    count: async (characterId: string): Promise<number> => {
      const startedAt = Date.now();
      chatLog.debug("chat.count start", { characterId });
      const result = await this.db
        .selectFrom("chat.chats")
        .select((eb) => eb.fn.countAll<string>().as("count"))
        .where("character_id", "=", characterId)
        .executeTakeFirstOrThrow();
      const count = Number(result.count);
      chatLog.debug("chat.count done", {
        characterId,
        count,
        ms: Date.now() - startedAt,
      });
      return count;
    },

    /**
     * Bounded range ordered by position then ID
     * TODO: Implement paged chat list query
     */
    list: async (
      characterId: string,
      options?: { offset?: number; limit?: number },
    ): Promise<SqlChatListItem[]> => {
      const startedAt = Date.now();
      chatLog.debug("chat.list start", {
        characterId,
        offset: options?.offset ?? null,
        limit: options?.limit ?? null,
      });
      let sql = this.db
        .selectFrom("chat.chats")
        .select([
          "chat.chats.id",
          "chat.chats.position",
          "chat.chats.name",
          "chat.chats.folder_id",
          "chat.chats.last_message_time",
        ])
        .where("chat.chats.character_id", "=", characterId)
        .orderBy("chat.chats.position", "asc");

      if (options) {
        if (options.offset) {
          sql = sql.offset(options.offset);
        }

        if (options.limit) {
          sql = sql.limit(options.limit);
        }
      }

      const rows = await sql.execute();
      chatLog.debug("chat.list done", {
        characterId,
        count: rows.length,
        ms: Date.now() - startedAt,
      });
      return rows.map((row) => ({
        id: row.id,
        position: row.position,
        name: row.name ?? "",
        folderId: row.folder_id ?? undefined,
        lastDate:
          row.last_message_time == null
            ? undefined
            : Number(row.last_message_time),
      }));
    },

    /**
     * Appends if position is omitted; parent and initial chat state are persisted atomically
     */
    create: async (
      characterId: string,
      name: string,
      position?: number,
    ): Promise<Chat> => {
      const startedAt = Date.now();
      chatLog.debug("chat.create start", {
        characterId,
        name,
        position: position ?? null,
      });
      const id = randomUUID();
      await this.db.transaction().execute(async (trx) => {
        await beginRevision(trx, "chat:create");
        const maxPosition = await chat.position.max(characterId, trx);
        if (position !== undefined && maxPosition === -1) {
          throw new Error("position has value. but maxPosition's -1.");
        }

        if (position !== undefined) {
          await trx
            .updateTable("chat.chats")
            .set((eb) => ({
              position: eb("chat.chats.position", "+", 1),
            }))
            .where("chat.chats.character_id", "=", characterId)
            .where("chat.chats.position", ">=", position)
            .executeTakeFirstOrThrow();
        }

        await trx
          .insertInto("chat.chats")
          .values({
            id: id,
            character_id: characterId,
            position: position ?? maxPosition + 1,
            name: name,
            note: "",
            sd_data: null,
            supa_memory_data: null,
            last_memory: null,
            is_streaming: null,
            streaming_optimization_mode: null,
            bound_persona_id: null,
            first_message_index: null,
            folder_id: null,
            last_message_time: null,
            updated_at: sql`now()`,
          })
          .executeTakeFirstOrThrow();
      });

      chatLog.debug("chat.create done", {
        id,
        characterId,
        ms: Date.now() - startedAt,
      });
      return this.chat.ref(id);
    },

    /**
     * Deletes the chat and its owned records atomically; rejects for a missing chat
     */
    delete: async (id: string): Promise<void> => {
      const startedAt = Date.now();
      chatLog.debug("chat.delete start", { id });
      await this.db.transaction().execute(async (trx) => {
        await beginRevision(trx, "chat:delete");

        const result = await trx
          .deleteFrom("chat.chats")
          .where("id", "=", id)
          .executeTakeFirst();

        if (result.numDeletedRows === 0n) {
          throw new Error(`Chat not found: ${id}`);
        }
      });
      chatLog.debug("chat.delete done", { id, ms: Date.now() - startedAt });
    },

    /**
     * Moves within the same character, updating affected sibling positions atomically
     */
    move: async (id: string, position: number): Promise<void> => {
      if (!Number.isInteger(position) || position < 0) {
        throw new Error("Invalid position: must be a non-negative integer");
      }
      const startedAt = Date.now();
      chatLog.debug("chat.move start", { id, position });

      await this.db.transaction().execute(async (trx) => {
        await lockStorageRevision(trx);

        const current = await trx
          .selectFrom("chat.chats")
          .select(["character_id", "position"])
          .where("id", "=", id)
          .executeTakeFirst();
        if (!current) throw new Error(`Chat not found: ${id}`);

        const maxPosition = await chat.position.max(current.character_id, trx);
        if (position > maxPosition) {
          throw new Error(`Invalid position: must not exceed ${maxPosition}`);
        }
        if (position === current.position) {
          chatLog.warn(
            "chat.move: chat is already at the requested position; skipping move.",
            { id, position },
          );
          return;
        }

        await beginRevision(trx, "chat:move");
        await trx
          .updateTable("chat.chats")
          .set((eb) => ({
            position: eb
              .case()
              .when("id", "=", id)
              .then(position)
              .else(eb("position", "+", position < current.position ? 1 : -1))
              .end(),
          }))
          .where("character_id", "=", current.character_id)
          .where("position", ">=", Math.min(current.position, position))
          .where("position", "<=", Math.max(current.position, position))
          .execute();
      });
      chatLog.debug("chat.move done", {
        id,
        position,
        ms: Date.now() - startedAt,
      });
    },

    /**
     * Lightweight feed; activeChatId pins the opened chat ahead of the limit
     */
    listRecent: async (
      limit?: number,
      activeChatId?: string,
    ): Promise<RecentChat[]> => {
      const startedAt = Date.now();
      chatLog.debug("chat.listRecent start", {
        limit: limit ?? null,
        activeChatId: activeChatId ?? null,
      });
      const recent = await messageUtils.listRecentChats(
        this.db,
        limit,
        activeChatId,
      );
      chatLog.debug("chat.listRecent done", {
        count: recent.length,
        ms: Date.now() - startedAt,
      });
      return recent;
    },

    position: {
      /**
       * @param id character id.
       * @return value max position. or -1 if character has no any chats.
       */
      max: async (id: string): Promise<number> => {
        const startedAt = Date.now();
        chatLog.debug("chat.position.max start", { id });
        const max = await this.db
          .transaction()
          .execute<number>((trx) => chat.position.max(id, trx));
        chatLog.debug("chat.position.max done", {
          id,
          max,
          ms: Date.now() - startedAt,
        });
        return max;
      },
    },

    folder: {
      list: async (characterId: string): Promise<ChatFolder[]> => {
        const startedAt = Date.now();
        chatLog.debug("chat.folder.list start", { characterId });
        const rows = await this.db
          .selectFrom("character.chat_folders")
          .select(["folder_id", "name", "color", "folded"])
          .where("character_id", "=", characterId)
          .orderBy("position", "asc")
          .execute();
        const folders: ChatFolder[] = rows.map((row) => ({
          id: row.folder_id,
          ...(row.name === null ? {} : { name: row.name }),
          ...(row.color === null ? {} : { color: row.color }),
          folded: row.folded,
        }));
        chatLog.debug("chat.folder.list done", {
          characterId,
          count: folders.length,
          ms: Date.now() - startedAt,
        });
        return folders;
      },

      create: async (
        characterId: string,
        name: string,
        position?: number,
      ): Promise<ChatFolder> => {
        if (
          position !== undefined &&
          (!Number.isInteger(position) || position < 0)
        ) {
          throw new Error("Invalid position: must be a non-negative integer");
        }
        if (containsNul(name)) {
          throw new Error("includes \\0.");
        }
        const startedAt = Date.now();
        chatLog.debug("chat.folder.create start", {
          characterId,
          name,
          position: position ?? null,
        });
        const id = randomUUID();
        const created: ChatFolder = {
          id,
          name,
          folded: false,
        };

        await this.db.transaction().execute(async (trx) => {
          await lockStorageRevision(trx);
          const existing = await trx
            .selectFrom("character.chat_folders")
            .select(["folder_id", "name", "color", "folded"])
            .where("character_id", "=", characterId)
            .orderBy("position", "asc")
            .execute();

          if (position !== undefined && position > existing.length) {
            throw new Error(
              `Invalid position: must not exceed ${existing.length}`,
            );
          }

          await beginRevision(trx, "chat:folder:create");
          const insertAt = position ?? existing.length;
          if (insertAt === existing.length) {
            await trx
              .insertInto("character.chat_folders")
              .values({
                character_id: characterId,
                position: insertAt,
                folder_id: id,
                name,
                color: null,
                folded: false,
              })
              .executeTakeFirstOrThrow();
          } else {
            const next = [...existing];
            next.splice(insertAt, 0, {
              folder_id: id,
              name,
              color: null,
              folded: false,
            });
            await trx
              .deleteFrom("character.chat_folders")
              .where("character_id", "=", characterId)
              .execute();
            await trx
              .insertInto("character.chat_folders")
              .values(
                next.map((row, idx) => ({
                  character_id: characterId,
                  position: idx,
                  folder_id: row.folder_id,
                  name: row.name,
                  color: row.color,
                  folded: row.folded,
                })),
              )
              .execute();
          }
        });

        chatLog.debug("chat.folder.create done", {
          characterId,
          id,
          ms: Date.now() - startedAt,
        });
        return created;
      },

      update: async (
        characterId: string,
        folderId: string,
        patch: ChatFolderUpdate,
      ): Promise<void> => {
        if (containsNul(patch)) {
          throw new Error("includes \\0.");
        }
        const updates: {
          folder_id?: string;
          name?: string | null;
          color?: string | null;
          folded?: boolean;
        } = {};
        if (patch.id !== undefined) updates.folder_id = patch.id;
        if ("name" in patch) updates.name = patch.name ?? null;
        if ("color" in patch) updates.color = patch.color ?? null;
        if (patch.folded !== undefined) updates.folded = patch.folded;
        if (Object.keys(updates).length === 0) return;

        const startedAt = Date.now();
        chatLog.debug("chat.folder.update start", { characterId, folderId });

        await this.db.transaction().execute(async (trx) => {
          await lockStorageRevision(trx);
          await beginRevision(trx, "chat:folder:update");
          const result = await trx
            .updateTable("character.chat_folders")
            .set(updates)
            .where("character_id", "=", characterId)
            .where("folder_id", "=", folderId)
            .executeTakeFirst();
          if (result.numUpdatedRows === 0n) {
            throw new Error(
              `Chat folder not found: ${characterId}/${folderId}`,
            );
          }
          if (patch.id !== undefined && patch.id !== folderId) {
            await trx
              .updateTable("chat.chats")
              .set({ folder_id: patch.id, updated_at: sql`now()` })
              .where("character_id", "=", characterId)
              .where("folder_id", "=", folderId)
              .execute();
          }
        });

        chatLog.debug("chat.folder.update done", {
          characterId,
          folderId,
          ms: Date.now() - startedAt,
        });
      },

      delete: async (characterId: string, folderId: string): Promise<void> => {
        const startedAt = Date.now();
        chatLog.debug("chat.folder.delete start", { characterId, folderId });

        await this.db.transaction().execute(async (trx) => {
          await lockStorageRevision(trx);
          const existing = await trx
            .selectFrom("character.chat_folders")
            .select(["folder_id", "name", "color", "folded"])
            .where("character_id", "=", characterId)
            .orderBy("position", "asc")
            .execute();

          const targetIdx = existing.findIndex(
            (row) => row.folder_id === folderId,
          );
          if (targetIdx === -1) {
            throw new Error(
              `Chat folder not found: ${characterId}/${folderId}`,
            );
          }

          await beginRevision(trx, "chat:folder:delete");
          const remaining = existing.filter(
            (row) => row.folder_id !== folderId,
          );
          await trx
            .deleteFrom("character.chat_folders")
            .where("character_id", "=", characterId)
            .execute();
          if (remaining.length > 0) {
            await trx
              .insertInto("character.chat_folders")
              .values(
                remaining.map((row, idx) => ({
                  character_id: characterId,
                  position: idx,
                  folder_id: row.folder_id,
                  name: row.name,
                  color: row.color,
                  folded: row.folded,
                })),
              )
              .execute();
          }
          await trx
            .updateTable("chat.chats")
            .set({ folder_id: null, updated_at: sql`now()` })
            .where("character_id", "=", characterId)
            .where("folder_id", "=", folderId)
            .execute();
        });

        chatLog.debug("chat.folder.delete done", {
          characterId,
          folderId,
          ms: Date.now() - startedAt,
        });
      },

      move: async (
        characterId: string,
        folderId: string,
        position: number,
      ): Promise<void> => {
        if (!Number.isInteger(position) || position < 0) {
          throw new Error("Invalid position: must be a non-negative integer");
        }
        const startedAt = Date.now();
        chatLog.debug("chat.folder.move start", {
          characterId,
          folderId,
          position,
        });

        await this.db.transaction().execute(async (trx) => {
          await lockStorageRevision(trx);
          const existing = await trx
            .selectFrom("character.chat_folders")
            .select(["folder_id", "name", "color", "folded"])
            .where("character_id", "=", characterId)
            .orderBy("position", "asc")
            .execute();

          const currentIndex = existing.findIndex(
            (row) => row.folder_id === folderId,
          );
          if (currentIndex === -1) {
            throw new Error(
              `Chat folder not found: ${characterId}/${folderId}`,
            );
          }
          if (position >= existing.length) {
            throw new Error(
              `Invalid position: must not exceed ${existing.length - 1}`,
            );
          }
          if (position === currentIndex) {
            return;
          }

          await beginRevision(trx, "chat:folder:move");
          const next = [...existing];
          const [moved] = next.splice(currentIndex, 1);
          next.splice(position, 0, moved);

          await trx
            .deleteFrom("character.chat_folders")
            .where("character_id", "=", characterId)
            .execute();
          await trx
            .insertInto("character.chat_folders")
            .values(
              next.map((row, idx) => ({
                character_id: characterId,
                position: idx,
                folder_id: row.folder_id,
                name: row.name,
                color: row.color,
                folded: row.folded,
              })),
            )
            .execute();
        });

        chatLog.debug("chat.folder.move done", {
          characterId,
          folderId,
          position,
          ms: Date.now() - startedAt,
        });
      },
    },
  };

  /** Chat messages and message search */
  message = {
    /**
     * Saves one message through the revision-guarded commit path
     */
    save: async (
      chatId: string,
      message: Message & { position: number },
    ): Promise<SqlCommitResult> => {
      const startedAt = Date.now();
      messageLog.debug("message.save start", {
        chatId,
        position: message.position,
        role: message.role,
        dataLength: message.data?.length ?? 0,
      });
      const result = await messageUtils.saveMessage(
        this.db,
        chatId,
        message,
        this.setCurrentRevision,
      );
      messageLog.debug("message.save done", {
        chatId,
        position: message.position,
        revision: result.revision,
        ms: Date.now() - startedAt,
      });
      return result;
    },

    /**
     * Deletes a message by ID
     */
    delete: async (
      chatId: string,
      messageId: string,
    ): Promise<SqlCommitResult> => {
      const startedAt = Date.now();
      messageLog.debug("message.delete start", { chatId, messageId });
      const result = await messageUtils.deleteMessage(
        this.db,
        chatId,
        messageId,
        this.setCurrentRevision,
      );
      messageLog.debug("message.delete done", {
        chatId,
        messageId,
        revision: result.revision,
        ms: Date.now() - startedAt,
      });
      return result;
    },

    /**
     * Lists messages for a chat
     */
    list: async (
      chatId: string,
      options?: { mode?: "full" | "generation" },
    ): Promise<Message[]> => {
      const startedAt = Date.now();
      messageLog.debug("message.list start", {
        chatId,
        mode: options?.mode ?? null,
      });
      const messages = await messageUtils.listMessages(
        this.db,
        chatId,
        options,
      );
      messageLog.debug("message.list done", {
        chatId,
        count: messages.length,
        ms: Date.now() - startedAt,
      });
      return messages;
    },

    /**
     * Lists active-branch messages for multiple chats in a single batched pass.
     * 여러 채팅의 활성 브랜치 메시지를 단일 배치 조회로 불러옵니다.
     *
     * @param chatIds - Chat IDs to load messages for. 메시지를 조회할 채팅 ID 목록입니다.
     * @param options - Optional hydration mode. 선택적 하이드레이션 모드입니다.
     * @returns Record mapping each chat ID to its ordered active-branch messages. 채팅 ID별 활성 브랜치 메시지 배열 맵입니다.
     */
    listMany: async (
      chatIds: readonly string[],
      options?: { mode?: "full" | "generation" },
    ): Promise<Record<string, Message[]>> => {
      const startedAt = Date.now();
      messageLog.debug("message.listMany start", {
        chatCount: chatIds.length,
        mode: options?.mode ?? null,
      });
      const messagesByChat = await messageUtils.listMessagesMany(
        this.db,
        chatIds,
        options,
      );
      let totalMessages = 0;
      for (const list of Object.values(messagesByChat)) {
        totalMessages += list.length;
      }
      messageLog.debug("message.listMany done", {
        chatCount: chatIds.length,
        totalMessages,
        ms: Date.now() - startedAt,
      });
      return messagesByChat;
    },

    /**
     * Fetches a paginated slice of messages
     */
    page: async (
      chatId: string,
      before: number | undefined,
      limit: number,
    ): Promise<SqlMessagePage> => {
      const startedAt = Date.now();
      messageLog.debug("message.page start", {
        chatId,
        before: before ?? null,
        limit,
      });
      const page = await messageUtils.pageMessages(
        this.db,
        chatId,
        before,
        limit,
      );
      messageLog.debug("message.page done", {
        chatId,
        count: page.messages.length,
        total: page.total,
        hasMore: page.hasMore,
        ms: Date.now() - startedAt,
      });
      return page;
    },

    /**
     * Searches message text across scopes
     */
    search: async (
      query: string,
      scope?: "all" | "active" | "cold",
      limit?: number,
    ): Promise<NodePostgresMessageSearchResult[]> => {
      const startedAt = Date.now();
      messageLog.debug("message.search start", {
        queryLength: query?.length ?? 0,
        scope: scope ?? null,
        limit: limit ?? null,
      });
      const results = await messageUtils.searchMessages(
        this.db,
        query,
        scope,
        limit,
      );
      messageLog.debug("message.search done", {
        count: results.length,
        ms: Date.now() - startedAt,
      });
      return results;
    },
  };

  /** Persistent chat branch operations */
  branch = {
    /**
     * Lists all branches for a chat
     */
    list: async (chatId: string): Promise<SqlChatBranchSummary[]> => {
      const startedAt = Date.now();
      branchLog.debug("branch.list start", { chatId });
      const branches = await branchUtils.listChatBranches(this.db, chatId);
      branchLog.debug("branch.list done", {
        chatId,
        count: branches.length,
        ms: Date.now() - startedAt,
      });
      return branches;
    },

    /**
     * Retrieves branch graph data
     */
    graph: async (chatId: string): Promise<SqlChatBranchGraphData> => {
      const startedAt = Date.now();
      branchLog.debug("branch.graph start", { chatId });
      const graph = await branchUtils.loadChatBranchGraph(this.db, chatId);
      branchLog.debug("branch.graph done", {
        chatId,
        branches: graph.branches.length,
        messages: graph.messages.length,
        ms: Date.now() - startedAt,
      });
      return graph;
    },

    /**
     * Retrieves a paginated slice of branch graph data
     */
    graphPage: async (
      chatId: string,
      offset: number,
      limit: number,
    ): Promise<SqlChatBranchGraphPage> => {
      const startedAt = Date.now();
      branchLog.debug("branch.graphPage start", { chatId, offset, limit });
      const page = await branchUtils.loadChatBranchGraphPage(
        this.db,
        chatId,
        offset,
        limit,
      );
      branchLog.debug("branch.graphPage done", {
        chatId,
        count: page.messages.length,
        total: page.total,
        hasMore: page.hasMore,
        ms: Date.now() - startedAt,
      });
      return page;
    },

    /**
     * Loads messages belonging to a branch
     */
    messages: async (
      chatId: string,
      branchId: string,
      options?: {
        messageLimit?: number;
        mode?: "full" | "generation" | "graph";
      },
    ): Promise<Message[]> => {
      const startedAt = Date.now();
      branchLog.debug("branch.messages start", {
        chatId,
        branchId,
        messageLimit: options?.messageLimit ?? null,
        mode: options?.mode ?? null,
      });
      const messages = await branchUtils.loadBranchMessages(
        this.db,
        chatId,
        branchId,
        options,
      );
      branchLog.debug("branch.messages done", {
        chatId,
        branchId,
        count: messages.length,
        ms: Date.now() - startedAt,
      });
      return messages;
    },

    /**
     * Creates a new chat branch
     */
    create: async (
      input: SqlCreateChatBranchInput,
    ): Promise<SqlChatBranchSummary> => {
      const startedAt = Date.now();
      branchLog.debug("branch.create start", {
        chatId: input.chatId,
        branchId: input.id,
        parentBranchId: input.parentBranchId ?? null,
        forkMessageId: input.forkMessageId ?? null,
        reason: input.reason,
      });
      const summary = await branchUtils.createChatBranch(
        this.db,
        input,
        this.setCurrentRevision,
      );
      branchLog.debug("branch.create done", {
        chatId: input.chatId,
        branchId: summary.id,
        ms: Date.now() - startedAt,
      });
      return summary;
    },

    /**
     * Activates a branch for the chat
     */
    activate: async (chatId: string, branchId: string): Promise<void> => {
      const startedAt = Date.now();
      branchLog.debug("branch.activate start", { chatId, branchId });
      await branchUtils.activateChatBranch(
        this.db,
        chatId,
        branchId,
        this.setCurrentRevision,
      );
      branchLog.debug("branch.activate done", {
        chatId,
        branchId,
        ms: Date.now() - startedAt,
      });
    },
  };

  /** Plugin registry and metadata */
  readonly plugin: IPluginStorage = {
    script: {
      /**
       * Load plugin script by ID
       */
      load: async (pluginId: string): Promise<PluginScript | null> => {
        const startedAt = Date.now();
        pluginLog.debug("plugin.script.load start", { pluginId });
        const script = await pluginUtils.loadPluginScript(this.db, pluginId);
        pluginLog.debug("plugin.script.load done", {
          pluginId,
          found: script !== null,
          scriptLength: script?.script?.length ?? null,
          ms: Date.now() - startedAt,
        });
        return script;
      },

      /**
       * Upsert plugin script
       */
      upsert: async (script: PluginScript): Promise<void> => {
        const startedAt = Date.now();
        pluginLog.debug("plugin.script.upsert start", {
          pluginId: script.pluginId,
          scriptLength: script.script?.length ?? 0,
        });
        await pluginUtils.upsertPluginScript(
          this.db,
          script,
          this.setCurrentRevision,
        );
        pluginLog.debug("plugin.script.upsert done", {
          pluginId: script.pluginId,
          ms: Date.now() - startedAt,
        });
      },

      /**
       * Batch upsert plugin scripts
       */
      upsertMany: async (scripts: readonly PluginScript[]): Promise<void> => {
        const startedAt = Date.now();
        pluginLog.debug("plugin.script.upsertMany start", {
          count: scripts.length,
        });
        await pluginUtils.upsertManyPluginScripts(
          this.db,
          scripts,
          this.setCurrentRevision,
        );
        pluginLog.debug("plugin.script.upsertMany done", {
          count: scripts.length,
          ms: Date.now() - startedAt,
        });
      },
    },

    /**
     * Load plugin metadata by ID
     */
    load: async (pluginId: string): Promise<PluginMetadata | null> => {
      const startedAt = Date.now();
      pluginLog.debug("plugin.load start", { pluginId });
      const plugin = await pluginUtils.loadPlugin(this.db, pluginId);
      pluginLog.debug("plugin.load done", {
        pluginId,
        found: plugin !== null,
        ms: Date.now() - startedAt,
      });
      return plugin;
    },

    /**
     * Load all plugins
     */
    loadAll: async (options?: PluginLoadOptions): Promise<PluginMetadata[]> => {
      const startedAt = Date.now();
      pluginLog.debug("plugin.loadAll start", {
        enabledOnly: options?.enabledOnly ?? null,
      });
      const plugins = await pluginUtils.loadAllPlugins(this.db, options);
      pluginLog.debug("plugin.loadAll done", {
        count: plugins.length,
        ms: Date.now() - startedAt,
      });
      return plugins;
    },

    /**
     * Upsert plugin metadata
     */
    upsert: async (plugin: PluginMetadata): Promise<void> => {
      const startedAt = Date.now();
      pluginLog.debug("plugin.upsert start", {
        id: plugin.id,
        position: plugin.position,
        enabled: plugin.enabled ?? null,
      });
      await pluginUtils.upsertPlugin(this.db, plugin, this.setCurrentRevision);
      pluginLog.debug("plugin.upsert done", {
        id: plugin.id,
        ms: Date.now() - startedAt,
      });
    },

    /**
     * Batch upsert plugin metadata
     */
    upsertMany: async (plugins: readonly PluginMetadata[]): Promise<void> => {
      const startedAt = Date.now();
      pluginLog.debug("plugin.upsertMany start", { count: plugins.length });
      await pluginUtils.upsertManyPlugins(
        this.db,
        plugins,
        this.setCurrentRevision,
      );
      pluginLog.debug("plugin.upsertMany done", {
        count: plugins.length,
        ms: Date.now() - startedAt,
      });
    },

    /**
     * Delete plugin by ID
     */
    delete: async (pluginId: string): Promise<void> => {
      const startedAt = Date.now();
      pluginLog.debug("plugin.delete start", { pluginId });
      await pluginUtils.deletePlugins(
        this.db,
        [pluginId],
        "plugin:delete",
        this.setCurrentRevision,
      );
      pluginLog.debug("plugin.delete done", {
        pluginId,
        ms: Date.now() - startedAt,
      });
    },

    /**
     * Batch delete plugins by ID
     */
    deleteMany: async (pluginIds: readonly string[]): Promise<void> => {
      const startedAt = Date.now();
      pluginLog.debug("plugin.deleteMany start", { count: pluginIds.length });
      await pluginUtils.deletePlugins(
        this.db,
        pluginIds,
        "plugin:deleteMany",
        this.setCurrentRevision,
      );
      pluginLog.debug("plugin.deleteMany done", {
        count: pluginIds.length,
        ms: Date.now() - startedAt,
      });
    },

    /**
     * Set plugin enabled state
     */
    setEnabled: async (pluginId: string, enabled: boolean): Promise<void> => {
      const startedAt = Date.now();
      pluginLog.debug("plugin.setEnabled start", { pluginId, enabled });
      await pluginUtils.setPluginEnabled(
        this.db,
        pluginId,
        enabled,
        this.setCurrentRevision,
      );
      pluginLog.debug("plugin.setEnabled done", {
        pluginId,
        enabled,
        ms: Date.now() - startedAt,
      });
    },

    /**
     * Reorder plugins by given ID sequence
     */
    reorder: async (pluginIds: readonly string[]): Promise<void> => {
      const startedAt = Date.now();
      pluginLog.debug("plugin.reorder start", { count: pluginIds.length });
      await pluginUtils.reorderPlugins(
        this.db,
        pluginIds,
        this.setCurrentRevision,
      );
      pluginLog.debug("plugin.reorder done", {
        count: pluginIds.length,
        ms: Date.now() - startedAt,
      });
    },
  };

  /**
   * Loader of every chat relation, keyed by the relation name used in
   * `CHAT_FIELD_STORAGE`. `Record<ChatRelationKey, …>` makes an added relation
   * a compile error until its reader exists.
   */
  private readonly chatRelationReaders = {
    lore: (id: string) => this.readChatLore(id),
    suggestions: (id: string) => this.readChatSuggestions(id),
    modules: (id: string) => this.readChatModules(id),
    scriptState: (id: string) => this.readChatScriptState(id),
    bookmarks: (id: string) => this.readChatBookmarks(id),
    memory: (id: string) => this.readChatMemory(id),
  } satisfies Record<ChatRelationKey, (id: string) => Promise<unknown[]>>;

  /** Reads only the relations the requested fields need, in one round trip. */
  private async readChatRelations<K extends ChatRelationKey>(
    id: string,
    keys: readonly K[],
  ) {
    const entries = await Promise.all(
      keys.map(
        async (key) => [key, await this.chatRelationReaders[key](id)] as const,
      ),
    );

    return Object.fromEntries(entries) as Partial<{
      [P in K]: Awaited<ReturnType<(typeof this.chatRelationReaders)[P]>>;
    }>;
  }

  private readChatAttributes(
    id: string,
    keys: readonly string[],
  ): Promise<Selectable<Pick<AttributesTable, "key" | "value">>[]> {
    if (keys.length === 0) return Promise.resolve([]);
    return this.db
      .selectFrom("chat.attributes")
      .select(["key", "value"])
      .where("chat_id", "=", id)
      .where("key", "in", keys)
      .execute();
  }

  private readChatLore(id: string): Promise<Selectable<LoreEntriesTable>[]> {
    return this.db
      .selectFrom("chat.lore_entries")
      .selectAll()
      .where("chat_id", "=", id)
      .orderBy("position", "asc")
      .execute();
  }

  private readChatSuggestions(id: string) {
    return this.db
      .selectFrom("chat.suggestions")
      .selectAll()
      .where("chat_id", "=", id)
      .orderBy("position", "asc")
      .execute();
  }

  private readChatModules(id: string) {
    return this.db
      .selectFrom("chat.modules")
      .selectAll()
      .where("chat_id", "=", id)
      .orderBy("position", "asc")
      .execute();
  }

  private readChatScriptState(id: string) {
    return this.db
      .selectFrom("chat.script_state")
      .selectAll()
      .where("chat_id", "=", id)
      .execute();
  }

  private readChatBookmarks(id: string) {
    return this.db
      .selectFrom("chat.bookmarks")
      .selectAll()
      .where("chat_id", "=", id)
      .orderBy("position", "asc")
      .execute();
  }

  private readChatMemory(id: string) {
    return this.db
      .selectFrom("chat.memory")
      .selectAll()
      .where("chat_id", "=", id)
      .where("memory_type", "in", ["hypa-v2", "hypa-v3"])
      .execute();
  }

  private readChatActiveBranch(id: string) {
    return this.db
      .selectFrom("chat.active_branches")
      .select("branch_id")
      .where("chat_id", "=", id)
      .executeTakeFirst();
  }

  /**
   * Batch loader of chat attributes grouped by `chat_id`.
   * `chat_id`별로 그룹화된 채팅 속성 배치 로더입니다.
   */
  private async readChatAttributesMany(
    ids: readonly string[],
    keys: readonly string[],
  ): Promise<
    Map<string, Selectable<Pick<AttributesTable, "key" | "value">>[]>
  > {
    const map = new Map<
      string,
      Selectable<Pick<AttributesTable, "key" | "value">>[]
    >();
    if (ids.length === 0 || keys.length === 0) return map;
    const rows = await this.db
      .selectFrom("chat.attributes")
      .select(["chat_id", "key", "value"])
      .where("chat_id", "in", ids)
      .where("key", "in", keys)
      .execute();
    for (const row of rows) {
      const list = map.get(row.chat_id) ?? [];
      list.push({ key: row.key, value: row.value });
      map.set(row.chat_id, list);
    }
    return map;
  }

  /**
   * Batch loader of requested chat relations grouped by `chat_id`.
   * 요청된 채팅 관계 테이블을 `chat_id`별로 묶어 배치 조회합니다.
   */
  private async readChatRelationsMany<K extends ChatRelationKey>(
    ids: readonly string[],
    keys: readonly K[],
  ): Promise<
    Map<
      string,
      Partial<{
        [P in K]: Awaited<ReturnType<(typeof this.chatRelationReaders)[P]>>;
      }>
    >
  > {
    const result = new Map<
      string,
      Partial<{
        [P in K]: Awaited<ReturnType<(typeof this.chatRelationReaders)[P]>>;
      }>
    >();
    if (ids.length === 0 || keys.length === 0) return result;

    const batchReaders = {
      lore: () =>
        this.db
          .selectFrom("chat.lore_entries")
          .selectAll()
          .where("chat_id", "in", ids)
          .orderBy("chat_id", "asc")
          .orderBy("position", "asc")
          .execute(),
      suggestions: () =>
        this.db
          .selectFrom("chat.suggestions")
          .selectAll()
          .where("chat_id", "in", ids)
          .orderBy("chat_id", "asc")
          .orderBy("position", "asc")
          .execute(),
      modules: () =>
        this.db
          .selectFrom("chat.modules")
          .selectAll()
          .where("chat_id", "in", ids)
          .orderBy("chat_id", "asc")
          .orderBy("position", "asc")
          .execute(),
      scriptState: () =>
        this.db
          .selectFrom("chat.script_state")
          .selectAll()
          .where("chat_id", "in", ids)
          .execute(),
      bookmarks: () =>
        this.db
          .selectFrom("chat.bookmarks")
          .selectAll()
          .where("chat_id", "in", ids)
          .orderBy("chat_id", "asc")
          .orderBy("position", "asc")
          .execute(),
      memory: () =>
        this.db
          .selectFrom("chat.memory")
          .selectAll()
          .where("chat_id", "in", ids)
          .where("memory_type", "in", ["hypa-v2", "hypa-v3"])
          .execute(),
    } satisfies Record<
      ChatRelationKey,
      () => Promise<Array<{ chat_id: string }>>
    >;

    const entries = await Promise.all(
      keys.map(async (key) => [key, await batchReaders[key]()] as const),
    );

    for (const [key, rows] of entries) {
      for (const row of rows) {
        const entry = (result.get(row.chat_id) ?? {}) as Record<
          string,
          unknown[]
        >;
        const list = entry[key] ?? [];
        list.push(row);
        entry[key] = list;
        result.set(
          row.chat_id,
          entry as Partial<{
            [P in K]: Awaited<ReturnType<(typeof this.chatRelationReaders)[P]>>;
          }>,
        );
      }
    }
    return result;
  }

  /**
   * Batch loader of active branch IDs keyed by `chat_id`.
   * `chat_id`별 활성 브랜치 ID를 배치 조회합니다.
   */
  private async readChatActiveBranchesMany(
    ids: readonly string[],
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    if (ids.length === 0) return map;
    const rows = await this.db
      .selectFrom("chat.active_branches")
      .select(["chat_id", "branch_id"])
      .where("chat_id", "in", ids)
      .execute();
    for (const row of rows) {
      map.set(row.chat_id, row.branch_id);
    }
    return map;
  }

  private readBase(keys: readonly (keyof CharacterFields)[]) {
    return this.db
      .selectFrom("character.characters as c")
      .select(["c.id", "c.kind"])
      .select((eb) =>
        this.attributeProjection(
          eb,
          keys.filter((key) => isCharacterAttributeKey(key)),
        ),
      );
  }

  private attributeProjection(
    eb: ExpressionBuilder<
      PostgresDatabase & { c: CharacterTables["character.characters"] },
      "c"
    >,
    keys: readonly (keyof CharacterFields)[],
  ) {
    return eb
      .selectFrom("character.attributes as a")
      .select((eb) =>
        eb.fn.agg("jsonb_object_agg", ["a.key", "a.value"]).as("attributes"),
      )
      .whereRef("a.character_id", "=", "c.id")
      .where((eb) =>
        keys.length === 0 ? eb.lit(false) : eb("a.key", "in", keys),
      )
      .as("__attributes");
  }

  private addReadField(
    query: ReturnType<PostgresStorage["readBase"]>,
    key: keyof CharacterFields,
  ) {
    if (Object.hasOwn(CHARACTER_FIELD_COLUMNS, key)) {
      const column =
        CHARACTER_FIELD_COLUMNS[key as keyof typeof CHARACTER_FIELD_COLUMNS];
      query = query.select(`c.${column}`);
    }
    return Object.hasOwn(CHARACTER_RELATIONS, key)
      ? query.select((eb) => this.relationProjection(eb, key))
      : query;
  }

  private relationProjection(
    eb: ExpressionBuilder<
      PostgresDatabase & { c: CharacterTables["character.characters"] },
      "c"
    >,
    key: keyof CharacterFields,
  ) {
    const relation =
      CHARACTER_RELATIONS[key as keyof typeof CHARACTER_RELATIONS];
    switch (relation.table) {
      case "character.greetings":
        return this.greetingProjection(eb, key, relation.discriminator[1]);
      case "character.scripts":
        return this.scriptProjection(eb, key, relation.discriminator[1]);
      case "character.assets":
        return this.assetProjection(eb, key, relation.discriminator[1]);
      default:
        return eb
          .selectFrom([`${relation.table} as t`])
          .select((eb) => eb.fn.jsonAgg("t").orderBy("t.position").as("rows"))
          .whereRef("t.character_id", "=", "c.id")
          .as(key);
    }
  }

  private greetingProjection(
    eb: ExpressionBuilder<
      PostgresDatabase & { c: CharacterTables["character.characters"] },
      "c"
    >,
    key: keyof CharacterFields,
    kind: "alternate" | "group-only",
  ) {
    return eb
      .selectFrom("character.greetings as t")
      .select((eb) => eb.fn.jsonAgg("t").orderBy("t.position").as("rows"))
      .whereRef("t.character_id", "=", "c.id")
      .where("t.greeting_type", "=", kind)
      .as(key);
  }

  private scriptProjection(
    eb: ExpressionBuilder<
      PostgresDatabase & { c: CharacterTables["character.characters"] },
      "c"
    >,
    key: keyof CharacterFields,
    kind: "custom" | "trigger",
  ) {
    return eb
      .selectFrom("character.scripts as t")
      .select((eb) => eb.fn.jsonAgg("t").orderBy("t.position").as("rows"))
      .whereRef("t.character_id", "=", "c.id")
      .where("t.script_kind", "=", kind)
      .as(key);
  }

  private assetProjection(
    eb: ExpressionBuilder<
      PostgresDatabase & { c: CharacterTables["character.characters"] },
      "c"
    >,
    key: keyof CharacterFields,
    source: "additional" | "character-card",
  ) {
    return eb
      .selectFrom("character.assets as t")
      .select((eb) => eb.fn.jsonAgg("t").orderBy("t.position").as("rows"))
      .whereRef("t.character_id", "=", "c.id")
      .where("t.asset_source", "=", source)
      .as(key);
  }

  private readStatement(
    keys: readonly (keyof CharacterFields)[],
    lookup: string | readonly string[],
  ) {
    let query = this.readBase(keys);
    for (const key of keys) query = this.addReadField(query, key);
    return (
      typeof lookup === "string"
        ? query.where("c.id", "=", lookup)
        : query.where("c.id", "in", lookup)
    )
      .$castTo<CharacterReadRow>()
      .compile();
  }

  character = {
    /**
     * Number of stored character and group rows, without hydrating documents
     */
    count: async (): Promise<number> => {
      const startedAt = Date.now();
      characterLog.debug("character.count start");
      const result = await this.db
        .selectFrom("character.characters")
        .select((eb) => eb.fn.countAll<string>().as("count"))
        .executeTakeFirstOrThrow();
      const count = Number(result.count);
      characterLog.debug("character.count done", {
        count,
        ms: Date.now() - startedAt,
      });
      return count;
    },

    /**
     * Bounded range ordered by position, then ID; no chats or detailed fields
     */
    list: async (options: {
      offset: number;
      limit: number;
    }): Promise<SqlCharacterListItem[]> => {
      const startedAt = Date.now();
      characterLog.debug("character.list start", {
        offset: options.offset,
        limit: options.limit,
      });
      const { offset, limit } = characterUtils.validateListPagination(options);
      if (limit === 0) {
        characterLog.debug("character.list done", {
          count: 0,
          ms: Date.now() - startedAt,
        });
        return [];
      }

      const rows = await this.db
        .selectFrom("character.characters as c")
        .select([
          "c.id",
          "c.position",
          "c.name",
          "c.image",
          "c.kind",
          "c.trash_time",
          "c.last_interaction_time",
        ])
        .orderBy("c.position", "asc")
        .orderBy("c.id", "asc")
        .offset(offset)
        .limit(limit)
        .execute();

      const items = rows.map((row) => {
        return {
          chaId: row.id,
          position: row.position,
          name: row.name,
          image: row.image,
          type: row.kind,
          // The contract keeps both timestamps optional; the row reports bigint
          // strings, so they are normalized to numbers here.
          // 계약에서 두 타임스탬프는 선택 값입니다. 행은 bigint 문자열로 보고하므로
          // 여기서 숫자로 정규화합니다.
          trashTime: row.trash_time === null ? null : Number(row.trash_time),
          lastInteraction:
            row.last_interaction_time === null
              ? null
              : Number(row.last_interaction_time),
        };
      });
      characterLog.debug("character.list done", {
        count: items.length,
        ms: Date.now() - startedAt,
      });
      return items;
    },

    /**
     * Search characters by tag
     */
    searchByTag: async (
      tag: string,
      limit?: number,
    ): Promise<NodePostgresCharacterSearchResult[]> => {
      const startedAt = Date.now();
      characterLog.debug("character.searchByTag start", {
        tagLength: tag?.length ?? 0,
        limit: limit ?? null,
      });
      const normalized = characterUtils.normalizeSearchQuery(tag, "tag");
      const maxRows = characterUtils.normalizeSearchLimit(limit);
      if (normalized.includes("\0")) return [];

      const pattern = `%${characterUtils.escapeLikePattern(normalized)}%`;
      const rows = await this.db
        .selectFrom("character.characters as c")
        .select(["c.id", "c.name", "c.image", "c.kind"])
        .where((eb) =>
          eb.exists(
            eb
              .selectFrom("character.tags as t")
              .select(sql.lit(1).as("one"))
              .whereRef("t.character_id", "=", "c.id")
              .where(sql<boolean>`t.tag ILIKE ${pattern} ESCAPE '\\'`),
          ),
        )
        .orderBy("c.name", "asc")
        .orderBy("c.id", "asc")
        .limit(maxRows)
        .execute();

      const results = rows.map((row) => {
        return {
          id: row.id,
          name: row.name,
          image: row.image,
          kind: row.kind,
        };
      });
      characterLog.debug("character.searchByTag done", {
        count: results.length,
        ms: Date.now() - startedAt,
      });
      return results;
    },

    /**
     * Search characters by name
     */
    searchByName: async (
      name: string,
      limit?: number,
    ): Promise<NodePostgresCharacterSearchResult[]> => {
      const startedAt = Date.now();
      characterLog.debug("character.searchByName start", {
        nameLength: name?.length ?? 0,
        limit: limit ?? null,
      });
      const normalized = characterUtils.normalizeSearchQuery(name, "name");
      const maxRows = characterUtils.normalizeSearchLimit(limit);
      if (normalized.includes("\0")) return [];

      const pattern = `%${characterUtils.escapeLikePattern(normalized)}%`;
      const rows = await this.db
        .selectFrom("character.characters as c")
        .select(["c.id", "c.name", "c.image", "c.kind"])
        .where(sql<boolean>`c.name ILIKE ${pattern} ESCAPE '\\'`)
        .orderBy("c.name", "asc")
        .orderBy("c.id", "asc")
        .limit(maxRows)
        .execute();

      const results = rows.map((row) => {
        return {
          id: row.id,
          name: row.name,
          image: row.image,
          kind: row.kind,
        };
      });
      characterLog.debug("character.searchByName done", {
        count: results.length,
        ms: Date.now() - startedAt,
      });
      return results;
    },

    ref: (id: string): Character => {
      return new Character(
        id,
        (...keys) => this.character.read(id, ...keys),
        (patch) => this.character.update(id, patch),
      );
    },
    load: async (id: string): Promise<Character> => {
      const startedAt = Date.now();
      characterLog.debug("character.load start", { id });
      const query = this.db
        .selectFrom("character.characters")
        .select(["id", "kind"])
        .where("id", "=", id)
        .compile();

      if ((await this.db.executeQuery(query)).rows[0]?.kind !== "character") {
        throw new Error(`Character not found: ${id}`);
      }
      characterLog.debug("character.load done", {
        id,
        ms: Date.now() - startedAt,
      });
      return this.character.ref(id);
    },
    create: async (name: string, chaId?: string): Promise<Character> => {
      const startedAt = Date.now();
      characterLog.debug("character.create start", {
        name,
        chaId: chaId ?? null,
      });
      const query = this.db
        .selectFrom(
          sql<{ id: string; storage_revision: string }>`
        system.character_apply_create(${JSON.stringify(encodeJsonValue(name))}::jsonb, ${JSON.stringify(encodeJsonValue(chaId ?? ""))}::jsonb)
      `.as("result"),
        )
        .selectAll()
        .compile();
      const { id } = (await this.db.executeQuery(query)).rows[0];
      characterLog.debug("character.create done", {
        id,
        ms: Date.now() - startedAt,
      });
      return this.character.ref(id);
    },
    read: async <K extends keyof CharacterFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<CharacterFields, K>> => {
      const startedAt = Date.now();
      characterLog.debug("character.read start", { id, keys });
      const unique = validateCharacterKeys(keys) as K[];
      const result = await this.db.executeQuery(this.readStatement(unique, id));
      const row = result.rows[0];
      if (row?.kind !== "character") {
        throw new Error(`Character not found: ${id}`);
      }
      const values = decodeCharacterReadRow(row, unique);
      characterLog.debug("character.read done", {
        id,
        ms: Date.now() - startedAt,
      });
      return structuredClone(values);
    },
    readMany: async <K extends keyof CharacterFields>(
      ids: readonly string[],
      keys: readonly K[],
    ): Promise<Array<Pick<CharacterFields, K> & { chaId: string }>> => {
      const startedAt = Date.now();
      characterLog.debug("character.readMany start", {
        count: ids.length,
        keys,
      });
      const unique = validateCharacterKeys(keys) as K[];
      const result = await this.db.executeQuery(
        this.readStatement(unique, ids),
      );
      const items = result.rows
        .filter((row) => row.kind === "character")
        .map((row) => {
          const values = decodeCharacterReadRow(row, unique);
          return structuredClone({ ...values, chaId: row.id });
        });
      characterLog.debug("character.readMany done", {
        count: items.length,
        ms: Date.now() - startedAt,
      });
      return items;
    },
    exists: async (
      id: string,
      trx?: Transaction<PostgresDatabase>,
    ): Promise<boolean> => {
      const startedAt = Date.now();
      characterLog.debug("character.exists start", { id });
      let query = (trx ?? this.db)
        .selectFrom("character.characters")
        .select("id")
        .where("id", "=", id)
        .where("kind", "=", "character");

      if (trx) query = query.forUpdate();

      const exists = (await query.executeTakeFirst()) !== undefined;
      characterLog.debug("character.exists done", {
        id,
        exists,
        ms: Date.now() - startedAt,
      });
      return exists;
    },
    update: async (id: string, patch: CharacterUpdate): Promise<void> => {
      const startedAt = Date.now();
      const patchKeys = Object.keys(patch);
      characterLog.debug("character.update start", { id, patchKeys });
      validateCharacterUpdate(id, patch);
      if (patchKeys.length === 0) {
        characterLog.warn(
          "character.update: patch has no keys; skipping character update.",
          { id },
        );
        return;
      }

      if (containsNul(patch)) {
        throw new Error("includes \\0.");
      }

      const encoded = characterPatch(id, patch);
      await this.db.transaction().execute(async (trx) => {
        if (!(await this.character.exists(id, trx))) {
          throw new Error(`Character not found: ${id}`);
        }

        await beginRevision(trx, "character:update");

        await trx
          .updateTable("character.characters")
          .set({ ...encoded.columns, updated_at: sql`now()` })
          .where("id", "=", id)
          .execute();

        // Delete all patched relations first so asset kinds can share position keys.
        for (const key of typedKeys(encoded.relations)) {
          const relation = CHARACTER_RELATIONS[key];
          let deletion = trx
            .deleteFrom(relation.table)
            .where(sql.ref("character_id"), "=", id);
          if ("discriminator" in relation) {
            deletion = deletion.where(
              sql.ref(relation.discriminator[0]),
              "=",
              relation.discriminator[1],
            );
          }
          await deletion.execute();
        }
        for (const key of typedKeys(encoded.relations)) {
          const relation = CHARACTER_RELATIONS[key];
          const rows = encoded.relations[key];
          if (!rows?.length) continue;
          let offset = 0;
          if (relation.table === "character.assets") {
            const remaining = await trx
              .selectFrom("character.assets")
              .select((eb) => eb.fn.max<number>("position").as("position"))
              .where("character_id", "=", id)
              .executeTakeFirstOrThrow();
            offset = (remaining.position ?? -1) + 1;
          }
          if (relation.table === "character.assets" && offset) {
            for (const row of rows) row.position += offset;
          }
          await insertBatched(trx, relation.table, rows);
        }
        if (encoded.attributes.length) {
          await trx
            .insertInto("character.attributes")
            .values(encoded.attributes)
            .onConflict((oc) =>
              oc
                .columns(["character_id", "key"])
                .doUpdateSet((eb) => ({ value: eb.ref("excluded.value") }))
                .where((eb) =>
                  eb(
                    eb.ref("character.attributes.value"),
                    "is distinct from",
                    eb.ref("excluded.value"),
                  ),
                ),
            )
            .execute();
        }
      });
      characterLog.debug("character.update done", {
        id,
        ms: Date.now() - startedAt,
      });
    },
    position: {
      max: async (): Promise<number> => {
        const startedAt = Date.now();
        characterLog.debug("character.position.max start");
        const query = this.db
          .selectFrom("character.characters")
          .select((eb) =>
            eb.fn.coalesce(eb.fn.max<number>("position"), eb.lit(-1)).as("max"),
          )
          .compile();
        const max = Number((await this.db.executeQuery(query)).rows[0].max);
        characterLog.debug("character.position.max done", {
          max,
          ms: Date.now() - startedAt,
        });
        return max;
      },
    },
  };

  /** Author notes operations */
  authorNote = {
    /**
     * Creates a handle without querying or checking existence
     */
    ref: (id: string): AuthorNote => {
      return new AuthorNote(
        id,
        () => this.authorNote.read(id),
        (patch) => this.authorNote.update(id, patch),
      );
    },

    /**
     * Checks existence and returns a handle; rejects with AuthorNoteError("missing")
     */
    load: async (id: string): Promise<AuthorNote> => {
      const startedAt = Date.now();
      authorNoteLog.debug("authorNote.load start", { id });
      const row = await this.db
        .selectFrom("system.global_author_notes")
        .select("id")
        .where("id", "=", id)
        .executeTakeFirst();

      if (!row) {
        throw new AuthorNoteError("missing", id);
      }

      authorNoteLog.debug("authorNote.load done", {
        id,
        ms: Date.now() - startedAt,
      });
      return this.authorNote.ref(id);
    },

    /**
     * Reads all note fields, including content
     */
    read: async (id: string): Promise<AuthorNoteFields> => {
      const startedAt = Date.now();
      authorNoteLog.debug("authorNote.read start", { id });
      const row = await this.db
        .selectFrom("system.global_author_notes")
        .select(["id", "name", "content", "updated_at"])
        .where("id", "=", id)
        .executeTakeFirst();

      if (!row) {
        throw new AuthorNoteError("missing", id);
      }

      const fields = authorNoteUtils.toAuthorNoteFields(row);
      authorNoteLog.debug("authorNote.read done", {
        id,
        name: fields.name,
        contentLength: fields.content?.length ?? 0,
        ms: Date.now() - startedAt,
      });
      return fields;
    },

    /**
     * Atomic patch; unspecified fields are preserved
     */
    update: async (id: string, patch: AuthorNoteUpdate): Promise<void> => {
      const startedAt = Date.now();
      authorNoteLog.debug("authorNote.update start", {
        id,
        patchKeys: Object.keys(patch),
        contentLength: patch.content?.length ?? null,
      });
      authorNoteUtils.assertMutableAuthorNoteId(id);
      if (!authorNoteUtils.validateUpdatePatch(patch)) {
        authorNoteLog.debug("authorNote.update skipped: empty patch", { id });
        return;
      }

      const contentHash =
        patch.content !== undefined
          ? await authorNoteUtils.computeContentHash(patch.content)
          : undefined;

      await this.db.transaction().execute(async (trx) => {
        await lockStorageRevision(trx);

        const existing = await trx
          .selectFrom("system.global_author_notes")
          .select("id")
          .where("id", "=", id)
          .executeTakeFirst();

        if (!existing) {
          throw new AuthorNoteError("missing", id);
        }

        await beginRevision(trx, "authorNote:update");

        const updates: {
          name?: string;
          content?: string;
          content_hash?: string;
          updated_at: number;
        } = {
          updated_at: Date.now(),
        };
        if (patch.name !== undefined) updates.name = patch.name;
        if (patch.content !== undefined && contentHash !== undefined) {
          updates.content = patch.content;
          updates.content_hash = contentHash;
        }

        await trx
          .updateTable("system.global_author_notes")
          .set(updates)
          .where("id", "=", id)
          .execute();
      });
      authorNoteLog.debug("authorNote.update done", {
        id,
        ms: Date.now() - startedAt,
      });
    },

    /**
     * Creates a new author note
     */
    create: async (name: string, content = ""): Promise<AuthorNote> => {
      const startedAt = Date.now();
      authorNoteLog.debug("authorNote.create start", {
        name,
        contentLength: content?.length ?? 0,
      });
      authorNoteUtils.validateCreateInput(name, content);

      const id = randomUUID();
      const contentHash = await authorNoteUtils.computeContentHash(content);
      const updatedAt = Date.now();

      await this.db.transaction().execute(async (trx) => {
        await lockStorageRevision(trx);
        await beginRevision(trx, "authorNote:create");

        await trx
          .insertInto("system.global_author_notes")
          .values({
            id,
            name,
            content,
            content_hash: contentHash,
            updated_at: updatedAt,
          })
          .execute();
      });

      authorNoteLog.debug("authorNote.create done", {
        id,
        ms: Date.now() - startedAt,
      });
      return this.authorNote.ref(id);
    },

    /**
     * Deletes author note by ID
     */
    delete: async (id: string): Promise<void> => {
      const startedAt = Date.now();
      authorNoteLog.debug("authorNote.delete start", { id });
      authorNoteUtils.assertMutableAuthorNoteId(id);

      await this.db.transaction().execute(async (trx) => {
        await lockStorageRevision(trx);

        const existing = await trx
          .selectFrom("system.global_author_notes")
          .select("id")
          .where("id", "=", id)
          .executeTakeFirst();

        if (!existing) {
          throw new AuthorNoteError("missing", id);
        }

        await beginRevision(trx, "authorNote:delete");

        await trx
          .deleteFrom("system.global_author_notes")
          .where("id", "=", id)
          .execute();
      });
      authorNoteLog.debug("authorNote.delete done", {
        id,
        ms: Date.now() - startedAt,
      });
    },

    /**
     * Total number of author notes
     */
    count: async (): Promise<number> => {
      const startedAt = Date.now();
      authorNoteLog.debug("authorNote.count start");
      const result = await this.db
        .selectFrom("system.global_author_notes")
        .select((eb) => eb.fn.countAll<string>().as("count"))
        .executeTakeFirstOrThrow();
      const count = Number(result.count);
      authorNoteLog.debug("authorNote.count done", {
        count,
        ms: Date.now() - startedAt,
      });
      return count;
    },

    /**
     * Bounded range ordered by name then ID; never loads content
     */
    list: async <K extends "name" | "updatedAt" = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<Array<Pick<AuthorNoteFields, K> & { id: string }>> => {
      const startedAt = Date.now();
      authorNoteLog.debug("authorNote.list start", {
        offset: options.offset,
        limit: options.limit,
        keys,
      });
      const { offset, limit } = authorNoteUtils.validateListPagination(options);
      const selection = authorNoteUtils.validateListKeys(keys);
      if (limit === 0) {
        authorNoteLog.debug("authorNote.list done", {
          count: 0,
          ms: Date.now() - startedAt,
        });
        return [];
      }

      const columns: ("id" | "name" | "updated_at")[] = ["id"];
      if (selection.includeName) columns.push("name");
      if (selection.includeUpdatedAt) columns.push("updated_at");

      const rows = await this.db
        .selectFrom("system.global_author_notes")
        .select(columns)
        .orderBy("name", "asc")
        .orderBy("id", "asc")
        .offset(offset)
        .limit(limit)
        .execute();

      const items = rows.map((row) =>
        authorNoteUtils.toAuthorNoteListItem<K>(row, selection),
      );
      authorNoteLog.debug("authorNote.list done", {
        count: items.length,
        ms: Date.now() - startedAt,
      });
      return items;
    },

    scriptWrite: {
      /**
       * Get script write permission for author notes
       */
      get: async (): Promise<boolean> => {
        const startedAt = Date.now();
        authorNoteLog.debug("authorNote.scriptWrite.get start");
        const row = await this.db
          .selectFrom("system.global_author_note_settings")
          .select("allow_script_write")
          .where("singleton", "=", 1)
          .executeTakeFirst();
        const allowed = row?.allow_script_write === true;
        authorNoteLog.debug("authorNote.scriptWrite.get done", {
          allowed,
          ms: Date.now() - startedAt,
        });
        return allowed;
      },

      /**
       * Set script write permission for author notes
       */
      set: async (enabled: boolean): Promise<void> => {
        const startedAt = Date.now();
        authorNoteLog.debug("authorNote.scriptWrite.set start", { enabled });
        if (typeof enabled !== "boolean") {
          throw new PostgresPayloadError("enabled must be a boolean");
        }

        const updatedAt = Date.now();
        await this.db.transaction().execute(async (trx) => {
          await lockStorageRevision(trx);
          await beginRevision(trx, "authorNote:scriptWrite");

          await trx
            .insertInto("system.global_author_note_settings")
            .values({
              singleton: 1,
              allow_script_write: enabled,
              updated_at: updatedAt,
            })
            .onConflict((oc) =>
              oc.column("singleton").doUpdateSet({
                allow_script_write: enabled,
                updated_at: updatedAt,
              }),
            )
            .execute();
        });
        authorNoteLog.debug("authorNote.scriptWrite.set done", {
          enabled,
          ms: Date.now() - startedAt,
        });
      },
    },
  };

  /** User personas operations */
  persona = {
    /**
     * Creates a handle without querying or checking existence
     */
    ref: (id: string): Persona => {
      return new Persona(
        id,
        () => this.persona.read(id),
        (patch) => this.persona.update(id, patch),
      );
    },

    /**
     * Checks existence; rejects if missing
     */
    load: async (id: string): Promise<Persona> => {
      const startedAt = Date.now();
      personaLog.debug("persona.load start", { id });
      await settingUtils.assertPersonaExists(this.db, id);
      personaLog.debug("persona.load done", { id, ms: Date.now() - startedAt });
      return this.persona.ref(id);
    },

    /**
     * Read all fields of a persona
     */
    read: async (id: string): Promise<PersonaFields> => {
      const startedAt = Date.now();
      personaLog.debug("persona.read start", { id });
      const fields = await settingUtils.readPersona(this.db, id);
      personaLog.debug("persona.read done", {
        id,
        ms: Date.now() - startedAt,
      });
      return fields;
    },

    /**
     * Update persona fields
     */
    update: async (id: string, patch: PersonaUpdate): Promise<void> => {
      const startedAt = Date.now();
      personaLog.debug("persona.update start", {
        id,
        patchKeys: Object.keys(patch),
      });
      await settingUtils.updatePersona(
        this.db,
        id,
        patch,
        this.setCurrentRevision,
      );
      personaLog.debug("persona.update done", {
        id,
        ms: Date.now() - startedAt,
      });
    },

    /**
     * Create a new persona
     */
    create: async (name: string): Promise<Persona> => {
      const startedAt = Date.now();
      personaLog.debug("persona.create start", { name });
      const id = await settingUtils.createPersona(
        this.db,
        name,
        this.setCurrentRevision,
      );
      personaLog.debug("persona.create done", {
        id,
        ms: Date.now() - startedAt,
      });
      return this.persona.ref(id);
    },

    /**
     * Delete a persona
     */
    delete: async (id: string): Promise<void> => {
      const startedAt = Date.now();
      personaLog.debug("persona.delete start", { id });
      await settingUtils.deletePersona(this.db, id, this.setCurrentRevision);
      personaLog.debug("persona.delete done", {
        id,
        ms: Date.now() - startedAt,
      });
    },

    /**
     * Count total personas
     */
    count: async (): Promise<number> => {
      const startedAt = Date.now();
      personaLog.debug("persona.count start");
      const count = await settingUtils.countPersonas(this.db);
      personaLog.debug("persona.count done", {
        count,
        ms: Date.now() - startedAt,
      });
      return count;
    },

    /**
     * Ordered by position then ID; no icon or embedded module is read unless requested
     */
    list: async <K extends keyof PersonaFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<
      Array<Pick<PersonaFields, K> & { id: string; position: number }>
    > => {
      const startedAt = Date.now();
      personaLog.debug("persona.list start", {
        offset: options.offset,
        limit: options.limit,
        keys,
      });
      const items = await settingUtils.listPersonas(this.db, options, keys);
      personaLog.debug("persona.list done", {
        count: items.length,
        ms: Date.now() - startedAt,
      });
      return items;
    },

    /**
     * Move persona to new position
     */
    move: async (id: string, position: number): Promise<void> => {
      const startedAt = Date.now();
      personaLog.debug("persona.move start", { id, position });
      await settingUtils.movePersona(
        this.db,
        id,
        position,
        this.setCurrentRevision,
      );
      personaLog.debug("persona.move done", {
        id,
        position,
        ms: Date.now() - startedAt,
      });
    },

    active: {
      /**
       * Get currently selected active persona
       */
      get: async (): Promise<Persona | null> => {
        const startedAt = Date.now();
        personaLog.debug("persona.active.get start");
        const activeId = await settingUtils.getActivePersonaId(this.db);
        personaLog.debug("persona.active.get done", {
          id: activeId ?? null,
          ms: Date.now() - startedAt,
        });
        return activeId ? this.persona.ref(activeId) : null;
      },

      /**
       * Set currently selected active persona
       */
      set: async (id: string): Promise<void> => {
        const startedAt = Date.now();
        personaLog.debug("persona.active.set start", { id });
        await settingUtils.setActivePersonaId(
          this.db,
          id,
          this.setCurrentRevision,
        );
        personaLog.debug("persona.active.set done", {
          id,
          ms: Date.now() - startedAt,
        });
      },
    },
  };

  private selectPresets(plan: presetUtils.PresetReadPlan) {
    let query = this.db
      .selectFrom("system.bot_presets as bp")
      .select("bp.preset_id")
      .$castTo<presetUtils.PresetQueryRow>();

    if (plan.includePosition) {
      query = query.select("bp.position").$castTo<presetUtils.PresetQueryRow>();
    }
    if (plan.includeName) {
      query = query
        .select([
          "bp.name",
          sql<unknown>`CASE WHEN bp.name = '' AND bp.data ? 'name' THEN bp.data -> 'name' END`.as(
            "__name_data",
          ),
        ])
        .$castTo<presetUtils.PresetQueryRow>();
    }
    if (plan.includeImage) {
      query = query
        .select([
          "bp.image",
          sql<unknown>`CASE WHEN bp.image = '' AND bp.data ? 'image' THEN bp.data -> 'image' END`.as(
            "__image_data",
          ),
        ])
        .$castTo<presetUtils.PresetQueryRow>();
    }
    if (plan.includeApiType) {
      query = query
        .select([
          "bp.api_type",
          sql<unknown>`CASE WHEN bp.api_type = '' AND bp.data ? 'apiType' THEN bp.data -> 'apiType' END`.as(
            "__api_type_data",
          ),
        ])
        .$castTo<presetUtils.PresetQueryRow>();
    }
    if (plan.includeAiModel) {
      query = query
        .select([
          "bp.ai_model",
          sql<unknown>`CASE WHEN bp.ai_model = '' AND bp.data ? 'aiModel' THEN bp.data -> 'aiModel' END`.as(
            "__ai_model_data",
          ),
        ])
        .$castTo<presetUtils.PresetQueryRow>();
    }
    if (plan.jsonKeys.length > 0) {
      query = query
        .select(
          sql<Record<string, unknown>>`(
            SELECT coalesce(jsonb_object_agg(k, bp.data -> k), '{}'::jsonb)
            FROM unnest(${plan.jsonKeys}::text[]) AS k
            WHERE bp.data ? k
          )`.as("__data"),
        )
        .$castTo<presetUtils.PresetQueryRow>();
    }

    return query;
  }

  /** Bot preset configuration operations */
  preset = {
    /**
     * Creates a handle without querying or checking existence
     */
    ref: (id: string): Preset => {
      return new Preset(
        id,
        (...keys) => this.preset.read(id, ...keys),
        (patch) => this.preset.update(id, patch),
      );
    },

    /**
     * Checks existence; rejects if missing
     */
    load: async (id: string): Promise<Preset> => {
      const startedAt = Date.now();
      presetLog.debug("preset.load start", { id });
      const row = await this.db
        .selectFrom("system.bot_presets")
        .select("preset_id")
        .where("preset_id", "=", id)
        .executeTakeFirst();

      if (!row) {
        throw new Error(`Preset not found: ${id}`);
      }

      presetLog.debug("preset.load done", { id, ms: Date.now() - startedAt });
      return this.preset.ref(id);
    },

    /**
     * Reads only requested fields, excluding unrelated prompts and model settings
     */
    read: async <K extends keyof PresetFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<PresetFields, K>> => {
      const startedAt = Date.now();
      presetLog.debug("preset.read start", { id, keys });
      // const uniqueKeys = presetUtils.validateReadKeys(keys);
      if (keys.length === 0) {
        throw new PostgresPayloadError("At least one preset field is required");
      }
      const plan = presetUtils.planPresetRead(keys, false);

      const row = await this.selectPresets(plan)
        .where("bp.preset_id", "=", id)
        .executeTakeFirst();

      if (!row) {
        throw new Error(`Preset not found: ${id}`);
      }

      const fields = presetUtils.decodePresetRow(row, keys);
      presetLog.debug("preset.read done", {
        id,
        ms: Date.now() - startedAt,
      });
      return fields;
    },

    /**
     * Update preset fields
     */
    update: async (id: string, patch: PresetUpdate): Promise<void> => {
      const startedAt = Date.now();
      presetLog.debug("preset.update start", {
        id,
        patchKeys: Object.keys(patch),
      });
      const parsed = presetUtils.parseUpdatePatch(patch);
      if (parsed.setEntries.length === 0 && parsed.clearedKeys.length === 0) {
        presetLog.debug("preset.update skipped: empty patch", { id });
        return;
      }

      await this.db.transaction().execute(async (trx) => {
        await lockStorageRevision(trx);

        const existing = await trx
          .selectFrom("system.bot_presets")
          .select(["preset_id", "data"])
          .where("preset_id", "=", id)
          .forUpdate()
          .executeTakeFirst();

        if (!existing) {
          throw new Error(`Preset not found: ${id}`);
        }

        const next = presetUtils.applyPresetPatch(existing.data, parsed);

        await beginRevision(trx, "preset:update");

        await trx
          .updateTable("system.bot_presets")
          .set({
            ...next.columnUpdates,
            data: next.serializedData,
            content_hash: next.contentHash,
            updated_at: sql`now()`,
          })
          .where("preset_id", "=", id)
          .execute();
      });
      presetLog.debug("preset.update done", {
        id,
        ms: Date.now() - startedAt,
      });
    },

    /**
     * Create new preset
     */
    create: async (name: string): Promise<Preset> => {
      const startedAt = Date.now();
      presetLog.debug("preset.create start", { name });
      presetUtils.validateCreateName(name);

      const id = randomUUID();
      const record = presetUtils.buildInitialPresetRecord(name);

      await this.db.transaction().execute(async (trx) => {
        await lockStorageRevision(trx);

        const maxRow = await trx
          .selectFrom("system.bot_presets")
          .select((eb) => eb.fn.max<number>("position").as("maxPosition"))
          .executeTakeFirstOrThrow();
        const nextPosition = (maxRow.maxPosition ?? -1) + 1;

        await beginRevision(trx, "preset:create");

        await trx
          .insertInto("system.bot_presets")
          .values({
            preset_id: id,
            position: nextPosition,
            name: record.nameColumn,
            image: record.imageColumn,
            api_type: record.apiTypeColumn,
            ai_model: record.aiModelColumn,
            data: record.serializedData,
            content_hash: record.contentHash,
            updated_at: sql`now()`,
          })
          .execute();
      });

      presetLog.debug("preset.create done", {
        id,
        ms: Date.now() - startedAt,
      });
      return this.preset.ref(id);
    },

    /**
     * Delete preset
     */
    delete: async (id: string): Promise<void> => {
      const startedAt = Date.now();
      presetLog.debug("preset.delete start", { id });
      await this.db.transaction().execute(async (trx) => {
        await lockStorageRevision(trx);

        const existing = await trx
          .selectFrom("system.bot_presets")
          .select("position")
          .where("preset_id", "=", id)
          .executeTakeFirst();

        if (!existing) {
          throw new Error(`Preset not found: ${id}`);
        }

        const maxRow = await trx
          .selectFrom("system.bot_presets")
          .select((eb) => eb.fn.max<number>("position").as("maxPosition"))
          .executeTakeFirstOrThrow();
        const maxPosition = maxRow.maxPosition ?? existing.position;

        await beginRevision(trx, "preset:delete");

        await trx
          .deleteFrom("system.bot_presets")
          .where("preset_id", "=", id)
          .execute();

        if (existing.position < maxPosition) {
          const offset = maxPosition + 1;
          await trx
            .updateTable("system.bot_presets")
            .set((eb) => ({
              position: eb("position", "+", offset),
            }))
            .where("position", ">", existing.position)
            .execute();

          await trx
            .updateTable("system.bot_presets")
            .set((eb) => ({
              position: eb("position", "-", offset + 1),
            }))
            .where("position", ">", existing.position + offset)
            .execute();
        }

        const activeId = await presetUtils.readActivePresetId(trx);
        if (activeId === id) {
          await presetUtils.clearActivePresetId(trx);
        }
      });
      presetLog.debug("preset.delete done", {
        id,
        ms: Date.now() - startedAt,
      });
    },

    /**
     * Count total presets
     */
    count: async (): Promise<number> => {
      const startedAt = Date.now();
      presetLog.debug("preset.count start");
      const result = await this.db
        .selectFrom("system.bot_presets")
        .select((eb) => eb.fn.countAll<string>().as("count"))
        .executeTakeFirstOrThrow();
      const count = Number(result.count);
      presetLog.debug("preset.count done", {
        count,
        ms: Date.now() - startedAt,
      });
      return count;
    },

    /**
     * Ordered by position then ID; always includes identity and ordering
     */
    list: async <K extends keyof PresetFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<
      Array<Pick<PresetFields, K> & { id: string; position: number }>
    > => {
      const startedAt = Date.now();
      presetLog.debug("preset.list start", {
        offset: options.offset,
        limit: options.limit,
        keys,
      });
      const { offset, limit } = presetUtils.validateListPagination(options);
      const uniqueKeys = presetUtils.validateListKeys(keys);
      if (limit === 0) {
        presetLog.debug("preset.list done", {
          count: 0,
          ms: Date.now() - startedAt,
        });
        return [];
      }

      const plan = presetUtils.planPresetRead(uniqueKeys, true);
      const rows = await this.selectPresets(plan)
        .orderBy("bp.position", "asc")
        .orderBy("bp.preset_id", "asc")
        .offset(offset)
        .limit(limit)
        .execute();

      const items = rows.map((row) =>
        presetUtils.decodePresetListRow(row, uniqueKeys),
      );
      presetLog.debug("preset.list done", {
        count: items.length,
        ms: Date.now() - startedAt,
      });
      return items;
    },

    /**
     * Move preset to new position
     */
    move: async (id: string, position: number): Promise<void> => {
      presetUtils.validateMovePosition(position);
      const startedAt = Date.now();
      presetLog.debug("preset.move start", { id, position });

      await this.db.transaction().execute(async (trx) => {
        await lockStorageRevision(trx);

        const current = await trx
          .selectFrom("system.bot_presets")
          .select("position")
          .where("preset_id", "=", id)
          .executeTakeFirst();

        if (!current) {
          throw new Error(`Preset not found: ${id}`);
        }

        const maxRow = await trx
          .selectFrom("system.bot_presets")
          .select((eb) => eb.fn.max<number>("position").as("maxPosition"))
          .executeTakeFirstOrThrow();
        const maxPosition = maxRow.maxPosition ?? -1;

        if (position > maxPosition) {
          throw new PostgresPayloadError(
            `Invalid position: must not exceed ${maxPosition}`,
          );
        }
        if (position === current.position) {
          return;
        }

        await beginRevision(trx, "preset:move");

        const minAffected = Math.min(current.position, position);
        const maxAffected = Math.max(current.position, position);
        const offset = maxPosition + 1;
        const shift = position < current.position ? 1 : -1;

        await trx
          .updateTable("system.bot_presets")
          .set((eb) => ({
            position: eb("position", "+", offset),
          }))
          .where("position", ">=", minAffected)
          .where("position", "<=", maxAffected)
          .execute();

        await trx
          .updateTable("system.bot_presets")
          .set((eb) => ({
            position: eb
              .case()
              .when("preset_id", "=", id)
              .then(position)
              .else(eb("position", "-", offset - shift))
              .end(),
          }))
          .where("position", ">=", minAffected + offset)
          .where("position", "<=", maxAffected + offset)
          .execute();
      });
      presetLog.debug("preset.move done", {
        id,
        position,
        ms: Date.now() - startedAt,
      });
    },

    active: {
      /**
       * Get active preset
       */
      get: async (): Promise<Preset | null> => {
        const startedAt = Date.now();
        presetLog.debug("preset.active.get start");
        const activeId = await presetUtils.readActivePresetId(this.db);
        if (activeId === null) {
          presetLog.debug("preset.active.get done", {
            id: null,
            ms: Date.now() - startedAt,
          });
          return null;
        }

        const row = await this.db
          .selectFrom("system.bot_presets")
          .select("preset_id")
          .where("preset_id", "=", activeId)
          .executeTakeFirst();

        presetLog.debug("preset.active.get done", {
          id: row?.preset_id ?? null,
          ms: Date.now() - startedAt,
        });
        return row ? this.preset.ref(row.preset_id) : null;
      },

      /**
       * Set active preset
       */
      set: async (id: string): Promise<void> => {
        const startedAt = Date.now();
        presetLog.debug("preset.active.set start", { id });
        await this.db.transaction().execute(async (trx) => {
          await lockStorageRevision(trx);

          const existing = await trx
            .selectFrom("system.bot_presets")
            .select("preset_id")
            .where("preset_id", "=", id)
            .executeTakeFirst();

          if (!existing) {
            throw new Error(`Preset not found: ${id}`);
          }

          await beginRevision(trx, "preset:active");
          await presetUtils.writeActivePresetId(trx, id);
        });
        presetLog.debug("preset.active.set done", {
          id,
          ms: Date.now() - startedAt,
        });
      },
    },
  };

  /** Global lorebooks operations */
  lorebook = {
    /**
     * Count total global lorebooks
     */
    count: async (): Promise<number> => {
      const startedAt = Date.now();
      lorebookLog.debug("lorebook.count start");
      const count = await settingUtils.countLorebooks(this.db);
      lorebookLog.debug("lorebook.count done", {
        count,
        ms: Date.now() - startedAt,
      });
      return count;
    },

    /**
     * Book names only; entries remain unloaded. Ordered by position
     */
    list: async (options: {
      offset: number;
      limit: number;
    }): Promise<Array<Pick<LorebookFields, "position" | "name">>> => {
      const startedAt = Date.now();
      lorebookLog.debug("lorebook.list start", {
        offset: options.offset,
        limit: options.limit,
      });
      const books = await settingUtils.listLorebooks(this.db, options);
      lorebookLog.debug("lorebook.list done", {
        count: books.length,
        ms: Date.now() - startedAt,
      });
      return books;
    },

    /**
     * Read full lorebook by position
     */
    read: async (position: number): Promise<LorebookFields> => {
      const startedAt = Date.now();
      lorebookLog.debug("lorebook.read start", { position });
      const fields = await settingUtils.readLorebook(this.db, position);
      lorebookLog.debug("lorebook.read done", {
        position,
        ms: Date.now() - startedAt,
      });
      return fields;
    },

    /**
     * Update lorebook by position
     */
    update: async (position: number, patch: LorebookUpdate): Promise<void> => {
      const startedAt = Date.now();
      lorebookLog.debug("lorebook.update start", {
        position,
        patchKeys: Object.keys(patch),
      });
      await settingUtils.updateLorebook(
        this.db,
        position,
        patch,
        this.setCurrentRevision,
      );
      lorebookLog.debug("lorebook.update done", {
        position,
        ms: Date.now() - startedAt,
      });
    },

    /**
     * Appends an empty book and returns its position
     */
    create: async (name: string): Promise<number> => {
      const startedAt = Date.now();
      lorebookLog.debug("lorebook.create start", { name });
      const position = await settingUtils.createLorebook(
        this.db,
        name,
        this.setCurrentRevision,
      );
      lorebookLog.debug("lorebook.create done", {
        position,
        ms: Date.now() - startedAt,
      });
      return position;
    },

    /**
     * Delete lorebook at position
     */
    delete: async (position: number): Promise<void> => {
      const startedAt = Date.now();
      lorebookLog.debug("lorebook.delete start", { position });
      await settingUtils.deleteLorebook(
        this.db,
        position,
        this.setCurrentRevision,
      );
      lorebookLog.debug("lorebook.delete done", {
        position,
        ms: Date.now() - startedAt,
      });
    },

    /**
     * Move lorebook from one position to another
     */
    move: async (position: number, to: number): Promise<void> => {
      const startedAt = Date.now();
      lorebookLog.debug("lorebook.move start", { position, to });
      await settingUtils.moveLorebook(
        this.db,
        position,
        to,
        this.setCurrentRevision,
      );
      lorebookLog.debug("lorebook.move done", {
        position,
        to,
        ms: Date.now() - startedAt,
      });
    },
  };

  /** Custom modules operations */
  module = {
    /**
     * Creates a handle without querying or checking existence
     */
    ref: (id: string): Module => {
      return new Module(
        id,
        () => this.module.read(id),
        (patch) => this.module.update(id, patch),
      );
    },

    /**
     * Checks existence; rejects if missing
     */
    load: async (id: string): Promise<Module> => {
      const startedAt = Date.now();
      moduleLog.debug("module.load start", { id });
      await moduleUtils.assertModuleExists(this.db, id);
      moduleLog.debug("module.load done", { id, ms: Date.now() - startedAt });
      return this.module.ref(id);
    },

    /**
     * Read full module fields
     */
    read: async (id: string): Promise<ModuleFields> => {
      const startedAt = Date.now();
      moduleLog.debug("module.read start", { id });
      const fields = await moduleUtils.readModule(this.db, id);
      moduleLog.debug("module.read done", {
        id,
        ms: Date.now() - startedAt,
      });
      return fields;
    },

    /**
     * Update module
     */
    update: async (id: string, patch: ModuleUpdate): Promise<void> => {
      const startedAt = Date.now();
      moduleLog.debug("module.update start", {
        id,
        patchKeys: Object.keys(patch),
      });
      await moduleUtils.updateModule(
        this.db,
        id,
        patch,
        this.setCurrentRevision,
      );
      moduleLog.debug("module.update done", {
        id,
        ms: Date.now() - startedAt,
      });
    },

    /**
     * Create module
     */
    create: async (name: string): Promise<Module> => {
      const startedAt = Date.now();
      moduleLog.debug("module.create start", { name });
      const id = await moduleUtils.createModule(
        this.db,
        name,
        this.setCurrentRevision,
      );
      moduleLog.debug("module.create done", {
        id,
        ms: Date.now() - startedAt,
      });
      return this.module.ref(id);
    },

    /**
     * Delete module
     */
    delete: async (id: string): Promise<void> => {
      const startedAt = Date.now();
      moduleLog.debug("module.delete start", { id });
      await moduleUtils.deleteModule(this.db, id, this.setCurrentRevision);
      moduleLog.debug("module.delete done", {
        id,
        ms: Date.now() - startedAt,
      });
    },

    /**
     * Count total modules
     */
    count: async (): Promise<number> => {
      const startedAt = Date.now();
      moduleLog.debug("module.count start");
      const count = await moduleUtils.countModules(this.db);
      moduleLog.debug("module.count done", {
        count,
        ms: Date.now() - startedAt,
      });
      return count;
    },

    /**
     * Ordered by position then ID; scripts, lore and assets are read only if requested
     */
    list: async <K extends keyof ModuleFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<
      Array<Pick<ModuleFields, K> & { id: string; position: number }>
    > => {
      const startedAt = Date.now();
      moduleLog.debug("module.list start", {
        offset: options.offset,
        limit: options.limit,
        keys,
      });
      const items = await moduleUtils.listModules(this.db, options, keys);
      moduleLog.debug("module.list done", {
        count: items.length,
        ms: Date.now() - startedAt,
      });
      return items;
    },

    /**
     * Move module to new position
     */
    move: async (id: string, position: number): Promise<void> => {
      const startedAt = Date.now();
      moduleLog.debug("module.move start", { id, position });
      await moduleUtils.moveModule(
        this.db,
        id,
        position,
        this.setCurrentRevision,
      );
      moduleLog.debug("module.move done", {
        id,
        position,
        ms: Date.now() - startedAt,
      });
    },
  };

  /** Typed view of prompt settings */
  prompt = {
    /**
     * Read root prompt settings
     */
    read: async (): Promise<PromptFields> => {
      const startedAt = Date.now();
      promptLog.debug("prompt.read start");
      const fields = await settingUtils.readPromptSettings(this.db);
      promptLog.debug("prompt.read done", { ms: Date.now() - startedAt });
      return fields;
    },

    /**
     * Update root prompt settings
     */
    update: async (patch: PromptUpdate): Promise<void> => {
      const startedAt = Date.now();
      promptLog.debug("prompt.update start", {
        patchKeys: Object.keys(patch),
      });
      await settingUtils.updatePromptSettings(
        this.db,
        patch,
        this.setCurrentRevision,
      );
      promptLog.debug("prompt.update done", { ms: Date.now() - startedAt });
    },
  };

  /** Global regex rules and scripts */
  script = {
    /**
     * Count total global scripts
     */
    count: async (): Promise<number> => {
      const startedAt = Date.now();
      scriptLog.debug("script.count start");
      const count = await settingUtils.countScripts(this.db);
      scriptLog.debug("script.count done", {
        count,
        ms: Date.now() - startedAt,
      });
      return count;
    },

    /**
     * Ordered by position; rule input/output text is loaded only through read()
     */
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
      const startedAt = Date.now();
      scriptLog.debug("script.list start", {
        offset: options.offset,
        limit: options.limit,
      });
      const scripts = await settingUtils.listScripts(this.db, options);
      scriptLog.debug("script.list done", {
        count: scripts.length,
        ms: Date.now() - startedAt,
      });
      return scripts;
    },

    /**
     * Read custom script by position
     */
    read: async (position: number): Promise<customscript> => {
      const startedAt = Date.now();
      scriptLog.debug("script.read start", { position });
      const script = await settingUtils.readScript(this.db, position);
      scriptLog.debug("script.read done", {
        position,
        ms: Date.now() - startedAt,
      });
      return script;
    },

    /**
     * Update custom script at position
     */
    update: async (
      position: number,
      patch: Partial<customscript>,
    ): Promise<void> => {
      const startedAt = Date.now();
      scriptLog.debug("script.update start", {
        position,
        patchKeys: Object.keys(patch),
      });
      await settingUtils.updateScript(
        this.db,
        position,
        patch,
        this.setCurrentRevision,
      );
      scriptLog.debug("script.update done", {
        position,
        ms: Date.now() - startedAt,
      });
    },

    /**
     * Appends when position is omitted and returns the inserted position
     */
    create: async (value: customscript, position?: number): Promise<number> => {
      const startedAt = Date.now();
      scriptLog.debug("script.create start", {
        position: position ?? null,
        valueKeys: Object.keys(value),
      });
      const created = await settingUtils.createScript(
        this.db,
        value,
        position,
        this.setCurrentRevision,
      );
      scriptLog.debug("script.create done", {
        position: created,
        ms: Date.now() - startedAt,
      });
      return created;
    },

    /**
     * Delete script at position
     */
    delete: async (position: number): Promise<void> => {
      const startedAt = Date.now();
      scriptLog.debug("script.delete start", { position });
      await settingUtils.deleteScript(
        this.db,
        position,
        this.setCurrentRevision,
      );
      scriptLog.debug("script.delete done", {
        position,
        ms: Date.now() - startedAt,
      });
    },

    /**
     * Move script from one position to another
     */
    move: async (position: number, to: number): Promise<void> => {
      const startedAt = Date.now();
      scriptLog.debug("script.move start", { position, to });
      await settingUtils.moveScript(
        this.db,
        position,
        to,
        this.setCurrentRevision,
      );
      scriptLog.debug("script.move done", {
        position,
        to,
        ms: Date.now() - startedAt,
      });
    },
  };

  /** Arbitrary plugin-owned values */
  pluginCustomStorage = {
    /**
     * Total number of plugin custom storage keys
     */
    count: async (): Promise<number> => {
      const startedAt = Date.now();
      pluginStorageLog.debug("pluginCustomStorage.count start");
      const count = await pluginUtils.countPluginCustomStorage(this.db);
      pluginStorageLog.debug("pluginCustomStorage.count done", {
        count,
        ms: Date.now() - startedAt,
      });
      return count;
    },

    /**
     * Keys only, ordered lexically
     */
    keys: async (options: {
      offset: number;
      limit: number;
    }): Promise<string[]> => {
      const startedAt = Date.now();
      pluginStorageLog.debug("pluginCustomStorage.keys start", {
        offset: options.offset,
        limit: options.limit,
      });
      const keys = await pluginUtils.listPluginCustomStorageKeys(
        this.db,
        options,
      );
      pluginStorageLog.debug("pluginCustomStorage.keys done", {
        count: keys.length,
        ms: Date.now() - startedAt,
      });
      return keys;
    },

    /**
     * Missing keys return undefined
     */
    get: async (key: string): Promise<PluginStorageValue> => {
      const startedAt = Date.now();
      pluginStorageLog.debug("pluginCustomStorage.get start", { key });
      const value = await pluginUtils.getPluginCustomStorageValue(this.db, key);
      pluginStorageLog.debug("pluginCustomStorage.get done", {
        key,
        found: value !== undefined,
        ms: Date.now() - startedAt,
      });
      return value;
    },

    /**
     * Set plugin custom storage value
     */
    set: async (key: string, value: PluginStorageValue): Promise<void> => {
      const startedAt = Date.now();
      pluginStorageLog.debug("pluginCustomStorage.set start", { key });
      await pluginUtils.setPluginCustomStorageValue(
        this.db,
        key,
        value,
        this.setCurrentRevision,
      );
      pluginStorageLog.debug("pluginCustomStorage.set done", {
        key,
        ms: Date.now() - startedAt,
      });
    },

    /**
     * Missing keys are a no-op
     */
    delete: async (key: string): Promise<void> => {
      const startedAt = Date.now();
      pluginStorageLog.debug("pluginCustomStorage.delete start", { key });
      await pluginUtils.deletePluginCustomStorageValue(
        this.db,
        key,
        this.setCurrentRevision,
      );
      pluginStorageLog.debug("pluginCustomStorage.delete done", {
        key,
        ms: Date.now() - startedAt,
      });
    },

    /**
     * Clear all plugin custom storage entries
     */
    clear: async (): Promise<void> => {
      const startedAt = Date.now();
      pluginStorageLog.debug("pluginCustomStorage.clear start");
      await pluginUtils.clearPluginCustomStorage(
        this.db,
        this.setCurrentRevision,
      );
      pluginStorageLog.debug("pluginCustomStorage.clear done", {
        ms: Date.now() - startedAt,
      });
    },
  };

  /** Root setting values */
  setting = {
    /**
     * Missing keys return undefined
     */
    get: async <K extends keyof SettingFields>(
      key: K,
    ): Promise<SettingFields[K] | undefined> => {
      const startedAt = Date.now();
      settingLog.debug("setting.get: ", { key });
      const value = await settingUtils.readSettingInTrx(this.db, key);
      if (value === undefined) {
        settingLog.error("settings.get: value is undefined.");
      }
      return value;
    },

    set: async <K extends keyof SettingFields>(
      key: K,
      value: SettingFields[K],
    ): Promise<void> => {
      const startedAt = Date.now();
      settingLog.debug("setting.set start", { key });
      await settingUtils.setSetting(
        this.db,
        key,
        value,
        this.setCurrentRevision,
      );
      settingLog.debug("setting.set done", { key, ms: Date.now() - startedAt });
    },

    delete: async <K extends keyof SettingFields>(key: K): Promise<void> => {
      const startedAt = Date.now();
      settingLog.debug("setting.delete start", { key });
      await settingUtils.deleteSetting(this.db, key, this.setCurrentRevision);
      settingLog.debug("setting.delete done", {
        key,
        ms: Date.now() - startedAt,
      });
    },

    keys: async (): Promise<Array<keyof SettingFields>> => {
      const startedAt = Date.now();
      settingLog.debug("setting.keys start");
      const keys = await settingUtils.listSettingKeys(this.db);
      settingLog.debug("setting.keys done", {
        count: keys.length,
        ms: Date.now() - startedAt,
      });
      return keys;
    },

    getMany: async <K extends keyof SettingFields>(
      keys: readonly K[],
    ): Promise<Partial<Pick<SettingFields, K>>> => {
      const startedAt = Date.now();
      settingLog.debug("setting.getMany start", { count: keys.length });
      const values = await settingUtils.readSettingsManyInTrx(this.db, keys);
      settingLog.debug("setting.getMany done", {
        found: Object.keys(values).length,
        ms: Date.now() - startedAt,
      });
      return values;
    },
  };

  /** Cold storage archive operations */
  coldStorage = {
    /**
     * Total number of cold storage archives
     */
    count: async (): Promise<number> => {
      const startedAt = Date.now();
      coldStorageLog.debug("coldStorage.count start");
      const count = await coldStorageUtils.countColdStorage(this.db);
      coldStorageLog.debug("coldStorage.count done", {
        count,
        ms: Date.now() - startedAt,
      });
      return count;
    },

    /**
     * Keys only, ordered lexically
     */
    keys: async (options: {
      offset: number;
      limit: number;
    }): Promise<string[]> => {
      const startedAt = Date.now();
      coldStorageLog.debug("coldStorage.keys start", {
        offset: options.offset,
        limit: options.limit,
      });
      const keys = await coldStorageUtils.listColdStorageKeys(this.db, options);
      coldStorageLog.debug("coldStorage.keys done", {
        count: keys.length,
        ms: Date.now() - startedAt,
      });
      return keys;
    },

    /**
     * Missing archives return null
     */
    get: async (key: string): Promise<unknown | null> => {
      const startedAt = Date.now();
      coldStorageLog.debug("coldStorage.get start", { key });
      const item = await coldStorageUtils.getColdStorageItem(this.db, key);
      coldStorageLog.debug("coldStorage.get done", {
        key,
        found: item !== null,
        ms: Date.now() - startedAt,
      });
      return item;
    },

    /**
     * Set cold storage payload
     */
    set: async (key: string, value: unknown): Promise<void> => {
      const startedAt = Date.now();
      coldStorageLog.debug("coldStorage.set start", { key });
      await coldStorageUtils.setColdStorageItem(this.db, key, value);
      coldStorageLog.debug("coldStorage.set done", {
        key,
        ms: Date.now() - startedAt,
      });
    },

    /**
     * Deletes specified archives and returns the number removed; duplicate keys count once
     */
    delete: async (keys: readonly string[]): Promise<number> => {
      const startedAt = Date.now();
      coldStorageLog.debug("coldStorage.delete start", { count: keys.length });
      const removed = await coldStorageUtils.deleteColdStorageItems(
        this.db,
        keys,
      );
      coldStorageLog.debug("coldStorage.delete done", {
        removed,
        ms: Date.now() - startedAt,
      });
      return removed;
    },

    /**
     * Prune archives not in the retained list
     */
    prune: async (retainedKeys: readonly string[]): Promise<number> => {
      const startedAt = Date.now();
      coldStorageLog.debug("coldStorage.prune start", {
        retained: retainedKeys.length,
      });
      const removed = await coldStorageUtils.pruneColdStorageItems(
        this.db,
        retainedKeys,
      );
      coldStorageLog.debug("coldStorage.prune done", {
        removed,
        ms: Date.now() - startedAt,
      });
      return removed;
    },
  };

  /** Durable queue for a portable backup restore */
  restore = {
    begin: async (input: {
      sourceRevision: number;
      recordCount: number;
    }): Promise<void> => {
      const startedAt = Date.now();
      restoreLog.debug("restore.begin start", {
        sourceRevision: input.sourceRevision,
        recordCount: input.recordCount,
      });
      await this.restoreOps().begin(input);
      restoreLog.debug("restore.begin done", {
        ms: Date.now() - startedAt,
      });
    },
    append: async (records: readonly RestoreRecord[]): Promise<void> => {
      // Append runs once per streamed batch, so it stays at trace level.
      // append는 스트림 배치마다 호출되므로 trace 레벨로 둡니다.
      const startedAt = Date.now();
      restoreLog.trace("restore.append start", { count: records.length });
      await this.restoreOps().append(records);
      restoreLog.trace("restore.append done", {
        count: records.length,
        ms: Date.now() - startedAt,
      });
    },
    apply: async (options?: {
      onProgress?: (progress: RestoreApplyProgress) => void;
    }): Promise<RestoreApplyResult> => {
      const startedAt = Date.now();
      restoreLog.debug("restore.apply start", {
        hasProgress: options?.onProgress !== undefined,
      });
      const result = await this.restoreOps().apply(options);
      restoreLog.debug("restore.apply done", {
        revision: result.revision,
        applied: result.applied,
        total: result.total,
        ms: Date.now() - startedAt,
      });
      return result;
    },
    abort: async (): Promise<void> => {
      const startedAt = Date.now();
      restoreLog.debug("restore.abort start");
      await this.restoreOps().abort();
      restoreLog.debug("restore.abort done", { ms: Date.now() - startedAt });
    },
    status: async (): Promise<RestoreStagingStatus | null> => {
      const startedAt = Date.now();
      restoreLog.debug("restore.status start");
      const status = await this.restoreOps().status();
      restoreLog.debug("restore.status done", {
        found: status !== null,
        staged: status?.staged ?? null,
        applied: status?.applied ?? null,
        total: status?.total ?? null,
        sourceRevision: status?.sourceRevision ?? null,
        ms: Date.now() - startedAt,
      });
      return status;
    },
  };

  /** SQL index of the external blob store */
  assetCatalog = {
    /**
     * Reads the catalog mirror state without touching catalog rows
     */
    state: async (): Promise<AssetCatalogState> => {
      const startedAt = Date.now();
      assetCatalogLog.debug("assetCatalog.state start");
      const state = await assetCatalogUtils.readCatalogState(this.db);
      assetCatalogLog.debug("assetCatalog.state done", {
        initialized: state.initialized,
        sourceId: state.sourceId,
        syncedAt: state.syncedAt,
        ms: Date.now() - startedAt,
      });
      return state;
    },

    /**
     * Reads one ordered slice of the catalog under a prefix
     */
    page: async (
      prefix: string,
      options: { offset: number; limit: number },
    ): Promise<AssetCatalogPage> => {
      const startedAt = Date.now();
      assetCatalogLog.debug("assetCatalog.page start", {
        prefix,
        offset: options.offset,
        limit: options.limit,
      });
      const page = await assetCatalogUtils.listCatalogPage(
        this.db,
        prefix,
        options,
      );
      assetCatalogLog.debug("assetCatalog.page done", {
        prefix,
        count: page.entries.length,
        total: page.total,
        hasMore: page.hasMore,
        ms: Date.now() - startedAt,
      });
      return page;
    },

    /**
     * Counts catalog rows under a prefix without reading them
     */
    count: async (prefix = ""): Promise<number> => {
      const startedAt = Date.now();
      assetCatalogLog.debug("assetCatalog.count start", { prefix });
      const count = await assetCatalogUtils.countCatalogRows(this.db, prefix);
      assetCatalogLog.debug("assetCatalog.count done", {
        prefix,
        count,
        ms: Date.now() - startedAt,
      });
      return count;
    },

    /**
     * Reports catalog object count and total byte size
     */
    stats: async (): Promise<AssetCatalogStats> => {
      const startedAt = Date.now();
      assetCatalogLog.debug("assetCatalog.stats start");
      const stats = await assetCatalogUtils.readCatalogStats(this.db);
      assetCatalogLog.debug("assetCatalog.stats done", {
        totalObjects: stats.totalObjects,
        totalSizeBytes: stats.totalSizeBytes,
        ms: Date.now() - startedAt,
      });
      return stats;
    },

    /**
     * Writes entries, overwriting rows with the same key
     */
    upsert: async (entries: readonly AssetCatalogInput[]): Promise<number> => {
      const startedAt = Date.now();
      assetCatalogLog.debug("assetCatalog.upsert start", {
        count: entries.length,
      });
      const written = await assetCatalogUtils.upsertCatalogEntries(
        this.db,
        entries,
      );
      assetCatalogLog.debug("assetCatalog.upsert done", {
        written,
        ms: Date.now() - startedAt,
      });
      return written;
    },

    /**
     * Deletes the given keys and returns the number removed
     */
    remove: async (keys: readonly string[]): Promise<number> => {
      const startedAt = Date.now();
      assetCatalogLog.debug("assetCatalog.remove start", {
        count: keys.length,
      });
      const removed = await assetCatalogUtils.removeCatalogKeys(this.db, keys);
      assetCatalogLog.debug("assetCatalog.remove done", {
        removed,
        ms: Date.now() - startedAt,
      });
      return removed;
    },

    /**
     * Replaces every catalog row inside a non-empty prefix
     */
    replace: async (
      prefix: string,
      entries: readonly AssetCatalogInput[],
    ): Promise<number> => {
      const startedAt = Date.now();
      assetCatalogLog.debug("assetCatalog.replace start", {
        prefix,
        count: entries.length,
      });
      const written = await assetCatalogUtils.replaceCatalogPrefix(
        this.db,
        prefix,
        entries,
      );
      assetCatalogLog.debug("assetCatalog.replace done", {
        prefix,
        written,
        ms: Date.now() - startedAt,
      });
      return written;
    },

    /**
     * Replaces the whole catalog and records the mirror state
     */
    replaceAll: async (
      entries: readonly AssetCatalogInput[],
      sourceId: string | null = null,
    ): Promise<number> => {
      const startedAt = Date.now();
      assetCatalogLog.debug("assetCatalog.replaceAll start", {
        count: entries.length,
        sourceId,
      });
      const written = await assetCatalogUtils.replaceAllCatalogEntries(
        this.db,
        entries,
        sourceId,
      );
      assetCatalogLog.debug("assetCatalog.replaceAll done", {
        written,
        ms: Date.now() - startedAt,
      });
      return written;
    },
  };
}
