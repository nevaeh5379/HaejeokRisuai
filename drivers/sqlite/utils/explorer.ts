//TODO Files requiring code review
import { sql, type Kysely } from "kysely";
import type {
  NodePostgresBotChatStats,
  NodePostgresColumnInfo,
  NodePostgresTableData,
  NodePostgresTableInfo,
  NodePostgresTokenUsage,
} from "../../../shared/protocol/databaseApi.ts";
import { createDbExplorerIdentifierValidator } from "../kysely/commonHelpers.ts";
import type { JsonObject } from "../../../shared/protocol/json.ts";
import { PostgresPayloadError } from "../../common/storageErrors.ts";
import type { PostgresDatabase } from "../kysely/type.ts";
import {
  QUALIFIED_TABLES,
  TABLE_COLUMNS,
  TABLE_PRIMARY_KEYS,
  toSqliteTableName,
} from "../kysely/schemaMetadata.ts";
import { sqliteIlike } from "../kysely/sqlHelpers.ts";

const DB_EXPLORER_MAX_ROWS = 500;
const DB_EXPLORER_MAX_CELL_CHARS = 500;

const assertDbExplorerIdentifier = createDbExplorerIdentifierValidator({
  PayloadError: PostgresPayloadError,
  tooLong: (field) => `${field} is too long`,
  invalid: (field) => `Invalid ${field}`,
});

function quoteIdentifier(identifier: string): string {
  return identifier
    .split(".")
    .map((segment) => `"${segment}"`)
    .join(".");
}

function selectColumnExpression(name: string, dataType: string): string {
  const quoted = `"${name}"`;
  if (dataType.toUpperCase() === "BLOB") {
    return `CASE WHEN ${quoted} IS NULL THEN NULL ELSE '<blob ' || length(${quoted}) || ' bytes>' END AS ${quoted}`;
  }
  return `CASE WHEN ${quoted} IS NULL THEN NULL WHEN length(CAST(${quoted} AS TEXT)) > ${DB_EXPLORER_MAX_CELL_CHARS} THEN substr(CAST(${quoted} AS TEXT), 1, ${DB_EXPLORER_MAX_CELL_CHARS}) || '…' ELSE CAST(${quoted} AS TEXT) END AS ${quoted}`;
}

/**
 * Lists all user tables across `system`, `character`, `chat`, and `cold` schemas with row counts.
 *
 * @param db - Kysely database instance.
 * @returns Table metadata including exact row counts.
 */
export async function listExplorerTables(
  db: Kysely<PostgresDatabase>,
): Promise<NodePostgresTableInfo[]> {
  const tables = [...QUALIFIED_TABLES]
    .sort((a, b) => a.localeCompare(b))
    .map((name) => assertDbExplorerIdentifier(name, "table name"));

  const counts = new Map<string, number>();
  for (let i = 0; i < tables.length; i += 25) {
    const batch = tables.slice(i, i + 25);
    const unionParts = batch.map(
      (name) =>
        `SELECT '${name}' AS table_name, COUNT(*) AS row_count FROM ${quoteIdentifier(toSqliteTableName(name))}`,
    );
    const countResult = await sql<{
      table_name: string;
      row_count: number | string;
    }>`${sql.raw(unionParts.join(" UNION ALL "))}`.execute(db);
    for (const row of countResult.rows) {
      counts.set(row.table_name, Number(row.row_count));
    }
  }

  return tables.map((name) => ({
    name,
    rowCount: counts.get(name) ?? 0,
  }));
}

