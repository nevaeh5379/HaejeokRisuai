//TODO Files requiring code review
import type {
  NodePostgresBotChatStats,
  NodePostgresColumnInfo,
  NodePostgresTableData,
  NodePostgresTableInfo,
  NodePostgresTokenUsage,
} from "../../../shared/protocol/databaseApi.ts";
import type { JsonObject, SqlBindValue } from "../../../shared/protocol/json.ts";
import { StoragePayloadError } from "../../common/storageErrors.ts";
import type { ISqliteExecutor } from "../adapters/executor.ts";

const IDENTIFIER_REGEX = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const MAX_ROWS = 500;
const BOT_CHAT_STATS_SQL = `
    WITH session_counts AS (
      SELECT ch.character_id,
             ch.id AS chat_id,
             COUNT(m.id) AS session_msgs,
             MAX(m.sent_time) AS max_sent_time,
             MAX(ch.last_message_time) AS last_msg_time
      FROM chats ch
      LEFT JOIN messages m ON m.chat_id = ch.id
      GROUP BY ch.character_id, ch.id
    ),
    char_msg_stats AS (
      SELECT ch.character_id,
             COUNT(m.id) AS total_messages,
             SUM(CASE WHEN m.role = 'user' THEN 1 ELSE 0 END) AS user_messages,
             SUM(CASE WHEN m.role = 'char' THEN 1 ELSE 0 END) AS bot_messages,
             AVG(CASE WHEN m.role = 'char' AND m.content_text IS NOT NULL THEN LENGTH(m.content_text) END) AS avg_bot_len,
             AVG(CASE WHEN m.role = 'user' AND m.content_text IS NOT NULL THEN LENGTH(m.content_text) END) AS avg_user_len
      FROM chats ch
      JOIN messages m ON m.chat_id = ch.id
      GROUP BY ch.character_id
    )
    SELECT c.id, c.name, c.image, c.kind,
           COUNT(sc.chat_id) AS total_sessions,
           COALESCE(cms.total_messages, 0) AS total_messages,
           COALESCE(cms.user_messages, 0) AS user_messages,
           COALESCE(cms.bot_messages, 0) AS bot_messages,
           COALESCE(MAX(sc.session_msgs), 0) AS longest_session_messages,
           COALESCE(MAX(sc.max_sent_time), MAX(sc.last_msg_time), c.last_interaction_time) AS last_active_date,
           ROUND(COALESCE(cms.avg_bot_len, 0)) AS avg_bot_len,
           ROUND(COALESCE(cms.avg_user_len, 0)) AS avg_user_len
    FROM characters c
    LEFT JOIN session_counts sc ON sc.character_id = c.id
    LEFT JOIN char_msg_stats cms ON cms.character_id = c.id
    GROUP BY c.id
    ORDER BY c.position ASC, c.id ASC
  `;

function assertIdent(value: string, label: string): string {
  if (typeof value !== "string" || !IDENTIFIER_REGEX.test(value)) {
    throw new StoragePayloadError(`Invalid ${label}: ${value}`);
  }
  return value;
}

/**
 * Lists all user SQLite tables and their exact row counts.
 *
 * @param db - SQLite executor.
 * @returns Table metadata ordered by table name.
 */
export async function listExplorerTables(
  db: ISqliteExecutor,
): Promise<NodePostgresTableInfo[]> {
  const rows = await db.query<{ name: string }>(
    `SELECT name FROM sqlite_master
     WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
     ORDER BY name ASC`,
  );

  const result: NodePostgresTableInfo[] = [];
  for (const row of rows) {
    const name = assertIdent(row.name, "table name");
    const countRows = await db.query<{ count: number }>(
      `SELECT COUNT(*) AS count FROM "${name}"`,
    );
    result.push({ name, rowCount: Number(countRows[0]?.count ?? 0) });
  }
  return result;
}

/**
 * Fetches paged, optionally filtered and sorted rows for a SQLite table.
 *
 * @param db - SQLite executor.
 * @param table - Table name.
 * @param options - Pagination, sorting, search filter, and column selection.
 * @returns Table column metadata, rows, and total row count.
 */
interface ExplorerOptions {
  offset?: number;
  limit?: number;
  sortColumn?: string;
  sortOrder?: "asc" | "desc";
  search?: string;
  columns?: string[];
}

function resolveVisibleColumns(
  allColumns: readonly NodePostgresColumnInfo[],
  selected: string[] | undefined,
): NodePostgresColumnInfo[] {
  if (selected === undefined) return [...allColumns];
  if (selected.length === 0) {
    throw new StoragePayloadError("column list must not be empty");
  }
  const allowed = new Set(
    selected.map((name) => assertIdent(name, "column name")),
  );
  return allColumns.filter((column) => allowed.has(column.name));
}

function resolveWindow(options: ExplorerOptions): {
  offset: number;
  limit: number;
} {
  const parsedOffset = Number.parseInt(String(options.offset ?? 0), 10);
  const parsedLimit = Number.parseInt(String(options.limit ?? 50), 10);
  return {
    offset:
      Number.isSafeInteger(parsedOffset) && parsedOffset >= 0
        ? parsedOffset
        : 0,
    limit: Number.isSafeInteger(parsedLimit)
      ? Math.min(Math.max(parsedLimit, 1), MAX_ROWS)
      : 50,
  };
}

