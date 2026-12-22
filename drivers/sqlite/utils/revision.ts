//TODO Files requiring code review
import type {
  NodePostgresAuditLogItem,
  NodePostgresRestorePreview,
  NodePostgresRevision,
  NodePostgresRevisionDetails,
  NodePostgresRevisionDiff,
  NodePostgresTableSummary,
} from "../../../shared/protocol/databaseApi.ts";
import type {
  JsonObject,
  JsonValue,
  SqlBindValue,
} from "../../../shared/protocol/json.ts";
import { parseJsonObject, parseJsonValue } from "../../../shared/protocol/jsonValue.ts";
import { StoragePayloadError } from "../../common/storageErrors.ts";
import { z } from "zod";
import { queryRows, type ISqliteExecutor } from "../adapters/executor.ts";
import {
  auditOperationSchema,
  idNumberRowSchema,
  revisionMetaRowSchema,
  revisionOnlyRowSchema,
  revisionScopeSchema,
} from "./rowSchemas.ts";

const revisionRowSchema = z.object({
  id: z.number(),
  storage_revision: z.number().nullable(),
  database_initialized: z.number().nullable(),
  scope: revisionScopeSchema,
  action: z.string(),
  restored_from_revision: z.number().nullable(),
  created_at: z.string(),
});
const revisionListRowSchema = revisionRowSchema.extend({
  change_count: z.number(),
});
const rawAuditRowSchema = z.object({
  sequence: z.number(),
  revision_id: z.number(),
  table_name: z.string(),
  operation: auditOperationSchema,
  before_row: z.string().nullable(),
  after_row: z.string().nullable(),
  recorded_at: z.string(),
});
const auditPreviewRowSchema = z.object({
  table_name: z.string(),
  operation: auditOperationSchema,
});
const dbInitRowSchema = z.object({
  database_initialized: z.number().nullable(),
});
const pragmaPkRowSchema = z.object({ name: z.string(), pk: z.number() });

const IDENTIFIER_REGEX = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function assertPositiveId(value: number, label = "revisionId"): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new StoragePayloadError(`${label} must be a positive integer`);
  }
  return n;
}

function quoteIdent(name: string): string {
  if (!IDENTIFIER_REGEX.test(name)) {
    throw new StoragePayloadError(`Invalid SQLite identifier: ${name}`);
  }
  return `"${name}"`;
}

function parseJsonRecord(raw: string | null): JsonObject | null {
  if (!raw) return null;
  try {
    return parseJsonObject(parseJsonValue(JSON.parse(raw)));
  } catch {
    return null;
  }
}

/**
 * Narrows an audited JSON value to a bindable scalar, falling back to `null` for objects or arrays.
 * 감사된 JSON 값을 바인딩 가능한 스칼라로 좁히며 객체나 배열은 `null`로 처리한다.
 */
function toBindValue(value: JsonValue | undefined): SqlBindValue {
  return typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
    ? value
    : null;
}

/**
 * Increments the singleton storage revision and inserts a revision log entry.
 *
 * @param tx - Active transactional SQLite executor.
 * @param action - Action label recorded in `revisions`.
 * @param scope - Revision scope (`"database"` or `"cold-storage"`).
 * @returns The new storage revision and created audit revision ID.
 */
export async function beginSqliteRevision(
  tx: ISqliteExecutor,
  action: string,
  scope: "database" | "cold-storage" = "database",
): Promise<{ storageRevision: number; revisionId: number }> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  let storageRevision: number | null = null;
  let initialized: number | null = null;

  if (scope === "database") {
    const metaRows = await queryRows(
      tx,
      revisionMetaRowSchema,
      "SELECT revision, initialized FROM storage_meta WHERE singleton = 1",
    );
    const current = Number(metaRows[0]?.revision ?? 0);
    storageRevision = current + 1;
    initialized = 1;
    await tx.execute(
      "UPDATE storage_meta SET revision = ?, initialized = 1, updated_at = ? WHERE singleton = 1",
      [storageRevision, nowMs],
    );
  }

  await tx.execute(
    `INSERT INTO revisions (storage_revision, database_initialized, scope, action, restored_from_revision, created_at)
     VALUES (?, ?, ?, ?, NULL, ?)`,
    [storageRevision, initialized, scope, action, nowIso],
  );
  const idRows = await queryRows(
    tx,
    idNumberRowSchema,
    "SELECT last_insert_rowid() AS id",
  );
  return {
    storageRevision: storageRevision ?? 0,
    revisionId: Number(idRows[0]?.id ?? 0),
  };
}

