//TODO Files requiring code review
import { z } from "zod";
import type {
  JsonObject,
  JsonValue,
  SqlBindValue,
} from "../../../shared/protocol/json.ts";
import { parseJsonValue } from "../../../shared/protocol/jsonValue.ts";

/** Result of a non-query SQLite write statement. */
export interface SqliteRunResult {
  changes: number;
}

/**
 * Parameterized SQLite statement included in a batched write call.
 * 배치 쓰기 호출에 포함되는 매개변수화된 SQLite 문장.
 */
export interface SqliteBatchStatement {
  sql: string;
  params?: readonly SqlBindValue[];
}

/**
 * Minimal platform-agnostic SQLite execution contract implemented by each
 * runtime adapter (Node `node:sqlite`, Web WASM, Tauri, and Capacitor Android).
 */
export interface ISqliteExecutor {
  /**
   * Executes a parameterized SELECT query and returns all matching rows.
   *
   * @param sql - SQL query string with `?` placeholders.
   * @param params - Positional bind values.
   * @returns Array of result rows.
   */
  query(
    sql: string,
    params?: readonly SqlBindValue[],
  ): Promise<JsonObject[]>;

  /**
   * Executes a single parameterized write or PRAGMA statement.
   *
   * @param sql - SQL statement with `?` placeholders.
   * @param params - Positional bind values.
   * @returns Number of affected rows.
   */
  execute(
    sql: string,
    params?: readonly SqlBindValue[],
  ): Promise<SqliteRunResult>;

  /**
   * Optional batch execution hook allowing bridge adapters to send multiple
   * parameterized write statements in bounded chunks.
   * 브리지 어댑터가 여러 매개변수화 쓰기 문장을 제한된 청크로 묶어 보낼 수 있게 하는
   * 선택적 배치 실행 훅.
   *
   * @param statements - Ordered statements to execute inside the current scope. 현재 스코프에서 순서대로 실행할 문장 목록.
   */
  executeBatch?(statements: readonly SqliteBatchStatement[]): Promise<void>;

  /**
   * Executes a multi-statement DDL batch (used for schema initialization).
   *
   * @param sql - Semicolon-delimited SQL script.
   */
  execBatch(sql: string): Promise<void>;

  /**
   * Executes `fn` inside a serialized atomic SQLite transaction.
   *
   * @param fn - Transactional callback receiving a transaction-scoped executor.
   * @returns Value returned by `fn`.
   */
  transaction<T>(fn: (tx: ISqliteExecutor) => Promise<T>): Promise<T>;

  /** Closes the underlying SQLite connection and releases resources. */
  close(): Promise<void>;
}

function toSqlCellValue(value: unknown): JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "bigint") return Number(value);
  if (value instanceof Uint8Array) return null;
  return parseJsonValue(value);
}

/**
 * Shallow-copies SQLite runtime row objects into normalized JSON row objects
 * at the database boundary without recursing into serialized JSON strings.
 * 직렬화된 JSON 문자열 내부를 재귀 탐색하지 않고 DB 경계에서 SQLite 런타임 행 객체를
 * 정규화된 JSON 행 객체로 얕게 복사한다.
 *
 * @param rows - Raw row objects returned by a SQLite adapter. SQLite 어댑터가 반환한 원시 행 객체 배열.
 * @returns Copied rows normalized as {@link JsonObject} values. {@link JsonObject} 값으로 정규화된 복사 행 배열.
 */
export function copyRows(rows: readonly object[]): JsonObject[] {
  return rows.map((row) => {
    const copy: JsonObject = {};
    for (const [key, value] of Object.entries(row)) {
      copy[key] = toSqlCellValue(value);
    }
    return copy;
  });
}

/**
 * Executes a parameterized SELECT query and validates each row with `schema`
 * at the database boundary.
 * 매개변수화된 SELECT 쿼리를 실행하고 DB 경계에서 `schema`로 각 행을 검증한다.
 *
 * @param db - SQLite executor. SQLite 실행기.
 * @param schema - Zod schema describing one result row. 단일 결과 행을 설명하는 Zod 스키마.
 * @param sql - SQL query string with `?` placeholders. `?` 플레이스홀더가 포함된 SQL 쿼리 문자열.
 * @param params - Positional bind values. 위치 기반 바인드 값.
 * @returns Parsed rows matching `schema`. `schema`에 맞는 파싱된 행 배열.
 */