async function getTableColumns(
  db: Kysely<PostgresDatabase>,
  validatedTable: string,
): Promise<NodePostgresColumnInfo[]> {
  if (!Object.hasOwn(TABLE_COLUMNS, validatedTable)) {
    throw new PostgresPayloadError("table was not found");
  }
  const knownColumns = TABLE_COLUMNS[validatedTable];

  const sqliteTable = toSqliteTableName(validatedTable);
  const pragmaResult = await sql<{
    name: string;
    type: string;
    notnull: number;
    pk: number;
  }>`PRAGMA table_info(${sql.raw(`"${sqliteTable}"`)})`.execute(db);

  const infoByName = new Map(
    pragmaResult.rows.map((row) => [row.name, row] as const),
  );
  const primaryKeys = new Set(TABLE_PRIMARY_KEYS[validatedTable] ?? []);

  return knownColumns.map((columnName) => {
    const info = infoByName.get(columnName);
    return {
      name: assertDbExplorerIdentifier(columnName, "column name"),
      dataType: info?.type ?? "TEXT",
      nullable: info ? Number(info.notnull) === 0 : true,
      primaryKey: primaryKeys.has(columnName) || Number(info?.pk ?? 0) > 0,
    };
  });
}

/** Options accepted by the explorer table data query. */
type ExplorerTableOptions = {
  offset?: number;
  limit?: number;
  sortColumn?: string;
  sortOrder?: "asc" | "desc";
  search?: string;
  columns?: string[];
};

/** Validates and filters the visible columns of one explorer table. */
function resolveVisibleColumns(
  columns: NodePostgresColumnInfo[],
  selected: string[] | undefined,
): NodePostgresColumnInfo[] {
  if (selected === undefined) return columns;
  if (selected.length === 0) {
    throw new PostgresPayloadError("column list must not be empty");
  }
  const visibleNames: string[] = [];
  for (const name of selected) {
    const validatedCol = assertDbExplorerIdentifier(name, "column name");
    if (!columns.some((c) => c.name === validatedCol)) {
      throw new PostgresPayloadError("column was not found in the table");
    }
    if (!visibleNames.includes(validatedCol)) {
      visibleNames.push(validatedCol);
    }
  }
  return columns.filter((c) => visibleNames.includes(c.name));
}

