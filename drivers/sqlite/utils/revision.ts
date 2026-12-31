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
import type { AuditRowSnapshot } from "../../../shared/protocol/tables/system.ts";
import { PostgresPayloadError } from "../../common/storageErrors.ts";
import type { PostgresDatabase } from "../kysely/type.ts";
import {
  COLUMN_KINDS_BY_TABLE,
  TABLE_COLUMNS,
  TABLE_PRIMARY_KEYS,
  toSqliteTableName,
  type RelationalColumnKind,
} from "../kysely/schemaMetadata.ts";
import {
  setSqliteAuditRevisionId,
  sqliteLastInsertId,
  sqliteNow,
} from "../kysely/sqlHelpers.ts";

//TODO 이를 까먹지 않게 누락될 경우 컴파일 오류 뜨도록 하기 (100% 까먹을듯)
export type RevisionAction =
  | "commit"
  | "replace"
  | "character:create"
  | "character:update"
  | "character:delete"
  | "group:create"
  | "group:update"
  | "group:delete"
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

/**
 * Reads a column value from an audited row snapshot.
 * 감사 행 스냅샷에서 컬럼 값을 읽는다.
 *
 * @param row - Row snapshot, or `null` when absent. 행 스냅샷(없으면 `null`).
 * @param column - Column name to read. 읽을 컬럼 이름.
 * @returns Column value, or `undefined` when missing. 컬럼 값(없으면 `undefined`).
 */
function readRowColumn(row: AuditRowSnapshot | null, column: string): unknown {
  if (row === null) return undefined;
  for (const [key, value] of Object.entries(row)) {
    if (key === column) return value;
  }
  return undefined;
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
    .executeTakeFirstOrThrow();
  return Number(row.revision);
}

/**
 * Increments the storage revision, inserts a database revision row, and sets
 * the session-local audit revision ID for trigger logging.
 * 스토리지 리비전을 증가시키고 데이터베이스 리비전 행을 삽입한 뒤 감사 리비전 ID를 설정한다.
 *
 * @param trx - Active database transaction. 활성 데이터베이스 트랜잭션.
 * @param action - Revision action label recorded in `system.revisions`. `system.revisions`에 기록할 리비전 작업 레이블.
 * @returns The incremented storage revision number. 증가된 스토리지 리비전 번호.
 */
export async function beginRevision(
  trx: Transaction<PostgresDatabase>,
  action: RevisionAction | string,
): Promise<number> {
  await trx
    .updateTable("system.storage_meta")
    .set((eb) => ({
      revision: sql<string>`${eb.ref("revision")} + 1`,
      initialized: true,
      updated_at: sqliteNow(),
    }))
    .where("singleton", "=", true)
    .execute();

  const meta = await trx
    .selectFrom("system.storage_meta")
    .select(["revision", "initialized"])
    .where("singleton", "=", true)
    .executeTakeFirstOrThrow();
  const nextRevision = Number(meta.revision);

  await beginAuditRevision(trx, {
    storageRevision: nextRevision,
    databaseInitialized: Boolean(meta.initialized),
    scope: "database",
    action,
    restoredFrom: null,
  });

  return nextRevision;
}

/**
 * Inserts a custom-scoped audit revision row and binds the active audit revision ID
 * inside `system__audit_context`.
 * 커스텀 범위 감사 리비전 행을 삽입하고 `system__audit_context`에 활성 감사 리비전 ID를 저장한다.
 *
 * @param trx - Active database transaction. 활성 데이터베이스 트랜잭션.
 * @param options - Revision metadata fields for `system.revisions`. `system.revisions` 리비전 메타데이터 필드.
 * @returns The newly inserted audit revision ID. 새로 삽입된 감사 리비전 ID.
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
  await trx
    .insertInto("system.revisions")
    .values({
      storage_revision: options.storageRevision,
      database_initialized: options.databaseInitialized,
      scope: options.scope,
      action: options.action,
      restored_from_revision: options.restoredFrom ?? null,
      created_at: sqliteNow(),
    })
    .execute();

  const revisionId = await sqliteLastInsertId(trx);
  await setSqliteAuditRevisionId(trx, revisionId);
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
  if (limit !== undefined) {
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
      sql<number>`COUNT(audit.sequence)`.as("change_count"),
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
    change_count: Number(row.change_count),
  }));
}

interface RawAuditRow {
  sequence: string | number;
  revision_id?: string | number;
  table_name: string;
  operation: "INSERT" | "UPDATE" | "DELETE";
  before_row: AuditRowSnapshot | null;
  after_row: AuditRowSnapshot | null;
  recorded_at?: Date | string;
}

/** Counter field of one audit operation kind. */
type AuditOperationCounter = "insertCount" | "updateCount" | "deleteCount";

/** Counter field incremented for each audit operation kind. */
const OPERATION_COUNTERS: {
  [K in RawAuditRow["operation"]]: AuditOperationCounter;
} = {
  INSERT: "insertCount",
  UPDATE: "updateCount",
  DELETE: "deleteCount",
};