function resolveSort(
  columns: readonly NodePostgresColumnInfo[],
  options: ExplorerOptions,
): { column: string; order: string } {
  const column = options.sortColumn ?? columns[0].name;
  if (!columns.some((item) => item.name === column)) {
    throw new StoragePayloadError("sort column was not found in the table");
  }
  return { column, order: options.sortOrder === "desc" ? "DESC" : "ASC" };
}

function buildSearchFilter(
  columns: readonly NodePostgresColumnInfo[],
  options: ExplorerOptions,
): { sql: string; params: SqlBindValue[] } {
  const search = options.search;
  if (typeof search !== "string" || !search.trim()) return { sql: "", params: [] };
  const pattern = `%${search.trim().toLowerCase().slice(0, 200)}%`;
  return {
    sql: ` WHERE (${columns
      .map((column) => `LOWER(CAST("${column.name}" AS TEXT)) LIKE ?`)
      .join(" OR ")})`,
    params: columns.map(() => pattern),
  };
}

export async function getExplorerTableData(
  db: ISqliteExecutor,
  table: string,
  options?: ExplorerOptions,
): Promise<NodePostgresTableData> {
  const validTable = assertIdent(table, "table name");
  const exists = await db.query<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    [validTable],
  );
  if (exists.length === 0) {
    throw new StoragePayloadError(`Table was not found: ${validTable}`);
  }

  const pragma = await db.query<{
    name: string;
    type: string;
    notnull: number;
    pk: number;
  }>(`PRAGMA table_info("${validTable}")`);
  const allColumns: NodePostgresColumnInfo[] = pragma.map((column) => ({
    name: assertIdent(column.name, "column name"),
    dataType: column.type || "TEXT",
    nullable: column.notnull === 0,
    primaryKey: column.pk > 0,
  }));
  if (allColumns.length === 0) {
    throw new StoragePayloadError("Table has no columns");
  }

  const normalized = options ?? {};
  const visibleColumns = resolveVisibleColumns(
    allColumns,
    normalized.columns,
  );
  const { offset, limit } = resolveWindow(normalized);
  const sort = resolveSort(allColumns, normalized);
  const filter = buildSearchFilter(visibleColumns, normalized);
  const select = visibleColumns.map((column) => `"${column.name}"`).join(", ");
  const rows = await db.query<JsonObject>(
    `SELECT ${select} FROM "${validTable}"${filter.sql}
     ORDER BY "${sort.column}" ${sort.order}
     LIMIT ? OFFSET ?`,
    [...filter.params, limit, offset],
  );
  const countRows = await db.query<{ total: number }>(
    `SELECT COUNT(*) AS total FROM "${validTable}"${filter.sql}`,
    filter.params,
  );

  return {
    table: validTable,
    columns: visibleColumns,
    allColumns,
    rows,
    offset,
    limit,
    total: Number(countRows[0].total),
  };
}

/**
 * Aggregates token usage per model across active and cold-storage messages.
 *
 * @param db - SQLite executor.
 * @returns Token usage totals ordered by output tokens descending.
 */
export async function getTokenUsageStats(
  db: ISqliteExecutor,
): Promise<NodePostgresTokenUsage[]> {
  const rows = await db.query<{
    model: string;
    message_count: number;
    total_input_tokens: number;
    total_output_tokens: number;
  }>(`
    SELECT model,
           COUNT(*) AS message_count,
           COALESCE(SUM(input_tokens), 0) AS total_input_tokens,
           COALESCE(SUM(output_tokens), 0) AS total_output_tokens
    FROM (
      SELECT model, input_tokens, output_tokens FROM messages
      UNION ALL
      SELECT model, input_tokens, output_tokens FROM cold_messages
    )
    WHERE model IS NOT NULL
    GROUP BY model
    ORDER BY total_output_tokens DESC, total_input_tokens DESC
  `);

  return rows.map((row) => ({
    model: row.model,
    messageCount: Number(row.message_count),
    totalInputTokens: Number(row.total_input_tokens),
    totalOutputTokens: Number(row.total_output_tokens),
  }));
}

/**
 * Computes chat and message statistics per character or group bot.
 *
 * @param db - SQLite executor.
 * @returns Per-bot session and message metrics ordered by character position.
 */
export async function getBotChatStats(
  db: ISqliteExecutor,
): Promise<NodePostgresBotChatStats[]> {
  const rows = await db.query<{
    id: string;
    name: string;
    image: string | null;
    kind: "character" | "group";
    total_sessions: number;
    total_messages: number;
    user_messages: number;
    bot_messages: number;
    longest_session_messages: number;
    last_active_date: number | null;
    avg_bot_len: number;
    avg_user_len: number;
  }>(BOT_CHAT_STATS_SQL);

  return rows.map((row) => {
    const totalSessions = Number(row.total_sessions);
    const totalMessages = Number(row.total_messages);
    return {
      id: row.id,
      name: row.name,
      avatarKey: row.image ?? undefined,
      image: row.image ?? undefined,
      isGroup: row.kind === "group",
      totalSessions,
      totalMessages,
      userMessages: Number(row.user_messages),
      botMessages: Number(row.bot_messages),
      longestSessionMessages: Number(row.longest_session_messages),
      lastActiveDate:
        row.last_active_date === null ? null : Number(row.last_active_date),
      avgBotMessageLen: Number(row.avg_bot_len),
      avgUserMessageLen: Number(row.avg_user_len),
      avgMessagesPerSession:
        totalSessions > 0 ? Math.round(totalMessages / totalSessions) : 0,
    };
  });
}