/** Pagination window of one explorer page. */
function parseExplorerWindow(options: ExplorerTableOptions): {
  offset: number;
  limit: number;
} {
  const parsedOffset = Number.parseInt(String(options.offset ?? 0), 10);
  const offset =
    Number.isSafeInteger(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;
  const parsedLimit = Number.parseInt(String(options.limit ?? 50), 10);
  const limit = Number.isSafeInteger(parsedLimit)
    ? Math.min(Math.max(parsedLimit, 1), DB_EXPLORER_MAX_ROWS)
    : 50;
  return { offset, limit };
}

/** Resolves the sort column of one explorer query. */
function resolveExplorerSort(
  columns: NodePostgresColumnInfo[],
  sortColumn: string | undefined,
): string {
  if (!sortColumn || sortColumn.length === 0) return columns[0].name;
  const match = columns.find((c) => c.name === sortColumn);
  if (!match) {
    throw new PostgresPayloadError("sort column was not found in the table");
  }
  return match.name;
}

/** Query parameters of one explorer page fetch. */
type ExplorerPageRequest = {
  db: Kysely<PostgresDatabase>;
  quotedTable: string;
  selectList: string;
  orderExpr: string;
  limit: number;
  offset: number;
  search: string;
  columnNames: readonly string[];
};

/** One page of explorer rows plus its total count. */
type ExplorerPageResult = { rows: JsonObject[]; total: number };

/** Fetches one explorer page, optionally filtered case-insensitively over its columns. */
async function fetchExplorerPage(
  request: ExplorerPageRequest,
): Promise<ExplorerPageResult> {
  const table = sql.raw(request.quotedTable);
  const selectList = sql.raw(request.selectList);
  const order = sql.raw(request.orderExpr);

  if (request.search.length === 0) {
    const rowResult = await sql<JsonObject>`
      SELECT ${selectList}
      FROM ${table}
      ORDER BY ${order}
      LIMIT ${request.limit} OFFSET ${request.offset}
    `.execute(request.db);
    const countResult = await sql<{ total: number | string }>`
      SELECT COUNT(*) AS total
      FROM ${table}
    `.execute(request.db);
    return {
      rows: rowResult.rows,
      total: Number(countResult.rows[0]?.total ?? 0),
    };
  }

  const escaped = `%${request.search.replace(/([%_\\])/g, "\\$1")}%`;
  const conditions = request.columnNames.map((name) =>
    sqliteIlike(sql`CAST(${sql.raw(`"${name}"`)} AS TEXT)`, escaped),
  );
  const whereExpr = sql`WHERE (${sql.join(conditions, sql` OR `)})`;
  const rowResult = await sql<JsonObject>`
    SELECT ${selectList}
    FROM ${table}
    ${whereExpr}
    ORDER BY ${order}
    LIMIT ${request.limit} OFFSET ${request.offset}
  `.execute(request.db);
  const countResult = await sql<{ total: number | string }>`
    SELECT COUNT(*) AS total
    FROM ${table}
    ${whereExpr}
  `.execute(request.db);
  return {
    rows: rowResult.rows,
    total: Number(countResult.rows[0]?.total ?? 0),
  };
}

/**
 * Fetches paged, optionally filtered and sorted rows for a database explorer table.
 *
 * @param db - Kysely database instance.
 * @param table - Qualified table name (e.g. `character.characters`).
 * @param options - Optional pagination, sorting, search filter, and column selection.
 * @returns Table column definitions, rows, and total row count.
 */
export async function getExplorerTableData(
  db: Kysely<PostgresDatabase>,
  table: string,
  options: ExplorerTableOptions = {},
): Promise<NodePostgresTableData> {
  const validated = assertDbExplorerIdentifier(table, "table name");
  const columns = await getTableColumns(db, validated);
  if (columns.length === 0) {
    throw new PostgresPayloadError("table has no columns");
  }

  const visibleColumns = resolveVisibleColumns(columns, options.columns);
  const { offset, limit } = parseExplorerWindow(options);
  const sortColumn = resolveExplorerSort(columns, options.sortColumn);
  const sortOrder = options.sortOrder === "desc" ? "DESC" : "ASC";
  const selectList = visibleColumns
    .map((col) => selectColumnExpression(col.name, col.dataType))
    .join(", ");
  const searchTerm =
    typeof options.search === "string"
      ? options.search.trim().slice(0, 200)
      : "";

  const page = await fetchExplorerPage({
    db,
    quotedTable: quoteIdentifier(toSqliteTableName(validated)),
    selectList,
    orderExpr: `("${sortColumn}" IS NULL) ASC, "${sortColumn}" ${sortOrder}`,
    limit,
    offset,
    search: searchTerm,
    columnNames: visibleColumns.map((col) => col.name),
  });

  return {
    table: validated,
    columns: visibleColumns,
    allColumns: columns,
    rows: page.rows,
    offset,
    limit,
    total: page.total,
  };
}

/** Aggregate row of one model's token usage. */
type TokenUsageRow = {
  model: string;
  message_count: number;
  total_input_tokens: string;
  total_output_tokens: string;
};

/**
 * Aggregates token usage per model across active and cold-storage messages.
 *
 * @param db - Kysely database instance.
 * @returns Token usage totals ordered by output tokens descending.
 */
export async function getTokenUsageStats(
  db: Kysely<PostgresDatabase>,
): Promise<NodePostgresTokenUsage[]> {
  const result = await sql<TokenUsageRow>`
    SELECT model,
           COUNT(*) AS message_count,
           COALESCE(SUM(input_tokens), 0) AS total_input_tokens,
           COALESCE(SUM(output_tokens), 0) AS total_output_tokens
    FROM (
      SELECT model, input_tokens, output_tokens FROM chat__message_generation
      UNION ALL
      SELECT model, input_tokens, output_tokens FROM cold__message_generation
    ) AS generation
    WHERE model IS NOT NULL
    GROUP BY model
    ORDER BY total_output_tokens DESC, total_input_tokens DESC
  `.execute(db);

  return result.rows.map((row) => ({
    model: row.model,
    messageCount: Number(row.message_count),
    totalInputTokens: Number(row.total_input_tokens),
    totalOutputTokens: Number(row.total_output_tokens),
  }));
}

/** Aggregate row of one bot's chat statistics. */
type BotChatStatsRow = {
  id: string;
  name: string;
  image: string | null;
  kind: "character" | "group";
  total_sessions: number;
  total_messages: number;
  user_messages: number;
  bot_messages: number;
  longest_session_messages: number;
  last_active_date: string | null;
  avg_bot_message_len: number;
  avg_user_message_len: number;
};

/** Maps one aggregate row onto its bot chat statistics entry. */
function mapBotChatStatsRow(row: BotChatStatsRow): NodePostgresBotChatStats {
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
    avgBotMessageLen: Number(row.avg_bot_message_len),
    avgUserMessageLen: Number(row.avg_user_message_len),
    avgMessagesPerSession:
      totalSessions > 0 ? Math.round(totalMessages / totalSessions) : 0,
  };
}