export async function queryRows<T>(
  db: ISqliteExecutor,
  schema: z.ZodType<T>,
  sql: string,
  params?: readonly SqlBindValue[],
): Promise<T[]> {
  const rows = await db.query(sql, params);
  return rows.map((row) => schema.parse(row));
}

/**
 * Executes parameterized write statements using `executor.executeBatch` when
 * available, falling back to sequential `executor.execute` calls.
 * `executor.executeBatch`가 있으면 배치로 실행하고, 없으면 순차 `executor.execute`로 폴백한다.
 *
 * @param executor - Active SQLite executor or transaction handle. 활성 SQLite 실행기 또는 트랜잭션 핸들.
 * @param statements - Ordered parameterized write statements. 순서대로 실행할 매개변수화 쓰기 문장 목록.
 */
export async function executeStatements(
  executor: ISqliteExecutor,
  statements: readonly SqliteBatchStatement[],
): Promise<void> {
  if (statements.length === 0) return;
  if (executor.executeBatch) {
    await executor.executeBatch(statements);
    return;
  }
  for (const statement of statements) {
    await executor.execute(statement.sql, statement.params);
  }
}

/**
 * Serializes write transactions on a single SQLite connection to prevent
 * `SQLITE_BUSY` lock contention across concurrent domain store flushes.
 */
export class SqliteWriteQueue {
  private tail: Promise<unknown> = Promise.resolve();

  /**
   * Enqueues an asynchronous operation to run strictly after all prior queued tasks.
   *
   * @param fn - Operation to run exclusively.
   * @returns Promise resolving to the return value of `fn`.
   */
  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(fn, fn);
    this.tail = next.catch(() => {});
    return next;
  }
}

/**
 * Splits a multi-statement SQL script into individual statements, stripping leading comments while preserving semicolons inside quotes and comments.
 * 다중 문 SQL 스크립트를 개별 문장으로 분할한다. 선행 주석은 제거하고 따옴표와 주석 내부의 세미콜론은 보존한다.
 */
class SqlStatementSplitter {
  private readonly statements: string[] = [];
  private current = "";
  private quote: string | null = null;
  private inLineComment = false;
  private inBlockComment = false;

  pushCurrent(): void {
    const trimmed = this.current.trim();
    if (trimmed.length > 0) this.statements.push(trimmed);
    this.current = "";
  }

  consumeComment(character: string, next: string | undefined): boolean {
    if (this.inLineComment) {
      if (character !== "\n") return true;
      this.inLineComment = false;
      if (this.current.length > 0) this.current += "\n";
      return true;
    }
    if (this.inBlockComment) {
      if (character === "*" && next === "/") this.inBlockComment = false;
      return true;
    }
    return false;
  }

  consumeQuote(character: string, next: string | undefined): boolean {
    if (!this.quote) return false;
    this.current += character;
    if (character === this.quote && next === character) {
      this.current += next;
      return true;
    }
    if (character === this.quote) this.quote = null;
    return true;
  }

  startToken(character: string, next: string | undefined): boolean {
    if (character === "-" && next === "-") {
      this.inLineComment = true;
      return true;
    }
    if (character === "/" && next === "*") {
      this.inBlockComment = true;
      return true;
    }
    if (character === "'" || character === '"') {
      this.quote = character;
      this.current += character;
      return true;
    }
    return false;
  }

  run(script: string): string[] {
    for (let index = 0; index < script.length; index++) {
      const character = script[index];
      const next = script[index + 1];
      if (this.consumeComment(character, next)) continue;
      if (this.consumeQuote(character, next)) continue;
      if (this.startToken(character, next)) continue;
      if (character === ";") {
        this.pushCurrent();
        continue;
      }
      this.current += character;
    }
    this.pushCurrent();
    return this.statements;
  }
}

export function splitSqlStatements(script: string): string[] {
  return new SqlStatementSplitter().run(script);
}
