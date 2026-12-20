//TODO Files requiring code review
import type { JsonObject, SqlBindValue } from "../../../shared/protocol/json.ts";
import {
  splitSqlStatements,
  SqliteWriteQueue,
  type ISqliteExecutor,
  type SqliteRunResult,
} from "./executor.ts";

/** JSON-serializable bind shape accepted by the Android `NativeSqlite` plugin. */
type NativeSqliteBind =
  | SqlBindValue
  | { type: "Buffer"; data: number[] };

interface NativeSqliteStatement {
  sql: string;
  bind?: NativeSqliteBind[];
}

interface NativeSqlitePlugin {
  open(options: { database: string }): Promise<void>;
  close(): Promise<void>;
  queryStreamOpen(options: {
    queries: NativeSqliteStatement[];
    transactionId?: string;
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
  }): Promise<{ statements: number; changes?: number }>;
  commitTransaction(options: { id: string }): Promise<void>;
  rollbackTransaction(options: { id: string }): Promise<void>;
}

const MAX_STREAM_CHUNK_CHARS = 256 * 1024;

/**
 * Decodes a Base64-encoded chunk from `NativeSqlite.queryStreamRead` into raw UTF-8 bytes.
 * `NativeSqlite.queryStreamRead`에서 반환된 Base64 인코딩 청크를 원시 UTF-8 바이트로 디코딩합니다.
 *
 * @param base64 - Base64-encoded payload chunk. Base64로 인코딩된 페이로드 청크입니다.
 * @returns Decoded byte array. 디코딩된 바이트 배열입니다.
 */