function mapAuditItem(row: RawAuditRow): NodePostgresAuditLogItem {
  return {
    sequence: Number(row.sequence),
    ...(row.revision_id !== undefined
      ? { revisionId: Number(row.revision_id) }
      : {}),
    tableName: row.table_name,
    operation: row.operation,
    beforeRow: row.before_row,
    afterRow: row.after_row,
    recordedAt: row.recorded_at ? toIsoString(row.recorded_at) : "",
  };
}

function summarizeTables(
  rows: readonly RawAuditRow[],
): NodePostgresTableSummary[] {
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
    summary[OPERATION_COUNTERS[row.operation]] += 1;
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

/** Diff group of one table between two revisions. */
type RevisionDiffGroup = NodePostgresTableSummary & {
  entries: NodePostgresAuditLogItem[];
};

/** Groups audit rows by table, counting each operation kind. */
function groupAuditRows(
  auditRows: readonly RawAuditRow[],
): Map<string, RevisionDiffGroup> {
  const grouped = new Map<string, RevisionDiffGroup>();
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
    entry[OPERATION_COUNTERS[row.operation]] += 1;
    entry.totalCount += 1;
    entry.entries.push(mapAuditItem(row));
  }
  return grouped;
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

  const grouped = groupAuditRows(auditRows);

  return {
    baseRevisionId: parsedBase,
    targetRevisionId: parsedTarget,
    totalChanges: auditRows.length,
    tables: Array.from(grouped.values()),
  };
}

/** Aggregated revert counters of one restore preview. */
type RestorePreviewAggregates = {
  restoreInsertCount: number;
  restoreDeleteCount: number;
  restoreUpdateCount: number;
  affected: Map<
    string,
    {
      tableName: string;
      revertedInserts: number;
      revertedUpdates: number;
      revertedDeletes: number;
      totalChanges: number;
    }
  >;
};

/** Aggregates revert counters per table for the restore preview. */
function aggregateRestorePreview(
  auditRows: readonly { table_name: string; operation: RawAuditRow["operation"] }[],
): RestorePreviewAggregates {
  const aggregates: RestorePreviewAggregates = {
    restoreInsertCount: 0,
    restoreDeleteCount: 0,
    restoreUpdateCount: 0,
    affected: new Map(),
  };

  for (const row of auditRows) {
    let table = aggregates.affected.get(row.table_name);
    if (!table) {
      table = {
        tableName: row.table_name,
        revertedInserts: 0,
        revertedUpdates: 0,
        revertedDeletes: 0,
        totalChanges: 0,
      };
      aggregates.affected.set(row.table_name, table);
    }
    switch (row.operation) {
      case "INSERT":
        aggregates.restoreDeleteCount += 1;
        table.revertedInserts += 1;
        break;
      case "UPDATE":
        aggregates.restoreUpdateCount += 1;
        table.revertedUpdates += 1;
        break;
      default:
        aggregates.restoreInsertCount += 1;
        table.revertedDeletes += 1;
        break;
    }
    table.totalChanges += 1;
  }
  return aggregates;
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

  const aggregates = aggregateRestorePreview(auditRows);

  return {
    targetRevisionId,
    currentRevisionId,
    revisionsToRevert: Math.max(0, currentRevisionId - targetRevisionId),
    totalOperations: auditRows.length,
    restoreInsertCount: aggregates.restoreInsertCount,
    restoreDeleteCount: aggregates.restoreDeleteCount,
    restoreUpdateCount: aggregates.restoreUpdateCount,
    affectedTables: Array.from(aggregates.affected.values()),
  };
}

interface RestoreColumn {
  name: string;
  kind: RelationalColumnKind | undefined;
}

interface RestoreTableMeta {
  sqliteTable: string;
  columns: RestoreColumn[];
  primary: string[];
}

/**
 * Resolves column and primary-key metadata for audited tables from generated schema metadata.
 * 생성된 스키마 메타데이터에서 감사 대상 테이블의 컬럼 및 기본 키 메타데이터를 조회한다.
 *
 * @param tableNames - Qualified `schema.table` names. 정규화된 `schema.table` 이름 목록.
 * @returns Map of table name to SQLite restore metadata. 테이블 이름별 SQLite 복원 메타데이터 맵.
 */
function loadRestoreMetadata(
  tableNames: readonly string[],
): Map<string, RestoreTableMeta> {
  const metadata = new Map<string, RestoreTableMeta>();
  for (const tableName of tableNames) {
    if (
      !Object.hasOwn(TABLE_COLUMNS, tableName) ||
      !Object.hasOwn(TABLE_PRIMARY_KEYS, tableName)
    ) {
      continue;
    }
    const columns = TABLE_COLUMNS[tableName];
    const primary = TABLE_PRIMARY_KEYS[tableName];
    const kinds = Object.hasOwn(COLUMN_KINDS_BY_TABLE, tableName)
      ? COLUMN_KINDS_BY_TABLE[tableName]
      : undefined;
    metadata.set(tableName, {
      sqliteTable: toSqliteTableName(tableName),
      columns: columns.map((name) => ({
        name,
        kind: kinds?.[name],
      })),
      primary: [...primary],
    });
  }
  return metadata;
}

