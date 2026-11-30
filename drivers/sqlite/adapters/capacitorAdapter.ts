//TODO Files requiring code review
import {
  splitSqlStatements,
  SqliteWriteQueue,
  type ISqliteExecutor,
  type SqliteRunResult,
} from "./executor.ts";

interface NativeSqliteStatement {
  sql: string;
  bind?: unknown[];
}

interface NativeSqlitePlugin {
  open(options: { database: string }): Promise<void>;
  close(): Promise<void>;
  queryStreamOpen(options: {
    queries: NativeSqliteStatement[];
  }): Promise<{ id: string }>;
  queryStreamRead(options: {
    id: string;
  }): Promise<{ data: string; done: boolean }>;
  queryStreamClose(options: { id: string }): Promise<void>;
  beginTransaction(options: {
    expectedRevision?: number | null;
  }): Promise<{ id: string }>;
  executeBatch(options: {
    id: string;
    statements: NativeSqliteStatement[];
  }): Promise<{ statements: number }>;
  commitTransaction(options: { id: string }): Promise<void>;
  rollbackTransaction(options: { id: string }): Promise<void>;
}

/**
 * Creates a Capacitor Android SQLite executor backed by the `NativeSqlite`
 * plugin with low-memory PRAGMA limits tailored for <= 4GB RAM devices.
 *
 * @param databaseName - SQLite database filename on Android (default `"risuai-local.sqlite3"`).
 * @returns An initialized {@link ISqliteExecutor}.
 */
export async function createCapacitorSqliteExecutor(
  databaseName = "risuai-local.sqlite3",
): Promise<ISqliteExecutor> {
  const { registerPlugin } = await import("@capacitor/core");
  const nativeSqlite = registerPlugin<NativeSqlitePlugin>("NativeSqlite");
  await nativeSqlite.open({ database: databaseName });

  const queue = new SqliteWriteQueue();

  async function runQuery<T>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<T[]> {
    const { id } = await nativeSqlite.queryStreamOpen({
      queries: [{ sql, bind: params ? [...params] : [] }],
    });
    let buffer = "";
    try {
      while (true) {
        const chunk = await nativeSqlite.queryStreamRead({ id });
        if (chunk.data) buffer += chunk.data;
        if (chunk.done) break;
      }
    } finally {
      await nativeSqlite.queryStreamClose({ id }).catch(() => {});
    }
    if (!buffer.trim()) return [];
    const parsed = JSON.parse(buffer) as unknown;
    if (Array.isArray(parsed) && Array.isArray(parsed[0])) {
      return parsed[0] as T[];
    }
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  }

  async function runSingleWrite(
    sql: string,
    params?: readonly unknown[],
    txId?: string,
  ): Promise<SqliteRunResult> {
    if (txId) {
      const res = await nativeSqlite.executeBatch({
        id: txId,
        statements: [{ sql, bind: params ? [...params] : [] }],
      });
      return { changes: Number(res?.statements ?? 0) };
    }
    const tx = await nativeSqlite.beginTransaction({ expectedRevision: null });
    try {
      const res = await nativeSqlite.executeBatch({
        id: tx.id,
        statements: [{ sql, bind: params ? [...params] : [] }],
      });
      await nativeSqlite.commitTransaction({ id: tx.id });
      return { changes: Number(res?.statements ?? 0) };
    } catch (error) {
      await nativeSqlite.rollbackTransaction({ id: tx.id }).catch(() => {});
      throw error;
    }
  }

  // Apply low-memory PRAGMAs for <= 4GB Android devices.
  await runSingleWrite("PRAGMA foreign_keys = ON;");
  await runSingleWrite("PRAGMA cache_size = -2000;");
  await runSingleWrite("PRAGMA temp_store = FILE;");
  await runSingleWrite("PRAGMA mmap_size = 0;");

  return {
    query: (sql, params) => runQuery(sql, params),
    execute: (sql, params) => queue.run(() => runSingleWrite(sql, params)),
    execBatch: (sql) =>
      queue.run(async () => {
        const tx = await nativeSqlite.beginTransaction({
          expectedRevision: null,
        });
        try {
          const statements = splitSqlStatements(sql).map((s) => ({
            sql: s,
            bind: [],
          }));
          if (statements.length > 0) {
            await nativeSqlite.executeBatch({ id: tx.id, statements });
          }
          await nativeSqlite.commitTransaction({ id: tx.id });
        } catch (error) {
          await nativeSqlite.rollbackTransaction({ id: tx.id }).catch(() => {});
          throw error;
        }
      }),
    transaction: <T>(fn: (tx: ISqliteExecutor) => Promise<T>) =>
      queue.run(async () => {
        const tx = await nativeSqlite.beginTransaction({
          expectedRevision: null,
        });
        const txExecutor: ISqliteExecutor = {
          query: (sql, params) => runQuery(sql, params),
          execute: (sql, params) => runSingleWrite(sql, params, tx.id),
          execBatch: async (sql) => {
            const statements = splitSqlStatements(sql).map((s) => ({
              sql: s,
              bind: [],
            }));
            if (statements.length > 0) {
              await nativeSqlite.executeBatch({ id: tx.id, statements });
            }
          },
          transaction: (inner) => inner(txExecutor),
          close: async () => {},
        };
        try {
          const result = await fn(txExecutor);
          await nativeSqlite.commitTransaction({ id: tx.id });
          return result;
        } catch (error) {
          await nativeSqlite.rollbackTransaction({ id: tx.id }).catch(() => {});
          throw error;
        }
      }),
    close: () => queue.run(() => nativeSqlite.close()),
  };
}