function decodeBase64ToBytes(base64: string): Uint8Array {
  if (!base64) return new Uint8Array(0);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Normalizes JS bind parameters into the JSON-serializable shape expected by Android `NativeSqlitePlugin`.
 * JS 바인드 매개변수를 Android `NativeSqlitePlugin`이 기대하는 JSON 직렬화 가능 형태로 정규화합니다.
 *
 * @param params - Positional SQL bind values. 위치 기반 SQL 바인드 값입니다.
 * @returns Normalized bind array. 정규화된 바인드 배열입니다.
 */
function normalizeBindParams(params?: readonly SqlBindValue[]): NativeSqliteBind[] {
  if (!params || params.length === 0) return [];
  return params.map((value) => {
    if (value instanceof Uint8Array) {
      return { type: "Buffer", data: Array.from(value) };
    }
    return value;
  });
}

/**
 * Returns whether a SQL statement is a `PRAGMA` directive that should be skipped inside Android transactions.
 * SQL 문이 Android 트랜잭션 내부에서 건너뛰어야 하는 `PRAGMA` 지시문인지 여부를 반환합니다.
 *
 * @param sql - Trimmed SQL statement. 공백이 제거된 SQL 문입니다.
 * @returns `true` if the statement begins with `PRAGMA`. 문이 `PRAGMA`로 시작하면 `true`입니다.
 */
function isPragmaStatement(sql: string): boolean {
  return /^\s*PRAGMA\b/i.test(sql);
}

/**
 * Creates a Capacitor Android SQLite executor backed by the `NativeSqlite` plugin.
 * Connection-level PRAGMAs (foreign keys, WAL, and low-memory limits for <= 4GB RAM devices)
 * are applied natively in `NativeSqlitePlugin.open()`.
 *
 * `NativeSqlite` 플러그인을 사용하는 Capacitor Android SQLite 실행기를 생성합니다.
 * 연결 수준 PRAGMA(외래 키, WAL, 4GB 이하 RAM 기기용 저메모리 제한)는
 * `NativeSqlitePlugin.open()`에서 네이티브로 적용됩니다.
 *
 * @param databaseName - SQLite database name on Android (default `"risuai-local"`). Android의 SQLite 데이터베이스 이름입니다(기본값 `"risuai-local"`).
 * @returns An initialized {@link ISqliteExecutor}. 초기화된 {@link ISqliteExecutor}입니다.
 */
export async function createCapacitorSqliteExecutor(
  databaseName = "risuai-local",
): Promise<ISqliteExecutor> {
  const { registerPlugin } = await import("@capacitor/core");
  const nativeSqlite = registerPlugin<NativeSqlitePlugin>("NativeSqlite");
  await nativeSqlite.open({ database: databaseName });

  const queue = new SqliteWriteQueue();

  async function runQuery<T>(
    sql: string,
    params?: readonly SqlBindValue[],
    transactionId?: string,
  ): Promise<T[]> {
    const { id } = await nativeSqlite.queryStreamOpen({
      queries: [{ sql, bind: normalizeBindParams(params) }],
      ...(transactionId ? { transactionId } : {}),
    });
    const rows: T[] = [];
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let fragments: string[] = [];
    let ended = false;
    let succeeded = false;

    const consume = (text: string) => {
      let start = 0;
      for (;;) {
        const end = text.indexOf("\n", start);
        if (end < 0) break;
        const tail = text.slice(start, end);
        const line = fragments.length ? [...fragments, tail].join("") : tail;
        fragments = [];
        const record = JSON.parse(line) as JsonObject;
        if (!record || record.queryIndex !== 0) {
          throw new Error("Invalid SQLite query stream order");
        }
        if (record.type === "end") {
          ended = true;
        } else if (
          record.type === "row" &&
          record.row !== null &&
          typeof record.row === "object" &&
          !Array.isArray(record.row)
        ) {
          rows.push(record.row as T);
        } else {
          throw new Error("Invalid SQLite query stream record");
        }
        start = end + 1;
      }
      if (start < text.length) fragments.push(text.slice(start));
    };

    let closeError: unknown = null;
    try {
      for (;;) {
        const chunk = await nativeSqlite.queryStreamRead({ id });
        if (chunk.data.length > MAX_STREAM_CHUNK_CHARS) {
          throw new Error("SQLite query stream chunk exceeds transport limit");
        }
        if (!chunk.done && chunk.data.length === 0) {
          throw new Error("SQLite query stream made no progress");
        }
        if (chunk.data.length > 0) {
          consume(
            decoder.decode(decodeBase64ToBytes(chunk.data), { stream: true }),
          );
        }
        if (chunk.done) break;
      }
      consume(decoder.decode());
      if (fragments.length > 0 || !ended) {
        throw new Error("Incomplete SQLite query stream");
      }
      succeeded = true;
    } finally {
      try {
        await nativeSqlite.queryStreamClose({ id });
      } catch (error) {
        if (succeeded) closeError = error;
      }
    }
    if (closeError) throw closeError;
    return rows;
  }

  async function runSingleWrite(
    sql: string,
    params?: readonly SqlBindValue[],
    txId?: string,
  ): Promise<SqliteRunResult> {
    const statement: NativeSqliteStatement = {
      sql,
      bind: normalizeBindParams(params),
    };
    if (txId) {
      const res = await nativeSqlite.executeBatch({
        id: txId,
        statements: [statement],
      });
      return { changes: Number(res?.changes ?? res?.statements ?? 0) };
    }
    const tx = await nativeSqlite.beginTransaction({ expectedRevision: null });
    try {
      const res = await nativeSqlite.executeBatch({
        id: tx.id,
        statements: [statement],
      });
      await nativeSqlite.commitTransaction({ id: tx.id });
      return { changes: Number(res?.changes ?? res?.statements ?? 0) };
    } catch (error) {
      await nativeSqlite.rollbackTransaction({ id: tx.id }).catch(() => {});
      throw error;
    }
  }

  return {
    query: (sql, params) => runQuery(sql, params),
    execute: (sql, params) => queue.run(() => runSingleWrite(sql, params)),
    execBatch: (sql) =>
      queue.run(async () => {
        const statements = splitSqlStatements(sql)
          .filter((s) => !isPragmaStatement(s))
          .map((s) => ({ sql: s, bind: [] }));
        if (statements.length === 0) return;
        const tx = await nativeSqlite.beginTransaction({
          expectedRevision: null,
        });
        try {
          await nativeSqlite.executeBatch({ id: tx.id, statements });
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
          query: (sql, params) => runQuery(sql, params, tx.id),
          execute: (sql, params) => runSingleWrite(sql, params, tx.id),
          execBatch: async (sql) => {
            const statements = splitSqlStatements(sql)
              .filter((s) => !isPragmaStatement(s))
              .map((s) => ({ sql: s, bind: [] }));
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
