//TODO Files requiring code review
import { sql, type Kysely, type Transaction } from "kysely";
import type {
  NodePostgresAuditLogItem,
  NodePostgresRestorePreview,
  NodePostgresRevision,
  NodePostgresRevisionDetails,
  NodePostgresRevisionDiff,
  NodePostgresTableSummary,
} from "../../../shared/protocol/databaseApi.ts";
import { PostgresPayloadError } from "../../common/storageErrors.ts";
import type { JsonObject } from "../../../shared/protocol/json.ts";
import type { PostgresDatabase } from "../type.ts";

//TODO 이를 까먹지 않게 누락될 경우 컴파일 오류 뜨도록 하기 (100% 까먹을듯)
export type RevisionAction =
  | "commit"
  | "replace"
  | "character:create"
  | "character:update"
  | "chat:create"
  | "chat:delete"
  | "chat:update"
  | "chat:move"
  | "message:save"
  | "message:delete"
  | "branch:create"
  | "branch:activate"
  | "authorNote:create"
  | "authorNote:update"
  | "authorNote:delete"
  | "authorNote:scriptWrite"
  | "preset:create"
  | "preset:update"
  | "preset:delete"
  | "preset:move"
  | "preset:active"
  | "plugin:upsert"
  | "plugin:upsertMany"
  | "plugin:delete"
  | "plugin:deleteMany"
  | "plugin:enable"
  | "plugin:reorder"
  | "pluginScript:upsert"
  | "pluginScript:upsertMany"
  | "persona:create"
  | "persona:update"
  | "persona:delete"
  | "persona:move"
  | "persona:active"
  | "lorebook:create"
  | "lorebook:update"
  | "lorebook:delete"
  | "lorebook:move"
  | "module:create"
  | "module:update"
  | "module:delete"
  | "module:move"
  | "prompt:update"
  | "script:create"
  | "script:update"
  | "script:delete"
  | "script:move"
  | "pluginCustomStorage:set"
  | "pluginCustomStorage:delete"
  | "pluginCustomStorage:clear"
  | "setting:set"
  | "setting:delete"
  | "coldStorage:set"
  | "coldStorage:delete"
  | "coldStorage:prune";

const SQL_IDENTIFIER_SEGMENT = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function quoteQualifiedIdentifier(name: string): string {
  const parts = name.split(".");
  if (parts.length < 1 || parts.length > 2) {
    throw new PostgresPayloadError(`Invalid SQL identifier: ${name}`);
  }
  for (const part of parts) {
    if (!SQL_IDENTIFIER_SEGMENT.test(part)) {
      throw new PostgresPayloadError(`Invalid SQL identifier: ${name}`);
    }
  }
  return parts.map((p) => `"${p}"`).join(".");
}

function isPlainRecord(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function assertPositiveRevisionId(value: number, label = "revisionId"): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new PostgresPayloadError(`${label} must be a positive integer`);
  }
  return parsed;
}

/**
 * Locks the single storage metadata row until the transaction commits or rolls back.
 *
 * @param trx - Active database transaction.
 * @returns The current storage revision number.
 */
export async function lockStorageRevision(
  trx: Transaction<PostgresDatabase>,
): Promise<number> {
  const row = await trx
    .selectFrom("system.storage_meta")
    .select("revision")
    .forUpdate()
    .executeTakeFirstOrThrow();
  return Number(row.revision);
}

/**
 * Increments the storage revision, inserts a database revision row, and sets
 * the session-local audit revision ID for trigger logging.
 *
 * @param trx - Active database transaction.
 * @param action - Revision action label recorded in `system.revisions`.
 * @returns The incremented storage revision number.
 */
export async function beginRevision(
  trx: Transaction<PostgresDatabase>,
  action: RevisionAction | string,
): Promise<number> {
  const result = await sql<{ revision: string | number }>`
    SELECT system.character_begin_revision(${action}) AS revision
  `.execute(trx);
  return Number(result.rows[0]?.revision ?? 0);
}

/**
 * Inserts a custom-scoped audit revision row and binds `risu.revision_id` for
 * the current transaction.
 *
 * @param trx - Active database transaction.
 * @param options - Revision metadata fields for `system.revisions`.
 * @returns The newly inserted audit revision ID.
 */