/** Per-bot session and message statistics query. */
function botChatStatsQuery() {
  return sql<BotChatStatsRow>`
    WITH session_counts AS (
      SELECT
        ch.character_id,
        ch.id AS chat_id,
        COUNT(m.id) AS session_msgs,
        MAX(m.sent_time) AS max_sent_time,
        MAX(ch.last_message_time) AS last_msg_time
      FROM chat__chats ch
      LEFT JOIN chat__messages m ON m.chat_id = ch.id
      GROUP BY ch.character_id, ch.id
    ),
    char_msg_stats AS (
      SELECT
        ch.character_id,
        COUNT(m.id) AS total_messages,
        COUNT(CASE WHEN m.role = 'user' THEN 1 END) AS user_messages,
        COUNT(CASE WHEN m.role = 'char' THEN 1 END) AS bot_messages,
        AVG(CASE WHEN m.role = 'char' AND m.content_text IS NOT NULL THEN LENGTH(m.content_text) END) AS avg_bot_len,
        AVG(CASE WHEN m.role = 'user' AND m.content_text IS NOT NULL THEN LENGTH(m.content_text) END) AS avg_user_len
      FROM chat__chats ch
      JOIN chat__messages m ON m.chat_id = ch.id
      GROUP BY ch.character_id
    )
    SELECT
      c.id,
      c.name,
      c.image,
      c.kind,
      COUNT(sc.chat_id) AS total_sessions,
      COALESCE(cms.total_messages, 0) AS total_messages,
      COALESCE(cms.user_messages, 0) AS user_messages,
      COALESCE(cms.bot_messages, 0) AS bot_messages,
      COALESCE(MAX(sc.session_msgs), 0) AS longest_session_messages,
      COALESCE(MAX(sc.max_sent_time), MAX(sc.last_msg_time), c.last_interaction_time) AS last_active_date,
      ROUND(COALESCE(cms.avg_bot_len, 0)) AS avg_bot_message_len,
      ROUND(COALESCE(cms.avg_user_len, 0)) AS avg_user_message_len
    FROM character__characters c
    LEFT JOIN session_counts sc ON sc.character_id = c.id
    LEFT JOIN char_msg_stats cms ON cms.character_id = c.id
    GROUP BY c.id, c.name, c.image, c.kind, c.position, c.last_interaction_time,
             cms.total_messages, cms.user_messages, cms.bot_messages,
             cms.avg_bot_len, cms.avg_user_len
    ORDER BY c.position ASC
  `;
}

/**
 * Computes chat and message statistics per character or group bot.
 *
 * @param db - Kysely database instance.
 * @returns Per-bot session and message metrics ordered by character position.
 */
export async function getBotChatStats(
  db: Kysely<PostgresDatabase>,
): Promise<NodePostgresBotChatStats[]> {
  const result = await botChatStatsQuery().execute(db);
  return result.rows.map(mapBotChatStatsRow);
}
