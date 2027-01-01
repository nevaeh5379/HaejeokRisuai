import { z } from "zod";
import { toBoundaryError } from "../../../shared/protocol/boundaries/error.ts";
import type { SqlBindValue } from "../../common/sqlDialect.ts";
import {
  splitSqlStatements,
  SqliteWriteQueue,
  type ISqliteExecutor,
  type SqliteBatchStatement,
  type SqliteRow,
  type SqliteRunResult,
} from "./executor.ts";

/**
 * Zod schema validating one NDJSON cell value emitted by Android
 * `SqliteQueryJsonWriter`.
 * Android `SqliteQueryJsonWriter`가 출력하는 단일 NDJSON 셀 값을 검증하는 Zod 스키마.
 */
const sqliteCellValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.number()),
]);

/**
 * Zod schema validating one NDJSON record emitted by Android
 * `SqliteQueryJsonWriter` at the bridge boundary without double deep-cloning.
 * 이중 깊은 복사 없이 브리지 경계에서 Android `SqliteQueryJsonWriter`가 출력하는
 * 단일 NDJSON 레코드를 검증하는 Zod 스키마.
 */
const sqliteQueryStreamRecordSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("end"),
    queryIndex: z.number(),
  }),
  z.strictObject({
    type: z.literal("row"),
    queryIndex: z.number(),
    row: z.record(z.string(), sqliteCellValueSchema),
  }),
]);

/** JSON-serializable bind shape accepted by the Android `NativeSqlite` plugin. */
type NativeSqliteBind =
  | SqlBindValue
  | { type: "Buffer"; data: number[] };

interface NativeSqliteStatement {
  sql: string;
  bind?: NativeSqliteBind[];
}

export interface NativeSqlitePlugin {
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
  restoreOpen?(options: {
    expectedRevision?: number | null;
    transactionId?: string;
  }): Promise<{ id: string }>;
  restoreAppend?(options: { id: string; data: string }): Promise<void>;
  restoreFinish?(options: { id: string }): Promise<{ statements: number }>;
  restoreAbort?(options: { id: string }): Promise<void>;
  commitTransaction(options: { id: string }): Promise<void>;
  rollbackTransaction(options: { id: string }): Promise<void>;
}

const MAX_STREAM_CHUNK_CHARS = 256 * 1024;
const MAX_NATIVE_BATCH_STATEMENTS = 100;
const MAX_NATIVE_BATCH_BYTES = 128 * 1024;
/**
 * Maximum UTF-16 code units encoded per `restoreAppend` chunk so UTF-8 + base64
 * expansion stays safely below Android's 256 KiB transport limit.
 * UTF-8 및 base64 확장 후에도 Android 256 KiB 전송 한도 아래에 머물도록 하는
 * `restoreAppend` 청크당 최대 UTF-16 코드 단위 수.
 */
const MAX_WRITE_STREAM_SLICE_CHARS = 48 * 1024;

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
  return result.changes ?? result.statements;
}

class QueryStreamReader {
  private readonly rows: SqliteRow[] = [];
  private readonly decoder = new TextDecoder("utf-8", { fatal: true });
  private fragments: string[] = [];
  private ended = false;
  private succeeded = false;

  constructor(
    private readonly nativeSqlite: NativeSqlitePlugin,
    private readonly id: string,
  ) {}

