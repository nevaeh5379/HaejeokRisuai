import type { JsonObject, SqlBindValue } from "../../../shared/protocol/json.ts";
import { parseJsonObject } from "../../../shared/protocol/jsonValue.ts";
import {
  splitSqlStatements,
  SqliteWriteQueue,
  type ISqliteExecutor,
  type SqliteBatchStatement,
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
const MAX_NATIVE_BATCH_STATEMENTS = 100;
const MAX_NATIVE_BATCH_BYTES = 128 * 1024;

function decodeBase64ToBytes(base64: string): Uint8Array {
  if (!base64) return new Uint8Array(0);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function normalizeBindParams(
  params?: readonly SqlBindValue[],
): NativeSqliteBind[] {
  if (!params || params.length === 0) return [];
  return params.map((value) => {
    if (value instanceof Uint8Array) {
      return { type: "Buffer", data: Array.from(value) };
    }
    return value;
  });
}

function isPragmaStatement(sql: string): boolean {
  return /^\s*PRAGMA\b/i.test(sql);
}

function executableStatements(sql: string): NativeSqliteStatement[] {
  return splitSqlStatements(sql)
    .filter((statement) => !isPragmaStatement(statement))
    .map((statement) => ({ sql: statement, bind: [] }));
}

function batchChanges(result: {
  statements: number;
  changes?: number;
}): number {
  return Number(result.changes ?? result.statements);
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

class QueryStreamReader {
  private readonly rows: JsonObject[] = [];
  private readonly decoder = new TextDecoder("utf-8", { fatal: true });
  private fragments: string[] = [];
  private ended = false;
  private succeeded = false;

  constructor(
    private readonly nativeSqlite: NativeSqlitePlugin,
    private readonly id: string,
  ) {}

  private recordFromLine(line: string): void {
    const record = parseJsonObject(JSON.parse(line));
    if (!record || record.queryIndex !== 0) {
      throw new Error("Invalid SQLite query stream order");
    }
    if (record.type === "end") {
      this.ended = true;
      return;
    }
    if (record.type !== "row") {
      throw new Error("Invalid SQLite query stream record");
    }
    const row = parseJsonObject(record.row);
    if (!row) throw new Error("Invalid SQLite query stream record");
    this.rows.push(row);
  }

  private consume(text: string): void {
    let start = 0;
    for (;;) {
      const end = text.indexOf("\n", start);
      if (end < 0) break;
      const tail = text.slice(start, end);
      const line = this.fragments.length
        ? [...this.fragments, tail].join("")
        : tail;
      this.fragments = [];
      this.recordFromLine(line);
      start = end + 1;
    }
    if (start < text.length) this.fragments.push(text.slice(start));
  }

  private finish(): void {
    this.consume(this.decoder.decode());
    if (this.fragments.length > 0 || !this.ended) {
      throw new Error("Incomplete SQLite query stream");
    }
    this.succeeded = true;
  }

  private async readChunks(): Promise<void> {
    for (;;) {
      const chunk = await this.nativeSqlite.queryStreamRead({ id: this.id });
      if (chunk.data.length > MAX_STREAM_CHUNK_CHARS) {
        throw new Error("SQLite query stream chunk exceeds transport limit");
      }
      if (!chunk.done && chunk.data.length === 0) {
        throw new Error("SQLite query stream made no progress");
      }
      if (chunk.data.length > 0) {
        this.consume(
          this.decoder.decode(decodeBase64ToBytes(chunk.data), {
            stream: true,
          }),
        );
      }
      if (chunk.done) {
        this.finish();
        return;
      }
    }
  }

  async run(): Promise<JsonObject[]> {
    let closeError: Error | null = null;
    try {
      await this.readChunks();
    } finally {
      try {
        await this.nativeSqlite.queryStreamClose({ id: this.id });
      } catch (error) {
        if (this.succeeded) closeError = toError(error);
      }
    }
    if (closeError) throw closeError;
    return this.rows;
  }
}

/**
 * Estimates serialized bridge byte size for one native SQLite statement
 * without allocating a JSON string copy.
 * JSON 문자열 복사 할당 없이 네이티브 SQLite 문장 하나의 브리지 직렬화 바이트 크기를 추정한다.
 *
 * @param statement - Prepared native statement. 준비된 네이티브 문장.
 * @returns Approximate payload byte count. 대략적인 페이로드 바이트 수.
 */
function estimateStatementBytes(statement: NativeSqliteStatement): number {
  let bytes = statement.sql.length;
  for (const value of statement.bind ?? []) {
    if (typeof value === "string") {
      bytes += value.length;
    } else if (
      typeof value === "object" &&
      value !== null &&
      "data" in value &&
      Array.isArray(value.data)
    ) {
      bytes += value.data.length * 2;
    } else {
      bytes += 16;
    }
  }
  return bytes;
}

/**
 * Sends parameterized write statements to `NativeSqlite.executeBatch` in
 * bounded statement-count and byte-size chunks.
 * 매개변수화된 쓰기 문장을 문장 수·바이트 크기 상한 청크로 나누어 `NativeSqlite.executeBatch`에 전송한다.
 *
 * @param nativeSqlite - Android native SQLite plugin handle. Android 네이티브 SQLite 플러그인 핸들.
 * @param transactionId - Active native transaction ID. 활성 네이티브 트랜잭션 ID.
 * @param statements - Ordered statements to execute. 순서대로 실행할 문장 목록.
 */
async function sendNativeStatementBatches(
  nativeSqlite: NativeSqlitePlugin,
  transactionId: string,
  statements: readonly SqliteBatchStatement[],
): Promise<void> {
  let chunk: NativeSqliteStatement[] = [];
  let chunkBytes = 0;

  for (const item of statements) {
    const nativeStatement: NativeSqliteStatement = {
      sql: item.sql,
      bind: normalizeBindParams(item.params),
    };
    const statementBytes = estimateStatementBytes(nativeStatement);
    const exceedsCount = chunk.length >= MAX_NATIVE_BATCH_STATEMENTS;
    const exceedsBytes =
      chunk.length > 0 && chunkBytes + statementBytes > MAX_NATIVE_BATCH_BYTES;
    if (exceedsCount || exceedsBytes) {
      await nativeSqlite.executeBatch({ id: transactionId, statements: chunk });
      chunk = [];
      chunkBytes = 0;
    }
    chunk.push(nativeStatement);
    chunkBytes += statementBytes;
  }
  if (chunk.length > 0) {
    await nativeSqlite.executeBatch({ id: transactionId, statements: chunk });
  }
}

function createTransactionExecutor(
  nativeSqlite: NativeSqlitePlugin,
  transactionId: string,
  runQuery: (
    sql: string,
    params: readonly SqlBindValue[] | undefined,
  ) => Promise<JsonObject[]>,
  runSingleWrite: (
    sql: string,
    params: readonly SqlBindValue[] | undefined,
  ) => Promise<SqliteRunResult>,
): ISqliteExecutor {
  const executor: ISqliteExecutor = {
    query: (
      sql: string,
      params?: readonly SqlBindValue[],
    ) => runQuery(sql, params),
    execute: (sql, params) => runSingleWrite(sql, params),
    executeBatch: (statements) =>
      sendNativeStatementBatches(nativeSqlite, transactionId, statements),
    execBatch: async (sql) => {
      const statements = executableStatements(sql);
      if (statements.length > 0) {
        await nativeSqlite.executeBatch({
          id: transactionId,
          statements,
        });
      }
    },
    transaction: (inner) => inner(executor),
    close: async () => {},
  };
  return executor;
}

function createRunQuery(
  nativeSqlite: NativeSqlitePlugin,
) {
  return async (
    sql: string,
    params?: readonly SqlBindValue[],
    transactionId?: string,
  ): Promise<JsonObject[]> => {
    const { id } = await nativeSqlite.queryStreamOpen({
      queries: [{ sql, bind: normalizeBindParams(params) }],
      ...(transactionId ? { transactionId } : {}),
    });
    return await new QueryStreamReader(nativeSqlite, id).run();
  };
}

function createRunSingleWrite(nativeSqlite: NativeSqlitePlugin) {
  return async (
    sql: string,
    params?: readonly SqlBindValue[],
    txId?: string,
  ): Promise<SqliteRunResult> => {
    const statement: NativeSqliteStatement = {
      sql,
      bind: normalizeBindParams(params),
    };
    if (txId) {
      const result = await nativeSqlite.executeBatch({
        id: txId,
        statements: [statement],
      });
      return { changes: batchChanges(result) };
    }
    const transaction = await nativeSqlite.beginTransaction({
      expectedRevision: null,
    });
    try {
      const result = await nativeSqlite.executeBatch({
        id: transaction.id,
        statements: [statement],
      });
      await nativeSqlite.commitTransaction({ id: transaction.id });
      return { changes: batchChanges(result) };
    } catch (error) {
      await nativeSqlite
        .rollbackTransaction({ id: transaction.id })
        .catch(() => undefined);
      throw toError(error);
    }
  };
}

function createRunBatch(nativeSqlite: NativeSqlitePlugin) {
  return async (sql: string): Promise<void> => {
    const statements = executableStatements(sql);
    if (statements.length === 0) return;
    const transaction = await nativeSqlite.beginTransaction({
      expectedRevision: null,
    });
    try {
      await nativeSqlite.executeBatch({
        id: transaction.id,
        statements,
      });
      await nativeSqlite.commitTransaction({ id: transaction.id });
    } catch (error) {
      await nativeSqlite
        .rollbackTransaction({ id: transaction.id })
        .catch(() => undefined);
      throw toError(error);
    }
  };
}

/**
 * Creates a Capacitor Android SQLite executor backed by `NativeSqlite`.
 */
export async function createCapacitorSqliteExecutor(
  databaseName = "risuai-local",
): Promise<ISqliteExecutor> {
  const { registerPlugin } = await import("@capacitor/core");
  const nativeSqlite = registerPlugin<NativeSqlitePlugin>("NativeSqlite");
  await nativeSqlite.open({ database: databaseName });
  const queue = new SqliteWriteQueue();

  const runQuery = createRunQuery(nativeSqlite);
  const runSingleWrite = createRunSingleWrite(nativeSqlite);
  const runBatch = createRunBatch(nativeSqlite);

  return {
    query: (sql, params) => runQuery(sql, params),
    execute: (sql, params) => queue.run(() => runSingleWrite(sql, params)),
    execBatch: (sql) => queue.run(() => runBatch(sql)),
    transaction: <T>(fn: (tx: ISqliteExecutor) => Promise<T>) =>
      queue.run(async () => {
        const transaction = await nativeSqlite.beginTransaction({
          expectedRevision: null,
        });
        const txExecutor = createTransactionExecutor(
          nativeSqlite,
          transaction.id,
          (sql, params) => runQuery(sql, params, transaction.id),
          (sql, params) => runSingleWrite(sql, params, transaction.id),
        );
        try {
          const result = await fn(txExecutor);
          await nativeSqlite.commitTransaction({ id: transaction.id });
          return result;
        } catch (error) {
          await nativeSqlite
            .rollbackTransaction({ id: transaction.id })
            .catch(() => undefined);
          throw toError(error);
        }
      }),
    close: () => queue.run(() => nativeSqlite.close()),
  };
}