export async function beginAuditRevision(
  trx: Transaction<PostgresDatabase>,
  options: {
    storageRevision: number | null;
    databaseInitialized: boolean | null;
    scope: "database" | "cold-storage" | "restore";
    action: string;
    restoredFrom?: number | null;
  },
): Promise<number> {
  const row = await trx
    .insertInto("system.revisions")
    .values({
      id: undefined,
      storage_revision: options.storageRevision,
      database_initialized: options.databaseInitialized,
      scope: options.scope,
      action: options.action,
      restored_from_revision: options.restoredFrom ?? null,
      created_at: sql`now()`,
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  const revisionId = Number(row.id);
  await sql`SELECT set_config('risu.revision_id', ${String(revisionId)}, TRUE)`.execute(
    trx,
  );
  return revisionId;
}

/**
 * Lists recent storage revisions ordered by ID descending with audit change counts.
 *
 * @param db - Kysely database instance.
 * @param limit - Optional maximum number of revisions to return (capped at 500).
 * @returns Ordered list of revision summaries.
 */
export async function listRevisions(
  db: Kysely<PostgresDatabase>,
  limit?: number,
): Promise<NodePostgresRevision[]> {
  let parsedLimit: number | null = null;
  if (limit !== undefined && limit !== null) {
    const n = Number(limit);
    if (!Number.isSafeInteger(n) || n <= 0) {
      throw new PostgresPayloadError("limit must be a positive integer");
    }
    parsedLimit = Math.min(n, 500);
  }

  let query = db
    .selectFrom("system.revisions as revision")
    .leftJoin("system.audit_log as audit", "audit.revision_id", "revision.id")
    .select([
      "revision.id",
      "revision.storage_revision",
      "revision.database_initialized",
      "revision.scope",
      "revision.action",
      "revision.restored_from_revision",
      "revision.created_at",
      sql<number>`COUNT(audit.sequence)::integer`.as("change_count"),
    ])
    .groupBy("revision.id")
    .orderBy("revision.id", "desc");

  if (parsedLimit !== null) {
    query = query.limit(parsedLimit);
  }

  const rows = await query.execute();
  return rows.map((row) => ({
    id: Number(row.id),
    storage_revision:
      row.storage_revision === null ? null : Number(row.storage_revision),
    database_initialized: row.database_initialized,
    scope: row.scope,
    action: row.action,
    restored_from_revision:
      row.restored_from_revision === null
        ? null
        : Number(row.restored_from_revision),
    created_at: toIsoString(row.created_at),
    change_count: Number(row.change_count ?? 0),
  }));
}

interface RawAuditRow {
  sequence: string | number;
  revision_id?: string | number;
  table_name: string;
  operation: "INSERT" | "UPDATE" | "DELETE";
  before_row: unknown;
  after_row: unknown;
  recorded_at?: Date | string;
}

function mapAuditItem(row: RawAuditRow): NodePostgresAuditLogItem {
  return {
    sequence: Number(row.sequence),
    ...(row.revision_id !== undefined
      ? { revisionId: Number(row.revision_id) }
      : {}),
    tableName: row.table_name,
    operation: row.operation,
    beforeRow: isPlainRecord(row.before_row) ? row.before_row : null,
    afterRow: isPlainRecord(row.after_row) ? row.after_row : null,
    recordedAt: row.recorded_at ? toIsoString(row.recorded_at) : "",
  };
}

function summarizeTables(rows: readonly RawAuditRow[]): NodePostgresTableSummary[] {
  const byTable = new Map<string, NodePostgresTableSummary>();
  for (const row of rows) {
    let summary = byTable.get(row.table_name);
    if (!summary) {
      summary = {
        tableName: row.table_name,
        insertCount: 0,
        updateCount: 0,
        deleteCount: 0,
        totalCount: 0,
      };
      byTable.set(row.table_name, summary);
    }
    if (row.operation === "INSERT") summary.insertCount += 1;
    else if (row.operation === "UPDATE") summary.updateCount += 1;
    else if (row.operation === "DELETE") summary.deleteCount += 1;
    summary.totalCount += 1;
  }
  return Array.from(byTable.values());
}

/**
 * Fetches revision metadata, per-table summaries, and ordered audit log entries.
 *
 * @param db - Kysely database instance.
 * @param revisionId - Positive revision ID to inspect.
 * @returns Revision details, or `null` if the revision does not exist.
 */
export async function getRevisionDetails(
  db: Kysely<PostgresDatabase>,
  revisionId: number,
): Promise<NodePostgresRevisionDetails | null> {
  const id = assertPositiveRevisionId(revisionId);

  const revision = await db
    .selectFrom("system.revisions")
    .select([
      "id",
      "storage_revision",
      "database_initialized",
      "scope",
      "action",
      "restored_from_revision",
      "created_at",
    ])
    .where("id", "=", String(id))
    .executeTakeFirst();

  if (!revision) return null;

  const auditRows = await db
    .selectFrom("system.audit_log")
    .select([
      "sequence",
      "revision_id",
      "table_name",
      "operation",
      "before_row",
      "after_row",
      "recorded_at",
    ])
    .where("revision_id", "=", String(id))
    .orderBy("sequence", "asc")
    .execute();

  return {
    id: Number(revision.id),
    storage_revision:
      revision.storage_revision === null
        ? null
        : Number(revision.storage_revision),
    database_initialized: revision.database_initialized,
    scope: revision.scope,
    action: revision.action,
    restored_from_revision:
      revision.restored_from_revision === null
        ? null
        : Number(revision.restored_from_revision),
    created_at: toIsoString(revision.created_at),
    change_count: auditRows.length,
    tableSummaries: summarizeTables(auditRows),
    auditLogs: auditRows.map(mapAuditItem),
  };
}

/**
 * Computes audit log changes between two revisions grouped by table.
 *
 * @param db - Kysely database instance.
 * @param baseId - Base revision ID.
 * @param targetId - Target revision ID.
 * @returns Grouped diff between the two revisions, or `null` if either revision is missing.
 */
export async function getRevisionDiff(
  db: Kysely<PostgresDatabase>,
  baseId: number,
  targetId: number,
): Promise<NodePostgresRevisionDiff | null> {
  const parsedBase = assertPositiveRevisionId(baseId, "baseRevisionId");
  const parsedTarget = assertPositiveRevisionId(targetId, "targetRevisionId");

  const existing = await db
    .selectFrom("system.revisions")
    .select("id")
    .where("id", "in", [String(parsedBase), String(parsedTarget)])
    .execute();
  const existingIds = new Set(existing.map((row) => Number(row.id)));
  if (!existingIds.has(parsedBase) || !existingIds.has(parsedTarget)) {
    return null;
  }

  const minId = Math.min(parsedBase, parsedTarget);
  const maxId = Math.max(parsedBase, parsedTarget);

  const auditRows = await db
    .selectFrom("system.audit_log")
    .select([
      "sequence",
      "revision_id",
      "table_name",
      "operation",
      "before_row",
      "after_row",
      "recorded_at",
    ])
    .where("revision_id", ">", String(minId))
    .where("revision_id", "<=", String(maxId))
    .orderBy("sequence", "asc")
    .execute();

  const grouped = new Map<
    string,
    NodePostgresTableSummary & { entries: NodePostgresAuditLogItem[] }
  >();
  for (const row of auditRows) {
    let entry = grouped.get(row.table_name);
    if (!entry) {
      entry = {
        tableName: row.table_name,
        insertCount: 0,
        updateCount: 0,
        deleteCount: 0,
        totalCount: 0,
        entries: [],
      };
      grouped.set(row.table_name, entry);
    }
    if (row.operation === "INSERT") entry.insertCount += 1;
    else if (row.operation === "UPDATE") entry.updateCount += 1;
    else if (row.operation === "DELETE") entry.deleteCount += 1;
    entry.totalCount += 1;
    entry.entries.push(mapAuditItem(row));
  }

  return {
    baseRevisionId: parsedBase,
    targetRevisionId: parsedTarget,
    totalChanges: auditRows.length,
    tables: Array.from(grouped.values()),
  };
}

/**
 * Generates a dry-run preview of audit operations that would be reverted to
 * restore storage state to the target revision.
 *
 * @param db - Kysely database instance.
 * @param revisionId - Target revision ID to preview restoring to.
 * @returns Restore preview summary, or `null` if the revision does not exist.
 */
export async function previewRestoreRevision(
  db: Kysely<PostgresDatabase>,
  revisionId: number,
): Promise<NodePostgresRestorePreview | null> {
  const targetRevisionId = assertPositiveRevisionId(revisionId);

  const target = await db
    .selectFrom("system.revisions")
    .select("id")
    .where("id", "=", String(targetRevisionId))
    .executeTakeFirst();
  if (!target) return null;

  const latest = await db
    .selectFrom("system.revisions")
    .select("id")
    .orderBy("id", "desc")
    .limit(1)
    .executeTakeFirst();
  const currentRevisionId = latest ? Number(latest.id) : targetRevisionId;

  const auditRows = await db
    .selectFrom("system.audit_log")
    .select(["sequence", "table_name", "operation"])
    .where("revision_id", ">", String(targetRevisionId))
    .orderBy("sequence", "desc")
    .execute();

  let restoreInsertCount = 0;
  let restoreUpdateCount = 0;
  let restoreDeleteCount = 0;
  const affected = new Map<
    string,
    {
      tableName: string;
      revertedInserts: number;
      revertedUpdates: number;
      revertedDeletes: number;
      totalChanges: number;
    }
  >();

  for (const row of auditRows) {
    let table = affected.get(row.table_name);
    if (!table) {
      table = {
        tableName: row.table_name,
        revertedInserts: 0,
        revertedUpdates: 0,
        revertedDeletes: 0,
        totalChanges: 0,
      };
      affected.set(row.table_name, table);
    }
    if (row.operation === "INSERT") {
      restoreDeleteCount += 1;
      table.revertedInserts += 1;
    } else if (row.operation === "UPDATE") {
      restoreUpdateCount += 1;
      table.revertedUpdates += 1;
    } else if (row.operation === "DELETE") {
      restoreInsertCount += 1;
      table.revertedDeletes += 1;
    }
    table.totalChanges += 1;
  }

  return {
    targetRevisionId,
    currentRevisionId,
    revisionsToRevert: Math.max(0, currentRevisionId - targetRevisionId),
    totalOperations: auditRows.length,
    restoreInsertCount,
    restoreDeleteCount,
    restoreUpdateCount,
    affectedTables: Array.from(affected.values()),
  };
}

interface RestoreColumn {
  name: string;
  type: string;
  notNull: boolean;
}

interface RestoreTableMeta {
  columns: RestoreColumn[];
  primary: string[];
}

async function loadRestoreMetadata(
  trx: Transaction<PostgresDatabase>,
  tableNames: readonly string[],
): Promise<Map<string, RestoreTableMeta>> {
  if (tableNames.length === 0) return new Map();

  const result = await sql<{
    table_name: string;
    column_name: string;
    column_type: string;
    not_null: boolean;
    is_primary: boolean;
  }>`
    SELECT (namespace.nspname || '.' || class.relname) AS table_name,
           attribute.attname AS column_name,
           format_type(attribute.atttypid, attribute.atttypmod) AS column_type,
           attribute.attnotnull AS not_null,
           EXISTS (
             SELECT 1
             FROM pg_index AS idx
             WHERE idx.indrelid = class.oid
               AND idx.indisprimary
               AND attribute.attnum = ANY(idx.indkey::smallint[])
           ) AS is_primary
    FROM pg_class AS class
    JOIN pg_namespace AS namespace ON namespace.oid = class.relnamespace
    JOIN pg_attribute AS attribute ON attribute.attrelid = class.oid
    WHERE (namespace.nspname || '.' || class.relname) = ANY(${tableNames}::text[])
      AND attribute.attnum > 0
      AND NOT attribute.attisdropped
    ORDER BY namespace.nspname, class.relname, attribute.attnum
  `.execute(trx);

  const metadata = new Map<string, RestoreTableMeta>();
  for (const row of result.rows) {
    let table = metadata.get(row.table_name);
    if (!table) {
      table = { columns: [], primary: [] };
      metadata.set(row.table_name, table);
    }
    table.columns.push({
      name: row.column_name,
      type: row.column_type,
      notNull: Boolean(row.not_null),
    });
    if (row.is_primary) {
      table.primary.push(row.column_name);
    }
  }
  return metadata;
}

/**
 * Rolls back audited tables to the state at `revisionId` in a single deferred
 * transaction, recording a new `restore` revision.
 *
 * @param db - Kysely database instance.
 * @param revisionId - Target revision ID to restore to.
 * @returns The new storage revision and created restore revision ID.
 */
export async function restoreRevision(
  db: Kysely<PostgresDatabase>,
  revisionId: number,
): Promise<{ revision: number; revisionId: number }> {
  const targetRevisionId = assertPositiveRevisionId(revisionId);

  return db.transaction().execute(async (trx) => {
    await sql`SET CONSTRAINTS ALL DEFERRED`.execute(trx);

    const target = await trx
      .selectFrom("system.revisions")
      .select("id")
      .where("id", "=", String(targetRevisionId))
      .forShare()
      .executeTakeFirst();
    if (!target) {
      throw new PostgresPayloadError("The requested revision does not exist");
    }

    const currentStorageRevision = await lockStorageRevision(trx);
    const nextStorageRevision = currentStorageRevision + 1;

    const initializedRow = await trx
      .selectFrom("system.revisions")
      .select("database_initialized")
      .where("id", "<=", String(targetRevisionId))
      .where("database_initialized", "is not", null)
      .orderBy("id", "desc")
      .limit(1)
      .executeTakeFirst();
    const databaseInitialized = Boolean(
      initializedRow?.database_initialized ?? false,
    );

    const restoreRevisionId = await beginAuditRevision(trx, {
      storageRevision: nextStorageRevision,
      databaseInitialized,
      scope: "restore",
      action: "restore",
      restoredFrom: targetRevisionId,
    });

    const auditRows = await trx
      .selectFrom("system.audit_log")
      .select([
        "sequence",
        "table_name",
        "operation",
        "before_row",
        "after_row",
      ])
      .where("revision_id", ">", String(targetRevisionId))
      .where("revision_id", "<", String(restoreRevisionId))
      .orderBy("sequence", "desc")
      .execute();

    const uniqueTables = Array.from(
      new Set(auditRows.map((row) => row.table_name)),
    );
    const metadata = await loadRestoreMetadata(trx, uniqueTables);

    for (const event of auditRows) {
      const table = metadata.get(event.table_name);
      if (!table || table.primary.length === 0) {
        throw new Error(
          `Cannot restore unknown or keyless audit table: ${event.table_name}`,
        );
      }

      const quotedTable = sql.raw(quoteQualifiedIdentifier(event.table_name));
      if (event.operation === "INSERT") {
        const source = isPlainRecord(event.after_row) ? event.after_row : {};
        const conditions = table.primary.map((col) => {
          const colRef = sql.raw(quoteQualifiedIdentifier(col));
          const colMeta = table.columns.find((c) => c.name === col);
          const castType = colMeta ? sql.raw(colMeta.type) : sql.raw("text");
          return sql`${colRef} = ${source[col]}::${castType}`;
        });
        await sql`DELETE FROM ${quotedTable} WHERE ${sql.join(conditions, sql` AND `)}`.execute(
          trx,
        );
        continue;
      }

      const source = isPlainRecord(event.before_row) ? event.before_row : {};
      const colRefs = table.columns.map((c) =>
        sql.raw(quoteQualifiedIdentifier(c.name)),
      );
      const valExprs = table.columns.map((col) => {
        let value = source[col.name];
        if (col.type === "jsonb") {
          value =
            value === null && !col.notNull ? null : JSON.stringify(value);
        }
        return sql`${value}::${sql.raw(col.type)}`;
      });
      const pkRefs = table.primary.map((c) =>
        sql.raw(quoteQualifiedIdentifier(c)),
      );
      const updateCols = table.columns
        .map((c) => c.name)
        .filter((name) => !table.primary.includes(name));

      const conflictClause =
        updateCols.length === 0
          ? sql`DO NOTHING`
          : sql`DO UPDATE SET ${sql.join(
              updateCols.map((c) => {
                const q = sql.raw(quoteQualifiedIdentifier(c));
                return sql`${q} = EXCLUDED.${q}`;
              }),
              sql`, `,
            )}`;

      await sql`
        INSERT INTO ${quotedTable} (${sql.join(colRefs, sql`, `)})
        VALUES (${sql.join(valExprs, sql`, `)})
        ON CONFLICT (${sql.join(pkRefs, sql`, `)}) ${conflictClause}
      `.execute(trx);
    }

    await trx
      .updateTable("system.storage_meta")
      .set({
        revision: nextStorageRevision,
        initialized: databaseInitialized,
        updated_at: sql`now()`,
      })
      .where("singleton", "=", true)
      .execute();

    return {
      revision: nextStorageRevision,
      revisionId: restoreRevisionId,
    };
  });
}
