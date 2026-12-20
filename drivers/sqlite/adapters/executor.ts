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
 * Copies a runtime row list into the row type the caller declared.
 * The concrete row shape is fixed by the SQL statement, so the copy is
 * returned under the caller's projection without inspecting each row.
 */
export function copyRows<TRow>(rows: readonly object[]): TRow[];
export function copyRows(rows: readonly object[]): unknown {
  return [...rows];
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