  private recordFromLine(line: string): void {
    let parsed: z.ZodSafeParseResult<
      z.infer<typeof sqliteQueryStreamRecordSchema>
    >;
    try {
      parsed = sqliteQueryStreamRecordSchema.safeParse(JSON.parse(line));
    } catch {
      throw new Error("Invalid SQLite query stream record");
    }
    if (!parsed.success || parsed.data.queryIndex !== 0) {
      throw new Error("Invalid SQLite query stream record");
    }
    if (parsed.data.type === "end") {
      this.ended = true;
      return;
    }
    this.rows.push(parsed.data.row);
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

  async run(): Promise<SqliteRow[]> {
    let closeError: Error | null = null;
    try {
      await this.readChunks();
    } finally {
      try {
        await this.nativeSqlite.queryStreamClose({ id: this.id });
      } catch (error) {
        if (this.succeeded) closeError = toBoundaryError(error);
      }
    }
    if (closeError) throw closeError;
    return this.rows;
  }
}

function encodeBytesToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  let binary = "";
  const step = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += step) {
    const slice = bytes.subarray(offset, offset + step);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/**
 * Returns whether all bind parameters in `statement` are JSON scalar types
 * accepted by Android's `SqliteRestoreStreamParser`.
 * `statement`의 모든 바인드 매개변수가 Android `SqliteRestoreStreamParser`가
 * 허용하는 JSON 스칼라 타입인지 반환한다.
 *
 * @param statement - Prepared native statement. 준비된 네이티브 문장.
 * @returns `true` if streamable via `restoreOpen`. `restoreOpen`으로 스트리밍 가능하면 `true`.
 */
function canStreamNativeStatement(statement: NativeSqliteStatement): boolean {
  for (const value of statement.bind ?? []) {
    if (
      value !== null &&
      typeof value !== "string" &&
      typeof value !== "number" &&
      typeof value !== "boolean"
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Computes a surrogate-pair-safe end index for slicing a JS string into bounded
 * UTF-8 transport chunks.
 * 서로게이트 쌍을 자르지 않고 JS 문자열을 제한된 UTF-8 전송 청크로 분할할 끝 인덱스를 계산한다.
 *
 * @param text - Source string. 원본 문자열.
 * @param start - Slice start offset. 슬라이스 시작 오프셋.
 * @param maxChars - Maximum UTF-16 code units per slice. 슬라이스당 최대 UTF-16 코드 단위 수.
 * @returns Safe exclusive end index. 안전한 배타적 끝 인덱스.
 */
function nextSurrogateSafeSliceEnd(
  text: string,
  start: number,
  maxChars: number,
): number {
  let end = Math.min(text.length, start + maxChars);
  if (end < text.length) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      end -= 1;
    }
  }
  return end > start ? end : Math.min(text.length, start + 1);
}

/**
 * Streams one or more SQL statements into an active Android native SQLite
 * transaction via `restoreOpen` / `restoreAppend` / `restoreFinish` in bounded
 * base64 chunks so large strings never OOM Capacitor's JSON bridge.
 * 대용량 문자열이 Capacitor JSON 브리지에서 OOM을 일으키지 않도록 제한된 base64 청크로
 * `restoreOpen` / `restoreAppend` / `restoreFinish`를 통해 활성 Android 네이티브 SQLite
 * 트랜잭션에 문장을 스트리밍한다.
 *
 * @param nativeSqlite - Android native SQLite plugin handle. Android 네이티브 SQLite 플러그인 핸들.
 * @param transactionId - Active native transaction ID. 활성 네이티브 트랜잭션 ID.
 * @param statements - Streamable statements to execute. 실행할 스트리밍 가능 문장 목록.
 * @returns Statement execution summary. 문장 실행 요약.
 */
async function streamStatementsIntoTransaction(
  nativeSqlite: NativeSqlitePlugin,
  transactionId: string,
  statements: readonly NativeSqliteStatement[],
): Promise<{ statements: number }> {
  if (
    !nativeSqlite.restoreOpen ||
    !nativeSqlite.restoreAppend ||
    !nativeSqlite.restoreFinish ||
    !nativeSqlite.restoreAbort
  ) {
    return await nativeSqlite.executeBatch({
      id: transactionId,
      statements: [...statements],
    });
  }

  const payload = JSON.stringify(statements);
  const encoder = new TextEncoder();
  const { id } = await nativeSqlite.restoreOpen({ transactionId });
  try {
    let offset = 0;
    while (offset < payload.length) {
      const end = nextSurrogateSafeSliceEnd(
        payload,
        offset,
        MAX_WRITE_STREAM_SLICE_CHARS,
      );
      const encodedChunk = encodeBytesToBase64(
        encoder.encode(payload.slice(offset, end)),
      );
      await nativeSqlite.restoreAppend({ id, data: encodedChunk });
      offset = end;
    }
    return await nativeSqlite.restoreFinish({ id });
  } catch (error) {
    await nativeSqlite.restoreAbort({ id }).catch(() => undefined);
    throw toBoundaryError(error);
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
  let bytes = statement.sql.length * 2;
  for (const value of statement.bind ?? []) {
    if (typeof value === "string") {
      bytes += value.length * 2;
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
 * Executes a single statement inside an active native transaction, using the
 * chunked write stream automatically when the statement exceeds the bridge
 * payload budget.
 * 활성 네이티브 트랜잭션 안에서 단일 문장을 실행하며, 문장이 브리지 페이로드 상한을
 * 초과하면 자동으로 청크 쓰기 스트림을 사용한다.
 *
 * @param nativeSqlite - Android native SQLite plugin handle. Android 네이티브 SQLite 플러그인 핸들.
 * @param transactionId - Active native transaction ID. 활성 네이티브 트랜잭션 ID.
 * @param statement - Prepared native statement. 준비된 네이티브 문장.
 * @returns Statement execution result. 문장 실행 결과.
 */
async function executeNativeStatementInTransaction(
  nativeSqlite: NativeSqlitePlugin,
  transactionId: string,
  statement: NativeSqliteStatement,
): Promise<{ statements: number; changes?: number }> {
  if (
    estimateStatementBytes(statement) > MAX_NATIVE_BATCH_BYTES &&
    canStreamNativeStatement(statement)
  ) {
    return await streamStatementsIntoTransaction(nativeSqlite, transactionId, [
      statement,
    ]);
  }
  return await nativeSqlite.executeBatch({
    id: transactionId,
    statements: [statement],
  });
}

/**
 * Sends parameterized write statements to Android `NativeSqlite` in bounded
 * statement-count and byte-size chunks, automatically streaming oversized
 * statements through `restoreOpen` / `restoreAppend` / `restoreFinish`.
 * 매개변수화된 쓰기 문장을 문장 수·바이트 크기 상한 청크로 나누어 Android `NativeSqlite`에
 * 전송하며, 상한을 초과하는 대형 문장은 `restoreOpen` / `restoreAppend` / `restoreFinish`로
 * 자동 스트리밍한다.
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
    if (
      statementBytes > MAX_NATIVE_BATCH_BYTES &&
      canStreamNativeStatement(nativeStatement)
    ) {
      if (chunk.length > 0) {
        await nativeSqlite.executeBatch({ id: transactionId, statements: chunk });
        chunk = [];
        chunkBytes = 0;
      }
      await streamStatementsIntoTransaction(nativeSqlite, transactionId, [
        nativeStatement,
      ]);
      continue;
    }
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
  ) => Promise<SqliteRow[]>,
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
  ): Promise<SqliteRow[]> => {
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
      const result = await executeNativeStatementInTransaction(
        nativeSqlite,
        txId,
        statement,
      );
      return { changes: batchChanges(result) };
    }
    const transaction = await nativeSqlite.beginTransaction({
      expectedRevision: null,
    });
    try {
      const result = await executeNativeStatementInTransaction(
        nativeSqlite,
        transaction.id,
        statement,
      );
      await nativeSqlite.commitTransaction({ id: transaction.id });
      return { changes: batchChanges(result) };
    } catch (error) {
      await nativeSqlite
        .rollbackTransaction({ id: transaction.id })
        .catch(() => undefined);
      throw toBoundaryError(error);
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
      throw toBoundaryError(error);
    }
  };
}

/**
 * Creates a Capacitor Android SQLite executor backed by the given `NativeSqlite`
 * plugin instance (exported for testing and direct plugin injection).
 * 지정된 `NativeSqlite` 플러그인 인스턴스를 감싸는 Capacitor Android SQLite 실행기를
 * 생성한다(테스트 및 직접 플러그인 주입용으로 내보냄).
 *
 * @param nativeSqlite - Android native SQLite plugin handle. Android 네이티브 SQLite 플러그인 핸들.
 * @returns Configured {@link ISqliteExecutor}. 구성된 {@link ISqliteExecutor}.
 */
export function createCapacitorSqliteExecutorFromPlugin(
  nativeSqlite: NativeSqlitePlugin,
): ISqliteExecutor {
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
          throw toBoundaryError(error);
        }
      }),
    close: () => queue.run(() => nativeSqlite.close()),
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
  return createCapacitorSqliteExecutorFromPlugin(nativeSqlite);
}