/**
 * Converts a parsed audit JSON field value into a SQLite bind parameter.
 * 파싱된 감사 JSON 필드 값을 SQLite 바인드 파라미터로 변환한다.
 *
 * @param value - Audit row field value. 감사 행 필드 값.
 * @param kind - Optional column coercion kind. 선택적 컬럼 변환 종류.
 * @returns SQLite-compatible bind value. SQLite 호환 바인드 값.
 */
function toRestoreBindValue(
  value: unknown,
  kind: RelationalColumnKind | undefined,
): string | number | null {
  if (value === null || value === undefined) return null;
  if (kind === "json") {
    return typeof value === "string" ? value : JSON.stringify(value);
  }
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number" || typeof value === "string") return value;
  return JSON.stringify(value);
}

/** Restore bookkeeping loaded inside one restore transaction. */
type RestoreContext = {
  nextStorageRevision: number;
  databaseInitialized: boolean;
  restoreRevisionId: number;
};

/** Locks storage, resolves initialization state and opens the audit revision. */
async function loadRestoreContext(
  trx: Transaction<PostgresDatabase>,
  targetRevisionId: number,
): Promise<RestoreContext> {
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

  return { nextStorageRevision, databaseInitialized, restoreRevisionId };
}

/** Audit row of one restore event. */
type RestoreAuditEvent = {
  table_name: string;
  operation: "INSERT" | "UPDATE" | "DELETE";
  before_row: AuditRowSnapshot | null;
  after_row: AuditRowSnapshot | null;
};

/** Deletes the row an INSERT audit event added after the target revision. */
async function deleteRestoredInsert(
  trx: Transaction<PostgresDatabase>,
  event: RestoreAuditEvent,
  table: RestoreTableMeta,
): Promise<void> {
  const conditions = table.primary.map((col) => {
    const colRef = sql.raw(quoteQualifiedIdentifier(col));
    const colMeta = table.columns.find((c) => c.name === col);
    const value = toRestoreBindValue(
      readRowColumn(event.after_row, col),
      colMeta?.kind,
    );
    return sql`${colRef} = ${value}`;
  });
  const quotedTable = sql.raw(quoteQualifiedIdentifier(table.sqliteTable));
  await sql`DELETE FROM ${quotedTable} WHERE ${sql.join(conditions, sql` AND `)}`.execute(
    trx,
  );
}

/** Upserts the pre-image row of one UPDATE/DELETE audit event. */
async function upsertRestoredRow(
  trx: Transaction<PostgresDatabase>,
  event: RestoreAuditEvent,
  table: RestoreTableMeta,
): Promise<void> {
  const colRefs = table.columns.map((c) =>
    sql.raw(quoteQualifiedIdentifier(c.name)),
  );
  const valExprs = table.columns.map(
    (col) =>
      sql`${toRestoreBindValue(readRowColumn(event.before_row, col.name), col.kind)}`,
  );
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
            return sql`${q} = excluded.${q}`;
          }),
          sql`, `,
        )}`;

  const quotedTable = sql.raw(quoteQualifiedIdentifier(table.sqliteTable));
  await sql`
    INSERT INTO ${quotedTable} (${sql.join(colRefs, sql`, `)})
    VALUES (${sql.join(valExprs, sql`, `)})
    ON CONFLICT (${sql.join(pkRefs, sql`, `)}) ${conflictClause}
  `.execute(trx);
}

/** Reverts one audit event by deleting or upserting its row. */
async function restoreAuditEvent(
  trx: Transaction<PostgresDatabase>,
  event: RestoreAuditEvent,
  metadata: Map<string, RestoreTableMeta>,
): Promise<void> {
  const table = metadata.get(event.table_name);
  if (!table || table.primary.length === 0) {
    throw new Error(
      `Cannot restore unknown or keyless audit table: ${event.table_name}`,
    );
  }
  if (event.operation === "INSERT") {
    await deleteRestoredInsert(trx, event, table);
    return;
  }
  await upsertRestoredRow(trx, event, table);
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
    await sql`PRAGMA defer_foreign_keys = ON`.execute(trx);

    const target = await trx
      .selectFrom("system.revisions")
      .select("id")
      .where("id", "=", String(targetRevisionId))
      .executeTakeFirst();
    if (!target) {
      throw new PostgresPayloadError("The requested revision does not exist");
    }

    const context = await loadRestoreContext(trx, targetRevisionId);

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
      .where("revision_id", "<", String(context.restoreRevisionId))
      .orderBy("sequence", "desc")
      .execute();

    const uniqueTables = Array.from(
      new Set(auditRows.map((row) => row.table_name)),
    );
    const metadata = loadRestoreMetadata(uniqueTables);

    for (const event of auditRows) {
      await restoreAuditEvent(trx, event, metadata);
    }

    await trx
      .updateTable("system.storage_meta")
      .set({
        revision: context.nextStorageRevision,
        initialized: context.databaseInitialized,
        updated_at: sqliteNow(),
      })
      .where("singleton", "=", true)
      .execute();

    return {
      revision: context.nextStorageRevision,
      revisionId: context.restoreRevisionId,
    };
  });
}
