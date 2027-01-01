"use strict";

/**
 * Vendor-specific SQL dialect bound to an open connection/transaction.
 * Transaction ownership, locking, and progress reporting stay in the driver.
 * 이미 열린 커넥션/트랜잭션에 바인딩되는 벤더별 SQL 방언.
 * 트랜잭션 소유권, 잠금, 진행률 보고는 드라이버가 담당한다.
 */

import type { Insertable, Selectable } from "kysely";
import type { CharacterTables } from "../../shared/protocol/tables/character.ts";
import type { ChatTables } from "../../shared/protocol/tables/chat.ts";
import type { ColdTables } from "../../shared/protocol/tables/cold.ts";
import type { SystemTables } from "../../shared/protocol/tables/system.ts";
import type { SqlColumnSpec, SqlTableSpec } from "./sqlTables.ts";
import { sqlTable, sqlTableColumns } from "./sqlTables.ts";

type DatabaseTables = CharacterTables & ChatTables & ColdTables & SystemTables;

/** A row returned by a SQL dialect query for any canonical database table. 정규 데이터베이스 테이블에 대해 SQL 방언 조회가 반환하는 행이다. */
export type SqlRow = Selectable<DatabaseTables[keyof DatabaseTables]>;

/** A row accepted by a SQL dialect write method for any canonical database table. 정규 데이터베이스 테이블에 대해 SQL 방언 쓰기 메서드가 허용하는 행이다. */
export type SqlWriteRow = Insertable<DatabaseTables[keyof DatabaseTables]>;

/**
 * Value a dialect can bind to a SQL statement parameter.
 * 방언이 SQL 문 매개변수에 바인드할 수 있는 값.
 */
export type SqlBindValue =
  | string
  | number
  | boolean
  | bigint
  | Uint8Array
  | null;

/** One "delete rows whose position \>= length" instruction. */
export type PositionalPruneSpec = {
  readonly ownerId: string;
  readonly length: number;
  readonly subKind?: string;
};

/** Rows per statement batch; the value the drivers already used. */
export const SQL_BATCH_ROWS = Math.max(
  1,
  Number.parseInt(process.env.HAEJEOK_SQL_BATCH_ROWS || "1000", 10) || 1000,
);

/** Chunks an array without copying the whole input. */
export function* sqlBatches<T>(
  rows: readonly T[],
  size: number = SQL_BATCH_ROWS,
): Generator<readonly T[]> {
  for (let start = 0; start < rows.length; start += size) {
    yield rows.slice(start, Math.min(rows.length, start + size));
  }
}

/** Resolves a table spec and asserts it is writable. */
export function writableTable(name: string): {
  spec: SqlTableSpec;
  columns: readonly SqlColumnSpec[];
} {
  const spec = sqlTable(name);
  return { spec, columns: sqlTableColumns(name) };
}

/** Escapes a string literal for a dialect that inlines fixed values. */
export function sqlStringLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/** Serializes a `json` value for dialects that store JSON as text. */
export { encodeJsonValue } from "./boundaries/sqlJson.ts";

/**
 * Normalizes a SQL `BIGINT` / `BIGSERIAL` column value to a JS number.
 * PostgreSQL's `pg` driver returns `int8` values as strings at runtime even
 * when shared table schemas declare them as `number`.
 * SQL `BIGINT` / `BIGSERIAL` 컬럼 값을 JS 숫자로 정규화한다.
 * 공유 테이블 스키마가 `number`로 선언하더라도 PostgreSQL `pg` 드라이버는
 * 런타임에 `int8` 값을 문자열로 반환한다.
 *
 * @param value - Column value returned by the SQL driver. SQL 드라이버가 반환한 컬럼 값.
 * @returns Numeric value. 숫자 값.
 */
export function readBigIntNumber(value: number | string): number {
  return Number(value);
}

/**
 * Vendor-independent statements called inside an open transaction.
 * 이미 열린 트랜잭션 안에서 호출하는 벤더 독립 SQL 문 모음.
 */
export interface SqlDialect {
  /** `INSERT` every row of a writable table. */
  insertRows(table: string, rows: readonly SqlWriteRow[]): Promise<void>;
  /** `INSERT … ON CONFLICT/MERGE` on the spec key. Falls back to insert. */
  upsertRows(table: string, rows: readonly SqlWriteRow[]): Promise<void>;
  /** Deletes rows matched by the given key tuples. */
  deleteByKeys(
    table: string,
    keyColumns: readonly string[],
    rows: readonly (readonly SqlBindValue[])[],
  ): Promise<void>;
  /** Deletes rows whose `position` is at or past the owner's declared length. */
  prunePositions(
    table: string,
    ownerColumn: string,
    specs: readonly PositionalPruneSpec[],
    subKindColumn?: string | null,
  ): Promise<void>;
  /** `position = position + amount`, used before re-sequencing. */
  bumpPositions(table: string, amount: number): Promise<void>;
  /** Assigns `position = 0..n-1` following the given id order. */
  setPositions(
    table: string,
    idColumn: string,
    ids: readonly string[],
  ): Promise<void>;
  /** Reads a whole table in spec order (snapshot). */
  selectOrdered(table: string): Promise<SqlRow[]>;
  /** Reads the rows of one owner, in spec order. */
  selectByKey(table: string, column: string, value: string): Promise<SqlRow[]>;
  /** Exact row count of a table. */
  countRows(table: string): Promise<number>;
}
