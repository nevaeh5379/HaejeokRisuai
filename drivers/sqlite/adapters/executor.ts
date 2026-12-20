//TODO Files requiring code review
import type { JsonObject, SqlBindValue } from "../../../shared/protocol/json.ts";

/** Result of a non-query SQLite write statement. */
export interface SqliteRunResult {
  changes: number;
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
  query<T = JsonObject>(
    sql: string,
    params?: readonly SqlBindValue[],
  ): Promise<T[]>;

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
 * Splits a multi-statement SQL script into individual executable statements,
 * stripping leading comments while preserving semicolons inside quotes and comments.
 * 다중 문 SQL 스크립트를 개별 실행 가능 문장으로 분할합니다.
 * 선행 주석은 제거하며 따옴표와 주석 내부의 세미콜론은 보존합니다.
 *
 * @param script - Semicolon-separated SQL text. 세미콜론으로 구분된 SQL 텍스트입니다.
 * @returns Non-empty SQL statements. 비어 있지 않은 SQL 문장 배열입니다.
 */
export function splitSqlStatements(script: string): string[] {
  const statements: string[] = [];
  let current = "";
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inLineComment = false;
  let inBlockComment = false;

  const pushCurrent = () => {
    const trimmed = current.trim();
    if (trimmed.length > 0) statements.push(trimmed);
    current = "";
  };

  for (let i = 0; i < script.length; i++) {
    const ch = script[i];
    const next = script[i + 1];

    if (inLineComment) {
      if (ch === "\n") {
        inLineComment = false;
        if (current.length > 0) current += "\n";
      }
      continue;
    }

    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }

    if (inSingleQuote) {
      current += ch;
      if (ch === "'" && next === "'") {
        current += next;
        i++;
      } else if (ch === "'") {
        inSingleQuote = false;
      }
      continue;
    }

    if (inDoubleQuote) {
      current += ch;
      if (ch === '"' && next === '"') {
        current += next;
        i++;
      } else if (ch === '"') {
        inDoubleQuote = false;
      }
      continue;
    }

    if (ch === "-" && next === "-") {
      inLineComment = true;
      i++;
      continue;
    }

    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i++;
      continue;
    }

    if (ch === "'") {
      inSingleQuote = true;
      current += ch;
      continue;
    }

    if (ch === '"') {
      inDoubleQuote = true;
      current += ch;
      continue;
    }

    if (ch === ";") {
      pushCurrent();
      continue;
    }

    current += ch;
  }

  pushCurrent();
  return statements;
}
