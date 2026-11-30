//TODO Files requiring code review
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
  query<T = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<T[]>;

  /**
   * Executes a single parameterized write or PRAGMA statement.
   *
   * @param sql - SQL statement with `?` placeholders.
   * @param params - Positional bind values.
   * @returns Number of affected rows.
   */
  execute(sql: string, params?: readonly unknown[]): Promise<SqliteRunResult>;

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
 * Splits a multi-statement SQL script into individual executable statements.
 *
 * @param script - Semicolon-separated SQL text.
 * @returns Non-empty SQL statements.
 */
export function splitSqlStatements(script: string): string[] {
  return script
    .split(/;\s*(?:\r?\n|$)/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !s.startsWith("--"));
}
