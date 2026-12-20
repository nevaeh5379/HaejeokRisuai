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
export async function getExplorerTableData(
  db: ISqliteExecutor,
  table: string,
  options?: {
    offset?: number;
    limit?: number;
    sortColumn?: string;
    sortOrder?: "asc" | "desc";
    search?: string;
    columns?: string[];
  },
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

  const allColumns: NodePostgresColumnInfo[] = pragma.map((col) => ({
    name: assertIdent(col.name, "column name"),
    dataType: col.type || "TEXT",
    nullable: col.notnull === 0,
    primaryKey: col.pk > 0,
  }));

  if (allColumns.length === 0) {
    throw new StoragePayloadError("Table has no columns");
  }

  let visibleColumns = allColumns;
  if (options?.columns !== undefined) {
    if (!Array.isArray(options.columns) || options.columns.length === 0) {
      throw new StoragePayloadError("column list must not be empty");
    }
    const allowed = new Set<string>();
    for (const name of options.columns) {
      const col = assertIdent(name, "column name");
      if (!allColumns.some((c) => c.name === col)) {
        throw new StoragePayloadError(`Column was not found: ${col}`);
      }
      allowed.add(col);
    }
    visibleColumns = allColumns.filter((c) => allowed.has(c.name));
  }

  const parsedOffset = Number.parseInt(String(options?.offset ?? 0), 10);
  const offset =
    Number.isSafeInteger(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;
  const parsedLimit = Number.parseInt(String(options?.limit ?? 50), 10);
  const limit = Number.isSafeInteger(parsedLimit)
    ? Math.min(Math.max(parsedLimit, 1), MAX_ROWS)
    : 50;

  let sortColumn = allColumns[0].name;
  if (options?.sortColumn) {
    if (!allColumns.some((c) => c.name === options.sortColumn)) {
      throw new StoragePayloadError("sort column was not found in the table");
    }
    sortColumn = options.sortColumn;
  }
  const sortOrder = options?.sortOrder === "desc" ? "DESC" : "ASC";

  const selectSql = visibleColumns.map((c) => `"${c.name}"`).join(", ");
  const searchTerm =
    typeof options?.search === "string"
      ? options.search.trim().slice(0, 200)
      : "";

  let whereSql = "";
  const whereParams: SqlBindValue[] = [];
  if (searchTerm.length > 0) {
    const pattern = `%${searchTerm.toLowerCase()}%`;
    whereSql =
      " WHERE (" +
      visibleColumns
        .map((c) => `LOWER(CAST("${c.name}" AS TEXT)) LIKE ?`)
        .join(" OR ") +
      ")";
    for (let i = 0; i < visibleColumns.length; i++) {
      whereParams.push(pattern);
    }
  }

  const rows = await db.query<JsonObject>(
    `SELECT ${selectSql} FROM "${validTable}"${whereSql}
     ORDER BY "${sortColumn}" ${sortOrder}
     LIMIT ? OFFSET ?`,
    [...whereParams, limit, offset],
  );
  const countRows = await db.query<{ total: number }>(
    `SELECT COUNT(*) AS total FROM "${validTable}"${whereSql}`,
    whereParams,
  );

  return {
    table: validTable,
    columns: visibleColumns,
    allColumns,
    rows,
    offset,
    limit,
    total: Number(countRows[0]?.total ?? 0),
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
    messageCount: Number(row.message_count ?? 0),
    totalInputTokens: Number(row.total_input_tokens ?? 0),
    totalOutputTokens: Number(row.total_output_tokens ?? 0),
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
  }>(`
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
  `);

  return rows.map((row) => {
    const totalSessions = Number(row.total_sessions ?? 0);
    const totalMessages = Number(row.total_messages ?? 0);
    return {
      id: row.id,
      name: row.name,
      avatarKey: row.image ?? undefined,
      image: row.image ?? undefined,
      isGroup: row.kind === "group",
      totalSessions,
      totalMessages,
      userMessages: Number(row.user_messages ?? 0),
      botMessages: Number(row.bot_messages ?? 0),
      longestSessionMessages: Number(row.longest_session_messages ?? 0),
      lastActiveDate:
        row.last_active_date === null ? null : Number(row.last_active_date),
      avgBotMessageLen: Number(row.avg_bot_len ?? 0),
      avgUserMessageLen: Number(row.avg_user_len ?? 0),
      avgMessagesPerSession:
        totalSessions > 0 ? Math.round(totalMessages / totalSessions) : 0,
    };
  });
}