/**
 * Appends an audit log entry for a row mutation within a revision.
 *
 * @param tx - Active transactional SQLite executor.
 * @param revisionId - Owning revision ID.
 * @param tableName - Modified table name.
 * @param operation - Mutation type (`"INSERT"`, `"UPDATE"`, or `"DELETE"`).
 * @param beforeRow - Row snapshot before the mutation, or `null`.
 * @param afterRow - Row snapshot after the mutation, or `null`.
 */
export interface AuditEventInput {
  revisionId: number;
  tableName: string;
  operation: "INSERT" | "UPDATE" | "DELETE";
  beforeRow: JsonObject | null;
  afterRow: JsonObject | null;
}

export async function recordAuditEvent(
  tx: ISqliteExecutor,
  input: AuditEventInput,
): Promise<void> {
  await tx.execute(
    `INSERT INTO audit_log (revision_id, table_name, operation, before_row, after_row, recorded_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      input.revisionId,
      input.tableName,
      input.operation,
      input.beforeRow ? JSON.stringify(input.beforeRow) : null,
      input.afterRow ? JSON.stringify(input.afterRow) : null,
      new Date().toISOString(),
    ],
  );
}

/**
 * Lists recent storage revisions ordered by ID descending with audit change counts.
 *
 * @param db - SQLite executor.
 * @param limit - Optional maximum number of revisions to return (capped at 500).
 * @returns Ordered revision summaries.
 */
export async function listRevisions(
  db: ISqliteExecutor,
  limit?: number,
): Promise<NodePostgresRevision[]> {
  let sql = `
    SELECT r.id, r.storage_revision, r.database_initialized, r.scope, r.action,
           r.restored_from_revision, r.created_at,
           COUNT(a.sequence) AS change_count
    FROM revisions r
    LEFT JOIN audit_log a ON a.revision_id = r.id
    GROUP BY r.id
    ORDER BY r.id DESC
  `;
  const params: SqlBindValue[] = [];
  if (limit !== undefined) {
    const parsed = Number(limit);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      throw new StoragePayloadError("limit must be a positive integer");
    }
    sql += " LIMIT ?";
    params.push(Math.min(parsed, 500));
  }

  const rows = await queryRows(db, revisionListRowSchema, sql, params);

  return rows.map((row) => ({
    id: Number(row.id),
    storage_revision:
      row.storage_revision === null ? null : Number(row.storage_revision),
    database_initialized:
      row.database_initialized === null
        ? null
        : Boolean(row.database_initialized),
    scope: row.scope,
    action: row.action,
    restored_from_revision:
      row.restored_from_revision === null
        ? null
        : Number(row.restored_from_revision),
    created_at: row.created_at,
    change_count: Number(row.change_count),
  }));
}

interface RawAuditRow {
  sequence: number;
  revision_id: number;
  table_name: string;
  operation: "INSERT" | "UPDATE" | "DELETE";
  before_row: string | null;
  after_row: string | null;
  recorded_at: string;
}

function mapAuditRow(row: RawAuditRow): NodePostgresAuditLogItem {
  return {
    sequence: Number(row.sequence),
    revisionId: Number(row.revision_id),
    tableName: row.table_name,
    operation: row.operation,
    beforeRow: parseJsonRecord(row.before_row),
    afterRow: parseJsonRecord(row.after_row),
    recordedAt: row.recorded_at,
  };
}

function summarizeAuditRows(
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
    if (row.operation === "INSERT") summary.insertCount += 1;
    else if (row.operation === "UPDATE") summary.updateCount += 1;
    else summary.deleteCount += 1;
    summary.totalCount += 1;
  }
  return Array.from(byTable.values());
}

/**
 * Fetches revision metadata, per-table summaries, and ordered audit log entries.
 *
 * @param db - SQLite executor.
 * @param revisionId - Positive revision ID.
 * @returns Revision details, or `null` if not found.
 */
export async function getRevisionDetails(
  db: ISqliteExecutor,
  revisionId: number,
): Promise<NodePostgresRevisionDetails | null> {
  const id = assertPositiveId(revisionId);
  const revRows = await queryRows(
    db,
    revisionRowSchema,
    "SELECT * FROM revisions WHERE id = ?",
    [id],
  );
  if (revRows.length === 0) return null;

  const rev = revRows[0];
  const auditRows = await queryRows(
    db,
    rawAuditRowSchema,
    "SELECT * FROM audit_log WHERE revision_id = ? ORDER BY sequence ASC",
    [id],
  );

  return {
    id: Number(rev.id),
    storage_revision:
      rev.storage_revision === null ? null : Number(rev.storage_revision),
    database_initialized:
      rev.database_initialized === null
        ? null
        : Boolean(rev.database_initialized),
    scope: rev.scope,
    action: rev.action,
    restored_from_revision:
      rev.restored_from_revision === null
        ? null
        : Number(rev.restored_from_revision),
    created_at: rev.created_at,
    change_count: auditRows.length,
    tableSummaries: summarizeAuditRows(auditRows),
    auditLogs: auditRows.map(mapAuditRow),
  };
}

/**
 * Computes audit log changes between two revisions grouped by table.
 *
 * @param db - SQLite executor.
 * @param baseId - Base revision ID.
 * @param targetId - Target revision ID.
 * @returns Grouped diff, or `null` if either revision does not exist.
 */
export async function getRevisionDiff(
  db: ISqliteExecutor,
  baseId: number,
  targetId: number,
): Promise<NodePostgresRevisionDiff | null> {
  const base = assertPositiveId(baseId, "baseRevisionId");
  const target = assertPositiveId(targetId, "targetRevisionId");

  const existing = await queryRows(
    db,
    idNumberRowSchema,
    "SELECT id FROM revisions WHERE id IN (?, ?)",
    [base, target],
  );
  const ids = new Set(existing.map((r) => Number(r.id)));
  if (!ids.has(base) || !ids.has(target)) return null;

  const minId = Math.min(base, target);
  const maxId = Math.max(base, target);
  const auditRows = await queryRows(
    db,
    rawAuditRowSchema,
    "SELECT * FROM audit_log WHERE revision_id > ? AND revision_id <= ? ORDER BY sequence ASC",
    [minId, maxId],
  );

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
    else entry.deleteCount += 1;
    entry.totalCount += 1;
    entry.entries.push(mapAuditRow(row));
  }

  return {
    baseRevisionId: base,
    targetRevisionId: target,
    totalChanges: auditRows.length,
    tables: Array.from(grouped.values()),
  };
}

/**
 * Generates a dry-run preview of audit operations that would be reverted to
 * restore storage state to `revisionId`.
 *
 * @param db - SQLite executor.
 * @param revisionId - Target revision ID.
 * @returns Restore preview summary, or `null` if the revision does not exist.
 */
type RestorePreviewTable = NodePostgresRestorePreview["affectedTables"][number];

function createRestorePreviewTable(tableName: string): RestorePreviewTable {
  return {
    tableName,
    revertedInserts: 0,
    revertedUpdates: 0,
    revertedDeletes: 0,
    totalChanges: 0,
  };
}

function addRestorePreviewOperation(
  table: RestorePreviewTable,
  operation: "INSERT" | "UPDATE" | "DELETE",
): void {
  if (operation === "INSERT") table.revertedInserts += 1;
  else if (operation === "UPDATE") table.revertedUpdates += 1;
  else table.revertedDeletes += 1;
  table.totalChanges += 1;
}

export async function previewRestoreRevision(
  db: ISqliteExecutor,
  revisionId: number,
): Promise<NodePostgresRestorePreview | null> {
  const targetId = assertPositiveId(revisionId);
  const targetRows = await queryRows(
    db,
    idNumberRowSchema,
    "SELECT id FROM revisions WHERE id = ?",
    [targetId],
  );
  if (targetRows.length === 0) return null;

  const latestRows = await queryRows(
    db,
    idNumberRowSchema,
    "SELECT id FROM revisions ORDER BY id DESC LIMIT 1",
  );
  const currentId = latestRows[0] ? Number(latestRows[0].id) : targetId;
  const auditRows = await queryRows(
    db,
    auditPreviewRowSchema,
    "SELECT table_name, operation FROM audit_log WHERE revision_id > ? ORDER BY sequence DESC",
    [targetId],
  );

  const affected = new Map<string, RestorePreviewTable>();
  let restoreInsertCount = 0;
  let restoreUpdateCount = 0;
  let restoreDeleteCount = 0;
  for (const row of auditRows) {
    let table = affected.get(row.table_name);
    if (!table) {
      table = createRestorePreviewTable(row.table_name);
      affected.set(row.table_name, table);
    }
    addRestorePreviewOperation(table, row.operation);
    if (row.operation === "INSERT") restoreDeleteCount += 1;
    if (row.operation === "UPDATE") restoreUpdateCount += 1;
    if (row.operation === "DELETE") restoreInsertCount += 1;
  }

  return {
    targetRevisionId: targetId,
    currentRevisionId: currentId,
    revisionsToRevert: Math.max(0, currentId - targetId),
    totalOperations: auditRows.length,
    restoreInsertCount,
    restoreDeleteCount,
    restoreUpdateCount,
    affectedTables: Array.from(affected.values()),
  };
}

/**
 * Rolls back audited tables to the state at `revisionId` inside an atomic transaction.
 *
 * @param db - SQLite executor.
 * @param revisionId - Target revision ID to restore to.
 * @returns New storage revision and restore revision ID.
 */
interface RestoreRevisionContext {
  nextStorageRevision: number;
  dbInit: number;
  restoreRevId: number;
  auditRows: RawAuditRow[];
}

async function loadRestoreContext(
  tx: ISqliteExecutor,
  targetId: number,
): Promise<RestoreRevisionContext> {
  const targetRows = await queryRows(
    tx,
    idNumberRowSchema,
    "SELECT id FROM revisions WHERE id = ?",
    [targetId],
  );
  if (targetRows.length === 0) {
    throw new StoragePayloadError("The requested revision does not exist");
  }

  const metaRows = await queryRows(
    tx,
    revisionOnlyRowSchema,
    "SELECT revision FROM storage_meta WHERE singleton = 1",
  );
  const nextStorageRevision = Number(metaRows[0].revision) + 1;
  const initRows = await queryRows(
    tx,
    dbInitRowSchema,
    `SELECT database_initialized FROM revisions
     WHERE id <= ? AND database_initialized IS NOT NULL
     ORDER BY id DESC LIMIT 1`,
    [targetId],
  );
  const dbInit = Number(initRows[0].database_initialized ?? 0);

  await tx.execute(
    `INSERT INTO revisions (storage_revision, database_initialized, scope, action, restored_from_revision, created_at)
     VALUES (?, ?, 'restore', 'restore', ?, ?)`,
    [nextStorageRevision, dbInit, targetId, new Date().toISOString()],
  );
  const idRows = await queryRows(
    tx,
    idNumberRowSchema,
    "SELECT last_insert_rowid() AS id",
  );
  const restoreRevId = Number(idRows[0].id);
  const auditRows = await queryRows(
    tx,
    rawAuditRowSchema,
    "SELECT * FROM audit_log WHERE revision_id > ? AND revision_id < ? ORDER BY sequence DESC",
    [targetId, restoreRevId],
  );
  return { nextStorageRevision, dbInit, restoreRevId, auditRows };
}

async function primaryKeyColumns(
  tx: ISqliteExecutor,
  table: string,
  cache: Map<string, string[]>,
): Promise<string[]> {
  const cached = cache.get(table);
  if (cached) return cached;
  const pragma = await queryRows(
    tx,
    pragmaPkRowSchema,
    `PRAGMA table_info(${quoteIdent(table)})`,
  );
  const columns = pragma
    .filter((column) => column.pk > 0)
    .sort((a, b) => a.pk - b.pk)
    .map((column) => column.name);
  cache.set(table, columns);
  return columns;
}

async function deleteRestoredInsert(
  tx: ISqliteExecutor,
  event: RawAuditRow,
  pkCols: readonly string[],
): Promise<void> {
  const after = parseJsonRecord(event.after_row) ?? {};
  const where = pkCols.map((column) => `${quoteIdent(column)} = ?`).join(" AND ");
  await tx.execute(
    `DELETE FROM ${quoteIdent(event.table_name)} WHERE ${where}`,
    pkCols.map((column) => toBindValue(after[column])),
  );
}

async function replaceRestoredRow(
  tx: ISqliteExecutor,
  event: RawAuditRow,
): Promise<void> {
  const before = parseJsonRecord(event.before_row) ?? {};
  const columns = Object.keys(before);
  if (columns.length === 0) return;
  const columnSql = columns.map(quoteIdent).join(", ");
  const placeholders = columns.map(() => "?").join(", ");
  await tx.execute(
    `INSERT OR REPLACE INTO ${quoteIdent(event.table_name)} (${columnSql}) VALUES (${placeholders})`,
    columns.map((column) => toBindValue(before[column])),
  );
}

async function restoreAuditEvents(
  tx: ISqliteExecutor,
  auditRows: readonly RawAuditRow[],
): Promise<void> {
  const pkCache = new Map<string, string[]>();
  for (const event of auditRows) {
    const pkCols = await primaryKeyColumns(tx, event.table_name, pkCache);
    if (pkCols.length === 0) continue;
    if (event.operation === "INSERT") {
      await deleteRestoredInsert(tx, event, pkCols);
    } else {
      await replaceRestoredRow(tx, event);
    }
  }
}

export async function restoreRevision(
  db: ISqliteExecutor,
  revisionId: number,
): Promise<{ revision: number; revisionId: number }> {
  const targetId = assertPositiveId(revisionId);

  return db.transaction(async (tx) => {
    const context = await loadRestoreContext(tx, targetId);
    await restoreAuditEvents(tx, context.auditRows);
    await tx.execute(
      "UPDATE storage_meta SET revision = ?, initialized = ?, updated_at = ? WHERE singleton = 1",
      [context.nextStorageRevision, context.dbInit, Date.now()],
    );
    return {
      revision: context.nextStorageRevision,
      revisionId: context.restoreRevId,
    };
  });
}
