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
  decodeCharacterReadRow,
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
    this.enabled = false;
    this.initPromise = null;
    await this.db.destroy();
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
    const row = await this.db
      .selectFrom("system.storage_meta")
      .select(["revision", "initialized"])
      .where("singleton", "=", true)
      .executeTakeFirstOrThrow();

    const revision = Number(row.revision ?? 0);
    this.setCurrentRevision(revision);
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
      }

      const lastMessageTimeSql = await fs.readFile(
        path.join(POSTGRES_DIR, "last-message-time.sql"),
        "utf8",
      );
      await sql.raw(lastMessageTimeSql).execute(this.db);

      this.setCurrentRevision(Number(meta.revision ?? 0));
      this.enabled = true;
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
   * Export aggregate database snapshot
   */
  async exportSnapshot(): Promise<SqlDatabaseSnapshotResult | null> {
    const snapshot = await commitUtils.exportDatabaseSnapshot(this.db);
    if (snapshot) {
      this.setCurrentRevision(snapshot.revision);
    }
    return snapshot;
  }

  /**
   * Commit atomic storage mutations
   */
  async commit(commit: SqlCommit): Promise<SqlCommitResult> {
    return commitUtils.commitChanges(this.db, commit, this.setCurrentRevision);
  }

  /**
   * Replace database contents entirely from a snapshot
   */
  async replace(
    database: Database,
    onProgress?: (status: string, progress?: number) => void,
  ): Promise<boolean> {
    return commitUtils.replaceDatabase(
      this.db,
      database,
      onProgress,
      this.setCurrentRevision,
    );
  }

  /** Database explorer table metadata and rows */
  table = {
    /**
     * List all database tables and column schemas
     */
    list: async (): Promise<NodePostgresTableInfo[]> => {
      return explorerUtils.listExplorerTables(this.db);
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
      return explorerUtils.getExplorerTableData(this.db, table, options);
    },
  };

  /** Usage statistics and metrics */
  stats = {
    /**
     * Aggregated token usage by model
     */
    tokenUsage: async (): Promise<NodePostgresTokenUsage[]> => {
      return explorerUtils.getTokenUsageStats(this.db);
    },

    /**
     * Chat statistics per bot
     */
    botChats: async (): Promise<NodePostgresBotChatStats[]> => {
      return explorerUtils.getBotChatStats(this.db);
    },
  };

  /** Revision history and point-in-time restore */
  revision = {
    /**
     * List recent storage revisions
     */
    list: async (limit?: number): Promise<NodePostgresRevision[]> => {
      return revisionUtils.listRevisions(this.db, limit);
    },

    /**
     * Get revision details and changed entities
     */
    details: async (
      revisionId: number,
    ): Promise<NodePostgresRevisionDetails | null> => {
      return revisionUtils.getRevisionDetails(this.db, revisionId);
    },

    /**
     * Compute diff between two revisions
     */
    diff: async (
      baseId: number,
      targetId: number,
    ): Promise<NodePostgresRevisionDiff | null> => {
      return revisionUtils.getRevisionDiff(this.db, baseId, targetId);
    },

    /**
     * Preview changes before restoring revision
     */
    previewRestore: async (
      revisionId: number,
    ): Promise<NodePostgresRestorePreview | null> => {
      return revisionUtils.previewRestoreRevision(this.db, revisionId);
    },

    /**
     * Restore storage state to a specific revision
     */
    restore: async (
      revisionId: number,
    ): Promise<{ revision: number; revisionId: number }> => {
      const result = await revisionUtils.restoreRevision(this.db, revisionId);
      this.setCurrentRevision(result.revision);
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
      const row = await this.db
        .selectFrom("chat.chats")
        .select("id")
        .where("id", "=", id)
        .executeTakeFirst();
      if (!row) {
        throw new Error(`Chat not found: ${id}`);
      }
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
      return result as Pick<ChatFields, K>;
    },

    /**
     * Atomic patch: omitted fields survive; supplied collections replace only that field
     */
    update: async (id: string, patch: ChatUpdate): Promise<void> => {
      // undefined는 생략된 필드로 취급합니다. 모든 필드가 undefined인 경우 건너 뜁니다.
      if (Object.values(patch).every((value) => value === undefined)) return;

      await this.db.transaction().execute(async (trx) => {
        await lockStorageRevision(trx);
        if (!(await chat.exists(id, trx))) {
          throw new Error(`Chat not found: ${id}`);
        }

        const encoded = chatPatch(id, patch);
        await beginRevision(trx, "chat:update");
        await chat.updateColumns(id, encoded.columns, trx);
        const relationsKeys = Object.keys(
          encoded.relations,
        ) as (keyof typeof encoded.relations)[];

        
        for (const key of relationsKeys) {
          if (key === "hypaV2Data" || key === "hypaV3Data") {
            const memoryRows = encoded.relations[key];
            if (!memoryRows) continue;
            await trx
              .insertInto("chat.memory")
              .values(memoryRows)
              .onConflict((oc) =>
                oc.columns(["chat_id", "memory_type"]).doUpdateSet((eb) => ({
                  payload: eb.ref("excluded.payload"),
                })),
              )
              .execute();
            continue;
          }

          const rows = encoded.relations[key];
          if (!rows) continue;

          const { table } = CHAT_RELATIONS[key];
          await trx.deleteFrom(table).where("chat_id", "=", id).execute();
          await insertBatched(trx, table, rows);
        }
        if (encoded.clearedAttributeKeys.length) {
          await trx
            .deleteFrom("chat.attributes")
            .where("chat_id", "=", id)
            .where("key", "in", encoded.clearedAttributeKeys)
            .execute();
        }
        if (encoded.attributes.length) {
          await trx
            .insertInto("chat.attributes")
            .values(encoded.attributes)
            .onConflict((oc) =>
              oc
                .columns(["chat_id", "key"])
                .doUpdateSet((eb) => ({ value: eb.ref("excluded.value") })),
            )
            .execute();
        }
      });
    },

    /**
     * Count chats for a character
     */
    count: async (characterId: string): Promise<number> => {
      const result = await this.db
        .selectFrom("chat.chats")
        .select((eb) => eb.fn.countAll<string>().as("count"))
        .where("character_id", "=", characterId)
        .executeTakeFirstOrThrow();
      return Number(result.count);
    },

    /**
     * Bounded range ordered by position then ID
     * TODO: Implement paged chat list query
     */
    list: async (
      characterId: string,
      options?: { offset?: number; limit?: number },
    ): Promise<SqlChatListItem[]> => {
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

      return this.chat.ref(id);
    },

    /**
     * Deletes the chat and its owned records atomically; rejects for a missing chat
     */
    delete: async (id: string): Promise<void> => {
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
    },

    /**
     * Moves within the same character, updating affected sibling positions atomically
     */
    move: async (id: string, position: number): Promise<void> => {
      if (!Number.isInteger(position) || position < 0) {
        throw new Error("Invalid position: must be a non-negative integer");
      }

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
          console.warn(
            `PostgresStorage.chat.move: chat ${id} is already at position ${position}. Skipping move.`,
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
    },

    /**
     * Lightweight feed; activeChatId pins the opened chat ahead of the limit
     */
    listRecent: async (
      limit?: number,
      activeChatId?: string,
    ): Promise<RecentChat[]> => {
      return messageUtils.listRecentChats(this.db, limit, activeChatId);
    },

    position: {
      /**
       * @param id character id.
       * @return value max position. or -1 if character has no any chats.
       */
      max: async (id: string): Promise<number> => {
        return this.db
          .transaction()
          .execute<number>((trx) => chat.position.max(id, trx));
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
      return messageUtils.saveMessage(
        this.db,
        chatId,
        message,
        this.setCurrentRevision,
      );
    },

    /**
     * Deletes a message by ID
     */
    delete: async (
      chatId: string,
      messageId: string,
    ): Promise<SqlCommitResult> => {
      return messageUtils.deleteMessage(
        this.db,
        chatId,
        messageId,
        this.setCurrentRevision,
      );
    },

    /**
     * Lists messages for a chat
     */
    list: async (
      chatId: string,
      options?: { mode?: "full" | "generation" },
    ): Promise<Message[]> => {
      return messageUtils.listMessages(this.db, chatId, options);
    },

    /**
     * Fetches a paginated slice of messages
     */
    page: async (
      chatId: string,
      before: number | undefined,
      limit: number,
    ): Promise<SqlMessagePage> => {
      return messageUtils.pageMessages(this.db, chatId, before, limit);
    },

    /**
     * Searches message text across scopes
     */
    search: async (
      query: string,
      scope?: "all" | "active" | "cold",
      limit?: number,
    ): Promise<NodePostgresMessageSearchResult[]> => {
      return messageUtils.searchMessages(this.db, query, scope, limit);
    },
  };

  /** Persistent chat branch operations */
  branch = {
    /**
     * Lists all branches for a chat
     */
    list: async (chatId: string): Promise<SqlChatBranchSummary[]> => {
      return branchUtils.listChatBranches(this.db, chatId);
    },

    /**
     * Retrieves branch graph data
     */
    graph: async (chatId: string): Promise<SqlChatBranchGraphData> => {
      return branchUtils.loadChatBranchGraph(this.db, chatId);
    },

    /**
     * Retrieves a paginated slice of branch graph data
     */
    graphPage: async (
      chatId: string,
      offset: number,
      limit: number,
    ): Promise<SqlChatBranchGraphPage> => {
      return branchUtils.loadChatBranchGraphPage(this.db, chatId, offset, limit);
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
      return branchUtils.loadBranchMessages(this.db, chatId, branchId, options);
    },

    /**
     * Creates a new chat branch
     */
    create: async (
      input: SqlCreateChatBranchInput,
    ): Promise<SqlChatBranchSummary> => {
      return branchUtils.createChatBranch(
        this.db,
        input,
        this.setCurrentRevision,
      );
    },

    /**
     * Activates a branch for the chat
     */
    activate: async (chatId: string, branchId: string): Promise<void> => {
      await branchUtils.activateChatBranch(
        this.db,
        chatId,
        branchId,
        this.setCurrentRevision,
      );
    },
  };

  /** Plugin registry and metadata */
  readonly plugin: IPluginStorage = {
    script: {
      /**
       * Load plugin script by ID
       */
      load: async (pluginId: string): Promise<PluginScript | null> => {
        return pluginUtils.loadPluginScript(this.db, pluginId);
      },

      /**
       * Upsert plugin script
       */
      upsert: async (script: PluginScript): Promise<void> => {
        await pluginUtils.upsertPluginScript(
          this.db,
          script,
          this.setCurrentRevision,
        );
      },

      /**
       * Batch upsert plugin scripts
       */
      upsertMany: async (scripts: readonly PluginScript[]): Promise<void> => {
        await pluginUtils.upsertManyPluginScripts(
          this.db,
          scripts,
          this.setCurrentRevision,
        );
      },
    },

    /**
     * Load plugin metadata by ID
     */
    load: async (pluginId: string): Promise<PluginMetadata | null> => {
      return pluginUtils.loadPlugin(this.db, pluginId);
    },

    /**
     * Load all plugins
     */
    loadAll: async (options?: PluginLoadOptions): Promise<PluginMetadata[]> => {
      return pluginUtils.loadAllPlugins(this.db, options);
    },

    /**
     * Upsert plugin metadata
     */
    upsert: async (plugin: PluginMetadata): Promise<void> => {
      await pluginUtils.upsertPlugin(this.db, plugin, this.setCurrentRevision);
    },

    /**
     * Batch upsert plugin metadata
     */
    upsertMany: async (plugins: readonly PluginMetadata[]): Promise<void> => {
      await pluginUtils.upsertManyPlugins(
        this.db,
        plugins,
        this.setCurrentRevision,
      );
    },

    /**
     * Delete plugin by ID
     */
    delete: async (pluginId: string): Promise<void> => {
      await pluginUtils.deletePlugins(
        this.db,
        [pluginId],
        "plugin:delete",
        this.setCurrentRevision,
      );
    },

    /**
     * Batch delete plugins by ID
     */
    deleteMany: async (pluginIds: readonly string[]): Promise<void> => {
      await pluginUtils.deletePlugins(
        this.db,
        pluginIds,
        "plugin:deleteMany",
        this.setCurrentRevision,
      );
    },

    /**
     * Set plugin enabled state
     */
    setEnabled: async (pluginId: string, enabled: boolean): Promise<void> => {
      await pluginUtils.setPluginEnabled(
        this.db,
        pluginId,
        enabled,
        this.setCurrentRevision,
      );
    },

    /**
     * Reorder plugins by given ID sequence
     */
    reorder: async (pluginIds: readonly string[]): Promise<void> => {
      await pluginUtils.reorderPlugins(
        this.db,
        pluginIds,
        this.setCurrentRevision,
      );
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

  private readBase(keys: readonly (keyof CharacterFields)[]) {
    return this.db
      .selectFrom("character.characters as c")
      .select(["c.id", "c.kind"])
      .select((eb) => this.attributeProjection(eb, keys));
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
      .where("a.key", "in", keys)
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
      const result = await this.db
        .selectFrom("character.characters")
        .select((eb) => eb.fn.countAll<string>().as("count"))
        .executeTakeFirstOrThrow();
      return Number(result.count);
    },

    /**
     * Bounded range ordered by position, then ID; no chats or detailed fields
     */
    list: async (options: {
      offset: number;
      limit: number;
    }): Promise<SqlCharacterListItem[]> => {
      const { offset, limit } = characterUtils.validateListPagination(options);
      if (limit === 0) return [];

      const rows = await this.db
        .selectFrom("character.characters as c")
        .select(["c.id", "c.position", "c.name", "c.image", "c.kind", "c.trash_time", "c.last_interaction_time"])
        .select((eb) => this.attributeProjection(eb, ["name", "image"]))
        .orderBy("c.position", "asc")
        .orderBy("c.id", "asc")
        .offset(offset)
        .limit(limit)
        .execute();

      return rows.map((row) => {
        const { name, image } = characterUtils.decodeSummaryFields(row);
        return {
          chaId: row.id,
          position: row.position,
          name,
          image,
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
    },

    /**
     * Search characters by tag
     */
    searchByTag: async (
      tag: string,
      limit?: number,
    ): Promise<NodePostgresCharacterSearchResult[]> => {
      const normalized = characterUtils.normalizeSearchQuery(tag, "tag");
      const maxRows = characterUtils.normalizeSearchLimit(limit);
      if (normalized.includes("\0")) return [];

      const pattern = `%${characterUtils.escapeLikePattern(normalized)}%`;
      const rows = await this.db
        .selectFrom("character.characters as c")
        .select(["c.id", "c.name", "c.image", "c.kind"])
        .select((eb) => this.attributeProjection(eb, ["name", "image"]))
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

      return rows.map((row) => {
        const { name, image } = characterUtils.decodeSummaryFields(row);
        return {
          id: row.id,
          name,
          image,
          kind: row.kind,
        };
      });
    },

    /**
     * Search characters by name
     */
    searchByName: async (
      name: string,
      limit?: number,
    ): Promise<NodePostgresCharacterSearchResult[]> => {
      const normalized = characterUtils.normalizeSearchQuery(name, "name");
      const maxRows = characterUtils.normalizeSearchLimit(limit);
      if (normalized.includes("\0")) return [];

      const pattern = `%${characterUtils.escapeLikePattern(normalized)}%`;
      const rows = await this.db
        .selectFrom("character.characters as c")
        .select(["c.id", "c.name", "c.image", "c.kind"])
        .select((eb) => this.attributeProjection(eb, ["name", "image"]))
        .where(sql<boolean>`c.name ILIKE ${pattern} ESCAPE '\\'`)
        .orderBy("c.name", "asc")
        .orderBy("c.id", "asc")
        .limit(maxRows)
        .execute();

      return rows.map((row) => {
        const { name: decodedName, image } =
          characterUtils.decodeSummaryFields(row);
        return {
          id: row.id,
          name: decodedName,
          image,
          kind: row.kind,
        };
      });
    },

    ref: (id: string): Character => {
      return new Character(
        id,
        (...keys) => this.character.read(id, ...keys),
        (patch) => this.character.update(id, patch),
      );
    },
    load: async (id: string): Promise<Character> => {
      const query = this.db
        .selectFrom("character.characters")
        .select(["id", "kind"])
        .where("id", "=", id)
        .compile();

      if ((await this.db.executeQuery(query)).rows[0]?.kind !== "character") {
        throw new Error(`Character not found: ${id}`);
      }
      return this.character.ref(id);
    },
    create: async (name: string, chaId?: string): Promise<Character> => {
      const query = this.db
        .selectFrom(
          sql<{ id: string; storage_revision: string }>`
        system.character_apply_create(${JSON.stringify(encodeJsonValue(name))}::jsonb, ${JSON.stringify(encodeJsonValue(chaId ?? ""))}::jsonb)
      `.as("result"),
        )
        .selectAll()
        .compile();
      const { id } = (await this.db.executeQuery(query)).rows[0];
      return this.character.ref(id);
    },
    read: async <K extends keyof CharacterFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<CharacterFields, K>> => {
      const unique = validateCharacterKeys(keys) as K[];
      const result = await this.db.executeQuery(this.readStatement(unique, id));
      const row = result.rows[0];
      if (row?.kind !== "character") {
        throw new Error(`Character not found: ${id}`);
      }
      const values = decodeCharacterReadRow(row, unique);
      return structuredClone(values);
    },
    readMany: async <K extends keyof CharacterFields>(
      ids: readonly string[],
      keys: readonly K[],
    ): Promise<Array<Pick<CharacterFields, K> & { chaId: string }>> => {
      const unique = validateCharacterKeys(keys) as K[];
      const result = await this.db.executeQuery(
        this.readStatement(unique, ids),
      );
      return result.rows
        .filter((row) => row.kind === "character")
        .map((row) => {
          const values = decodeCharacterReadRow(row, unique);
          return structuredClone({ ...values, chaId: row.id });
        });
    },
    exists: async (
      id: string,
      trx?: Transaction<PostgresDatabase>,
    ): Promise<boolean> => {
      let query = (trx ?? this.db)
        .selectFrom("character.characters")
        .select("id")
        .where("id", "=", id)
        .where("kind", "=", "character");

      if (trx) query = query.forUpdate();

      return (await query.executeTakeFirst()) !== undefined;
    },
    update: async (id: string, patch: CharacterUpdate): Promise<void> => {
      validateCharacterUpdate(id, patch);
      if (Object.keys(patch).length === 0) {
        console.warn(
          "PostgresStorage.character.update: Object.keys(patch).length is 0! We will not do character update.",
        );
        return;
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
        for (const key of Object.keys(
          encoded.relations,
        ) as (keyof typeof encoded.relations)[]) {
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
        for (const key of Object.keys(
          encoded.relations,
        ) as (keyof typeof encoded.relations)[]) {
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
        if (encoded.attributeKeys.length) {
          await trx
            .deleteFrom("character.attributes")
            .where("character_id", "=", id)
            .where("key", "in", encoded.attributeKeys)
            .execute();
        }
        if (encoded.attributes.length) {
          await trx
            .insertInto("character.attributes")
            .values(encoded.attributes)
            .execute();
        }
      });
    },
    position: {
      max: async (): Promise<number> => {
        const query = this.db
          .selectFrom("character.characters")
          .select((eb) =>
            eb.fn.coalesce(eb.fn.max<number>("position"), eb.lit(-1)).as("max"),
          )
          .compile();
        return Number((await this.db.executeQuery(query)).rows[0].max);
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
      const row = await this.db
        .selectFrom("system.global_author_notes")
        .select("id")
        .where("id", "=", id)
        .executeTakeFirst();

      if (!row) {
        throw new AuthorNoteError("missing", id);
      }

      return this.authorNote.ref(id);
    },

    /**
     * Reads all note fields, including content
     */
    read: async (id: string): Promise<AuthorNoteFields> => {
      const row = await this.db
        .selectFrom("system.global_author_notes")
        .select(["id", "name", "content", "updated_at"])
        .where("id", "=", id)
        .executeTakeFirst();

      if (!row) {
        throw new AuthorNoteError("missing", id);
      }

      return authorNoteUtils.toAuthorNoteFields(row);
    },

    /**
     * Atomic patch; unspecified fields are preserved
     */
    update: async (id: string, patch: AuthorNoteUpdate): Promise<void> => {
      authorNoteUtils.assertMutableAuthorNoteId(id);
      if (!authorNoteUtils.validateUpdatePatch(patch)) {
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
    },

    /**
     * Creates a new author note
     */
    create: async (name: string, content = ""): Promise<AuthorNote> => {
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

      return this.authorNote.ref(id);
    },

    /**
     * Deletes author note by ID
     */
    delete: async (id: string): Promise<void> => {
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
    },

    /**
     * Total number of author notes
     */
    count: async (): Promise<number> => {
      const result = await this.db
        .selectFrom("system.global_author_notes")
        .select((eb) => eb.fn.countAll<string>().as("count"))
        .executeTakeFirstOrThrow();
      return Number(result.count);
    },

    /**
     * Bounded range ordered by name then ID; never loads content
     */
    list: async <K extends "name" | "updatedAt" = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<Array<Pick<AuthorNoteFields, K> & { id: string }>> => {
      const { offset, limit } = authorNoteUtils.validateListPagination(options);
      const selection = authorNoteUtils.validateListKeys(keys);
      if (limit === 0) return [];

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

      return rows.map((row) =>
        authorNoteUtils.toAuthorNoteListItem<K>(row, selection),
      );
    },

    scriptWrite: {
      /**
       * Get script write permission for author notes
       */
      get: async (): Promise<boolean> => {
        const row = await this.db
          .selectFrom("system.global_author_note_settings")
          .select("allow_script_write")
          .where("singleton", "=", 1)
          .executeTakeFirst();
        return row?.allow_script_write === true;
      },

      /**
       * Set script write permission for author notes
       */
      set: async (enabled: boolean): Promise<void> => {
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
      await settingUtils.assertPersonaExists(this.db, id);
      return this.persona.ref(id);
    },

    /**
     * Read all fields of a persona
     */
    read: async (id: string): Promise<PersonaFields> => {
      return settingUtils.readPersona(this.db, id);
    },

    /**
     * Update persona fields
     */
    update: async (id: string, patch: PersonaUpdate): Promise<void> => {
      await settingUtils.updatePersona(
        this.db,
        id,
        patch,
        this.setCurrentRevision,
      );
    },

    /**
     * Create a new persona
     */
    create: async (name: string): Promise<Persona> => {
      const id = await settingUtils.createPersona(
        this.db,
        name,
        this.setCurrentRevision,
      );
      return this.persona.ref(id);
    },

    /**
     * Delete a persona
     */
    delete: async (id: string): Promise<void> => {
      await settingUtils.deletePersona(this.db, id, this.setCurrentRevision);
    },

    /**
     * Count total personas
     */
    count: async (): Promise<number> => {
      return settingUtils.countPersonas(this.db);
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
      return settingUtils.listPersonas(this.db, options, keys);
    },

    /**
     * Move persona to new position
     */
    move: async (id: string, position: number): Promise<void> => {
      await settingUtils.movePersona(
        this.db,
        id,
        position,
        this.setCurrentRevision,
      );
    },

    active: {
      /**
       * Get currently selected active persona
       */
      get: async (): Promise<Persona | null> => {
        const activeId = await settingUtils.getActivePersonaId(this.db);
        return activeId ? this.persona.ref(activeId) : null;
      },

      /**
       * Set currently selected active persona
       */
      set: async (id: string): Promise<void> => {
        await settingUtils.setActivePersonaId(
          this.db,
          id,
          this.setCurrentRevision,
        );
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
      const row = await this.db
        .selectFrom("system.bot_presets")
        .select("preset_id")
        .where("preset_id", "=", id)
        .executeTakeFirst();

      if (!row) {
        throw new Error(`Preset not found: ${id}`);
      }

      return this.preset.ref(id);
    },

    /**
     * Reads only requested fields, excluding unrelated prompts and model settings
     */
    read: async <K extends keyof PresetFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<PresetFields, K>> => {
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

      return presetUtils.decodePresetRow(row, keys);
    },

    /**
     * Update preset fields
     */
    update: async (id: string, patch: PresetUpdate): Promise<void> => {
      const parsed = presetUtils.parseUpdatePatch(patch);
      if (parsed.setEntries.length === 0 && parsed.clearedKeys.length === 0) {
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
    },

    /**
     * Create new preset
     */
    create: async (name: string): Promise<Preset> => {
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

      return this.preset.ref(id);
    },

    /**
     * Delete preset
     */
    delete: async (id: string): Promise<void> => {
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
    },

    /**
     * Count total presets
     */
    count: async (): Promise<number> => {
      const result = await this.db
        .selectFrom("system.bot_presets")
        .select((eb) => eb.fn.countAll<string>().as("count"))
        .executeTakeFirstOrThrow();
      return Number(result.count);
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
      const { offset, limit } = presetUtils.validateListPagination(options);
      const uniqueKeys = presetUtils.validateListKeys(keys);
      if (limit === 0) return [];

      const plan = presetUtils.planPresetRead(uniqueKeys, true);
      const rows = await this.selectPresets(plan)
        .orderBy("bp.position", "asc")
        .orderBy("bp.preset_id", "asc")
        .offset(offset)
        .limit(limit)
        .execute();

      return rows.map((row) =>
        presetUtils.decodePresetListRow(row, uniqueKeys),
      );
    },

    /**
     * Move preset to new position
     */
    move: async (id: string, position: number): Promise<void> => {
      presetUtils.validateMovePosition(position);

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
    },

    active: {
      /**
       * Get active preset
       */
      get: async (): Promise<Preset | null> => {
        const activeId = await presetUtils.readActivePresetId(this.db);
        if (activeId === null) return null;

        const row = await this.db
          .selectFrom("system.bot_presets")
          .select("preset_id")
          .where("preset_id", "=", activeId)
          .executeTakeFirst();

        return row ? this.preset.ref(row.preset_id) : null;
      },

      /**
       * Set active preset
       */
      set: async (id: string): Promise<void> => {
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
      },
    },
  };

  /** Global lorebooks operations */
  lorebook = {
    /**
     * Count total global lorebooks
     */
    count: async (): Promise<number> => {
      return settingUtils.countLorebooks(this.db);
    },

    /**
     * Book names only; entries remain unloaded. Ordered by position
     */
    list: async (options: {
      offset: number;
      limit: number;
    }): Promise<Array<Pick<LorebookFields, "position" | "name">>> => {
      return settingUtils.listLorebooks(this.db, options);
    },

    /**
     * Read full lorebook by position
     */
    read: async (position: number): Promise<LorebookFields> => {
      return settingUtils.readLorebook(this.db, position);
    },

    /**
     * Update lorebook by position
     */
    update: async (position: number, patch: LorebookUpdate): Promise<void> => {
      await settingUtils.updateLorebook(
        this.db,
        position,
        patch,
        this.setCurrentRevision,
      );
    },

    /**
     * Appends an empty book and returns its position
     */
    create: async (name: string): Promise<number> => {
      return settingUtils.createLorebook(
        this.db,
        name,
        this.setCurrentRevision,
      );
    },

    /**
     * Delete lorebook at position
     */
    delete: async (position: number): Promise<void> => {
      await settingUtils.deleteLorebook(
        this.db,
        position,
        this.setCurrentRevision,
      );
    },

    /**
     * Move lorebook from one position to another
     */
    move: async (position: number, to: number): Promise<void> => {
      await settingUtils.moveLorebook(
        this.db,
        position,
        to,
        this.setCurrentRevision,
      );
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
      await moduleUtils.assertModuleExists(this.db, id);
      return this.module.ref(id);
    },

    /**
     * Read full module fields
     */
    read: async (id: string): Promise<ModuleFields> => {
      return moduleUtils.readModule(this.db, id);
    },

    /**
     * Update module
     */
    update: async (id: string, patch: ModuleUpdate): Promise<void> => {
      await moduleUtils.updateModule(
        this.db,
        id,
        patch,
        this.setCurrentRevision,
      );
    },

    /**
     * Create module
     */
    create: async (name: string): Promise<Module> => {
      const id = await moduleUtils.createModule(
        this.db,
        name,
        this.setCurrentRevision,
      );
      return this.module.ref(id);
    },

    /**
     * Delete module
     */
    delete: async (id: string): Promise<void> => {
      await moduleUtils.deleteModule(this.db, id, this.setCurrentRevision);
    },

    /**
     * Count total modules
     */
    count: async (): Promise<number> => {
      return moduleUtils.countModules(this.db);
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
      return moduleUtils.listModules(this.db, options, keys);
    },

    /**
     * Move module to new position
     */
    move: async (id: string, position: number): Promise<void> => {
      await moduleUtils.moveModule(
        this.db,
        id,
        position,
        this.setCurrentRevision,
      );
    },
  };

  /** Typed view of prompt settings */
  prompt = {
    /**
     * Read root prompt settings
     */
    read: async (): Promise<PromptFields> => {
      return settingUtils.readPromptSettings(this.db);
    },

    /**
     * Update root prompt settings
     */
    update: async (patch: PromptUpdate): Promise<void> => {
      await settingUtils.updatePromptSettings(
        this.db,
        patch,
        this.setCurrentRevision,
      );
    },
  };

  /** Global regex rules and scripts */
  script = {
    /**
     * Count total global scripts
     */
    count: async (): Promise<number> => {
      return settingUtils.countScripts(this.db);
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
      return settingUtils.listScripts(this.db, options);
    },

    /**
     * Read custom script by position
     */
    read: async (position: number): Promise<customscript> => {
      return settingUtils.readScript(this.db, position);
    },

    /**
     * Update custom script at position
     */
    update: async (
      position: number,
      patch: Partial<customscript>,
    ): Promise<void> => {
      await settingUtils.updateScript(
        this.db,
        position,
        patch,
        this.setCurrentRevision,
      );
    },

    /**
     * Appends when position is omitted and returns the inserted position
     */
    create: async (value: customscript, position?: number): Promise<number> => {
      return settingUtils.createScript(
        this.db,
        value,
        position,
        this.setCurrentRevision,
      );
    },

    /**
     * Delete script at position
     */
    delete: async (position: number): Promise<void> => {
      await settingUtils.deleteScript(
        this.db,
        position,
        this.setCurrentRevision,
      );
    },

    /**
     * Move script from one position to another
     */
    move: async (position: number, to: number): Promise<void> => {
      await settingUtils.moveScript(
        this.db,
        position,
        to,
        this.setCurrentRevision,
      );
    },
  };

  /** Arbitrary plugin-owned values */
  pluginCustomStorage = {
    /**
     * Total number of plugin custom storage keys
     */
    count: async (): Promise<number> => {
      return pluginUtils.countPluginCustomStorage(this.db);
    },

    /**
     * Keys only, ordered lexically
     */
    keys: async (options: {
      offset: number;
      limit: number;
    }): Promise<string[]> => {
      return pluginUtils.listPluginCustomStorageKeys(this.db, options);
    },

    /**
     * Missing keys return undefined
     */
    get: async (key: string): Promise<PluginStorageValue> => {
      return pluginUtils.getPluginCustomStorageValue(this.db, key);
    },

    /**
     * Set plugin custom storage value
     */
    set: async (key: string, value: PluginStorageValue): Promise<void> => {
      await pluginUtils.setPluginCustomStorageValue(
        this.db,
        key,
        value,
        this.setCurrentRevision,
      );
    },

    /**
     * Missing keys are a no-op
     */
    delete: async (key: string): Promise<void> => {
      await pluginUtils.deletePluginCustomStorageValue(
        this.db,
        key,
        this.setCurrentRevision,
      );
    },

    /**
     * Clear all plugin custom storage entries
     */
    clear: async (): Promise<void> => {
      await pluginUtils.clearPluginCustomStorage(
        this.db,
        this.setCurrentRevision,
      );
    },
  };

  /** Root setting values */
  setting = {
    /**
     * Missing keys return undefined
     */
    get: async (key: string): Promise<unknown> => {
      return settingUtils.readSettingInTrx(this.db, key);
    },

    /**
     * Set root setting value
     */
    set: async (key: string, value: unknown): Promise<void> => {
      await settingUtils.setSetting(
        this.db,
        key,
        value,
        this.setCurrentRevision,
      );
    },

    /**
     * Missing keys are a no-op
     */
    delete: async (key: string): Promise<void> => {
      await settingUtils.deleteSetting(this.db, key, this.setCurrentRevision);
    },

    /**
     * Enumerates persisted root setting keys without hydrating values
     */
    keys: async (): Promise<string[]> => {
      return settingUtils.listSettingKeys(this.db);
    },

    /**
     * Reads only requested keys; absent keys are omitted from the result
     */
    getMany: async (keys: string[]): Promise<Map<string, unknown>> => {
      return settingUtils.readSettingsManyInTrx(this.db, keys);
    },
  };

  /** Cold storage archive operations */
  coldStorage = {
    /**
     * Total number of cold storage archives
     */
    count: async (): Promise<number> => {
      return coldStorageUtils.countColdStorage(this.db);
    },

    /**
     * Keys only, ordered lexically
     */
    keys: async (options: {
      offset: number;
      limit: number;
    }): Promise<string[]> => {
      return coldStorageUtils.listColdStorageKeys(this.db, options);
    },

    /**
     * Missing archives return null
     */
    get: async (key: string): Promise<unknown | null> => {
      return coldStorageUtils.getColdStorageItem(this.db, key);
    },

    /**
     * Set cold storage payload
     */
    set: async (key: string, value: unknown): Promise<void> => {
      await coldStorageUtils.setColdStorageItem(this.db, key, value);
    },

    /**
     * Deletes specified archives and returns the number removed; duplicate keys count once
     */
    delete: async (keys: readonly string[]): Promise<number> => {
      return coldStorageUtils.deleteColdStorageItems(this.db, keys);
    },

    /**
     * Prune archives not in the retained list
     */
    prune: async (retainedKeys: readonly string[]): Promise<number> => {
      return coldStorageUtils.pruneColdStorageItems(this.db, retainedKeys);
    },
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
    /**
     * Reads the catalog mirror state without touching catalog rows
     */
    state: async (): Promise<AssetCatalogState> => {
      return assetCatalogUtils.readCatalogState(this.db);
    },

    /**
     * Reads one ordered slice of the catalog under a prefix
     */
    page: async (
      prefix: string,
      options: { offset: number; limit: number },
    ): Promise<AssetCatalogPage> => {
      return assetCatalogUtils.listCatalogPage(this.db, prefix, options);
    },

    /**
     * Counts catalog rows under a prefix without reading them
     */
    count: async (prefix = ""): Promise<number> => {
      return assetCatalogUtils.countCatalogRows(this.db, prefix);
    },

    /**
     * Reports catalog object count and total byte size
     */
    stats: async (): Promise<AssetCatalogStats> => {
      return assetCatalogUtils.readCatalogStats(this.db);
    },

    /**
     * Writes entries, overwriting rows with the same key
     */
    upsert: async (
      entries: readonly AssetCatalogInput[],
    ): Promise<number> => {
      return assetCatalogUtils.upsertCatalogEntries(this.db, entries);
    },

    /**
     * Deletes the given keys and returns the number removed
     */
    remove: async (keys: readonly string[]): Promise<number> => {
      return assetCatalogUtils.removeCatalogKeys(this.db, keys);
    },

    /**
     * Replaces every catalog row inside a non-empty prefix
     */
    replace: async (
      prefix: string,
      entries: readonly AssetCatalogInput[],
    ): Promise<number> => {
      return assetCatalogUtils.replaceCatalogPrefix(this.db, prefix, entries);
    },

    /**
     * Replaces the whole catalog and records the mirror state
     */
    replaceAll: async (
      entries: readonly AssetCatalogInput[],
      sourceId: string | null = null,
    ): Promise<number> => {
      return assetCatalogUtils.replaceAllCatalogEntries(
        this.db,
        entries,
        sourceId,
      );
    },
  };
}
