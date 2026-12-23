// @vitest-environment node

import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, test } from "vitest";
import {
  COLUMN_KINDS_BY_TABLE,
  QUALIFIED_TABLES,
  TABLE_COLUMNS,
  toSqliteTableName,
} from "../../drivers/sqlite/kysely/schemaMetadata.ts";

/**
 * Extracts all qualified `schema.table` names declared in `drivers/postgres/schema.sql`.
 * `drivers/postgres/schema.sql`에 선언된 모든 `schema.table` 이름을 추출한다.
 *
 * @param pgSql - Raw PostgreSQL schema SQL. 원본 PostgreSQL 스키마 SQL.
 * @returns Sorted list of qualified table names. 정렬된 정규화 테이블 이름 목록.
 */
function parsePostgresTableNames(pgSql: string): string[] {
  const names: string[] = [];
  const regex = /CREATE TABLE IF NOT EXISTS\s+([a-z_]+\.[a-z_]+)\s*\(/g;
  let match: RegExpExecArray | null = regex.exec(pgSql);
  while (match !== null) {
    names.push(match[1]);
    match = regex.exec(pgSql);
  }
  return names.sort();
}

describe("PostgreSQL / SQLite schema parity", () => {
  test("matches all 100 tables, columns, disabled_scope constraint, and metadata", () => {
    const pgSql = readFileSync("drivers/postgres/schema.sql", "utf8");
    const sqliteSql = readFileSync("drivers/sqlite/schema.sql", "utf8");

    const pgTables = parsePostgresTableNames(pgSql);
    expect(pgTables).toHaveLength(100);
    expect([...QUALIFIED_TABLES].sort()).toEqual(pgTables);

    const db = new DatabaseSync(":memory:");
    try {
      db.exec(sqliteSql);
      // Verify schema is idempotent.
      db.exec(sqliteSql);

      const sqliteTables = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all()
        .map((row) => String(row.name))
        .filter(
          (name) =>
            !name.startsWith("sqlite_") &&
            name !== "system__write_guards" &&
            name !== "system__audit_context",
        );

      expect(sqliteTables).toEqual(pgTables.map(toSqliteTableName).sort());

      for (const qualified of pgTables) {
        const sqliteName = toSqliteTableName(qualified);
        const actualCols = db
          .prepare(`PRAGMA table_info(${sqliteName})`)
          .all()
          .map((row) => String(row.name));
        expect(actualCols).toEqual(TABLE_COLUMNS[qualified]);
      }

      // Ensure disabled_scope CHECK preserves string literals 'false'/'true'/'allBefore'.
      expect(sqliteSql).toContain(
        "CHECK (disabled_scope IN ('false', 'true', 'allBefore'))",
      );
      expect(sqliteSql).not.toContain("CHECK (disabled_scope IN ('0', '1'");

      // Ensure coerced column metadata covers known BOOLEAN, JSONB, and BYTEA columns.
      expect(COLUMN_KINDS_BY_TABLE["character.characters"]?.utility_bot).toBe(
        "boolean",
      );
      expect(COLUMN_KINDS_BY_TABLE["chat.chats"]?.is_streaming).toBe("boolean");
      expect(COLUMN_KINDS_BY_TABLE["chat.messages"]?.content_binary).toBe(
        "binary",
      );
      expect(COLUMN_KINDS_BY_TABLE["cold.messages"]?.content_binary).toBe(
        "binary",
      );
      expect(COLUMN_KINDS_BY_TABLE["system.bot_presets"]?.data).toBe("json");
    } finally {
      db.close();
    }
  });
});
