import {
  Kysely,
  SqliteAdapter,
  SqliteDriver,
  SqliteIntrospector,
  SqliteQueryCompiler,
  type CompiledQuery,
  type DatabaseConnection,
  type Driver,
  type QueryResult,
} from "kysely";
import type { JsonObject } from "../../../shared/protocol/json.ts";
import {
  executeStatements,
  type ISqliteExecutor,
  type SqliteBatchStatement,
} from "../adapters/executor.ts";
import { bytesToBase64 } from "./binaryEncoding.ts";
import { SqliteRelationalPlugin } from "./kyselyPlugin.ts";
import type { SqliteWriteBatchController } from "./sqlHelpers.ts";
import { classifySqlStatement } from "./sqlTokenizer.ts";
import type { SqliteDatabase } from "./type.ts";

const MAX_BATCH_STATEMENTS = 128;
const MAX_BATCH_BIND_BYTES = 256 * 1024;

type NormalizedBindValue = string | number | null;

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
}

interface ActiveTransactionState {
  readonly finishDeferred: Deferred<void>;
  readonly txPromise: Promise<void>;
}

/**
 * Sentinel error rejected into the transaction barrier on explicit rollback so
 * `rollbackTransaction` can distinguish expected rollbacks from real failures.
 * 명시적 롤백 시 트랜잭션 배리어에 전달하여 예상된 롤백과 실제 오류를 구분하는 센티널 오류.
 */
class SqliteRollbackSignal extends Error {
  constructor() {
    super("SQLite transaction rolled back");
    this.name = "SqliteRollbackSignal";
  }
}

/**
 * Creates a manually settled promise pair used to bridge callback-scoped transactions.
 * 콜백 스코프 트랜잭션을 연결할 때 사용하는 수동 제어 프로미스 쌍을 생성한다.
 *
 * @returns Deferred controller object. 지연 완료 컨트롤러 객체.
 */
function createDeferred<T>(): Deferred<T> {
  let resolveFn: (value: T) => void = () => {};
  let rejectFn: (reason: unknown) => void = () => {};
  const promise = new Promise<T>((resolve, reject) => {
    resolveFn = resolve;
    rejectFn = reject;
  });
  return {
    promise,
    resolve: resolveFn,
    reject: rejectFn,
  };
}

/**
 * Serializes an object with `JSON.stringify`, exposing the real runtime possibility
 * of an `undefined` return (for example, objects whose `toJSON` returns `undefined`).
 * 객체를 `JSON.stringify`로 직렬화하며 `toJSON`이 `undefined`를 반환하는 경우 등
 * 런타임에 `undefined`가 반환될 수 있음을 타입으로 반영한다.
 *
 * @param value - Non-null object parameter. null이 아닌 객체 매개변수.
 * @returns JSON string, or `undefined` when omitted by `toJSON`. JSON 문자열 또는 `toJSON`에 의해 생략되면 `undefined`.
 */
function safeJsonStringify(value: object): string | undefined {
  return JSON.stringify(value);
}

/**
 * Normalizes an object parameter into a SQLite-safe scalar bind value.
 * 객체 매개변수를 SQLite 안전한 스칼라 바인드 값으로 정규화한다.
 *
 * @param value - Non-null object parameter. null이 아닌 객체 매개변수.
 * @returns Normalized scalar bind value. 정규화된 스칼라 바인드 값.
 */
function normalizeObjectBindValue(value: object): NormalizedBindValue {
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Uint8Array) return bytesToBase64(value);
  return safeJsonStringify(value) ?? null;
}

/**
 * Normalizes a single Kysely query parameter into a SQLite-safe bind value.
 * Kysely 쿼리 매개변수 하나를 SQLite 안전한 바인드 값으로 정규화한다.
 *
 * @param value - Raw parameter from Kysely. Kysely가 전달한 원시 매개변수.
 * @returns Normalized scalar bind value. 정규화된 스칼라 바인드 값.
 */
function normalizeBindValue(value: unknown): NormalizedBindValue {
  if (value === undefined || value === null) return null;
  switch (typeof value) {
    case "boolean":
      return value ? 1 : 0;
    case "bigint":
      return Number(value);
    case "number":
      return Number.isFinite(value) ? value : null;
    case "string":
      return value;
    case "object":
      return normalizeObjectBindValue(value);
    default:
      return String(value);
  }
}

/**
 * Normalizes a compiled parameter list into SQLite-safe scalar bind values.
 * 컴파일된 매개변수 목록을 SQLite 안전한 스칼라 바인드 값 배열로 정규화한다.
 *
 * @param parameters - Raw Kysely parameter list. 원시 Kysely 매개변수 목록.
 * @returns Normalized bind parameter array. 정규화된 바인드 매개변수 배열.
 */
function normalizeBindParams(
  parameters: CompiledQuery["parameters"],
): readonly NormalizedBindValue[] {
  return parameters.map((value) => normalizeBindValue(value));
}

/**
 * Estimates serialized bind payload size for write-batch chunk flushing.
 * 쓰기 배치 청크 플러시 기준에 사용할 직렬화 바인드 크기를 추정한다.
 *
 * @param sql - SQL statement text. SQL 문장 문자열.
 * @param params - Normalized bind values. 정규화된 바인드 값 목록.
 * @returns Approximate byte size. 대략적인 바이트 크기.
 */
function estimateStatementBytes(
  sql: string,
  params: readonly NormalizedBindValue[],
): number {
  let bytes = sql.length;
  for (const param of params) {
    if (typeof param === "string") {
      bytes += param.length * 2 + 16;
    } else if (typeof param === "number") {
      bytes += 16;
    } else {
      bytes += 8;
    }
  }
  return bytes;
}

/**
 * Quotes a SQLite savepoint identifier safely with double quotes.
 * SQLite 세이브포인트 식별자를 이중 따옴표로 안전하게 이스케이프한다.
 *
 * @param name - Raw savepoint name. 원시 세이브포인트 이름.
 * @returns Double-quoted SQLite identifier. 이중 따옴표로 감싼 SQLite 식별자.
 */
function quoteSavepointName(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/**
 * Single-connection Kysely `DatabaseConnection` backed by {@link ISqliteExecutor}
 * with optional write batching inside active transactions.
 * 활성 트랜잭션 안에서 선택적 쓰기 배칭을 지원하는 {@link ISqliteExecutor} 기반
 * 단일 커넥션 Kysely `DatabaseConnection`.
 */
class SqliteExecutorConnection implements DatabaseConnection {
  private readonly rootExecutor: ISqliteExecutor;
  private activeTxExecutor: ISqliteExecutor | null = null;
  private txState: ActiveTransactionState | null = null;
  private batchDepth = 0;
  private readonly batchBuffer: SqliteBatchStatement[] = [];
  private batchBytes = 0;
  private bridgeConnection: DatabaseConnection | null = null;
  private pendingRows: readonly JsonObject[] = [];

  constructor(rootExecutor: ISqliteExecutor) {
    this.rootExecutor = rootExecutor;
  }

  private async getBridgeConnection(): Promise<DatabaseConnection> {
    if (this.bridgeConnection) return this.bridgeConnection;
    const driver = new SqliteDriver({
      database: {
        close() {
          // Lifecycle is owned by the outer SqliteExecutorDriver.
        },
        prepare: () => ({
          reader: true,
          all: () => [...this.pendingRows],
          run: () => ({ changes: 0, lastInsertRowid: 0 }),
          iterate: () => this.pendingRows[Symbol.iterator](),
        }),
      },
    });
    await driver.init();
    this.bridgeConnection = await driver.acquireConnection();
    return this.bridgeConnection;
  }

  private getActiveExecutor(): ISqliteExecutor {
    return this.activeTxExecutor ?? this.rootExecutor;
  }

  private clearBatchBuffer(): void {
    this.batchBuffer.length = 0;
    this.batchBytes = 0;
  }

  async flushBatch(): Promise<void> {
    if (this.batchBuffer.length === 0) return;
    const statements = this.batchBuffer.slice();
    this.clearBatchBuffer();
    await executeStatements(this.getActiveExecutor(), statements);
  }

  async withBatchedWrites<T>(fn: () => Promise<T>): Promise<T> {
    this.batchDepth += 1;
    try {
      const result = await fn();
      if (this.batchDepth === 1) await this.flushBatch();
      return result;
    } catch (error) {
      if (this.batchDepth === 1) this.clearBatchBuffer();
      throw error;
    } finally {
      this.batchDepth -= 1;
    }
  }

  async beginTransaction(): Promise<void> {
    if (this.txState) {
      throw new Error("Nested transactions are not supported on SQLite connection");
    }
    const readyDeferred = createDeferred<void>();
    const finishDeferred = createDeferred<void>();
    const txPromise = Promise.resolve().then(() =>
      this.rootExecutor.transaction(async (txExecutor) => {
        this.activeTxExecutor = txExecutor;
        readyDeferred.resolve();
        try {
          await finishDeferred.promise;
        } finally {
          this.activeTxExecutor = null;
        }
      }),
    );
    const guardedTxPromise = txPromise.catch((error: unknown) => {
      readyDeferred.reject(error);
      throw error;
    });
    this.txState = { finishDeferred, txPromise: guardedTxPromise };
    try {
      await readyDeferred.promise;
    } catch (error) {
      // Prevent unhandled rejection warning since caller receives `error` from `readyDeferred`.
      // 호출자가 `readyDeferred`를 통해 오류를 받으므로 미처리 프로미스 거부 경고를 방지한다.
      void guardedTxPromise.catch(() => {});
      this.txState = null;
      this.activeTxExecutor = null;
      throw error;
    }
  }

  async commitTransaction(): Promise<void> {
    const state = this.txState;
    if (!state) {
      throw new Error("Cannot commit: no active SQLite transaction");
    }
    try {
      await this.flushBatch();
    } catch (error) {
      state.finishDeferred.reject(new SqliteRollbackSignal());
      await state.txPromise.catch((txError: unknown) => {
        if (!(txError instanceof SqliteRollbackSignal)) throw txError;
      });
      this.txState = null;
      throw error;
    }
    state.finishDeferred.resolve();
    try {
      await state.txPromise;
    } finally {
      this.txState = null;
    }
  }

  async rollbackTransaction(): Promise<void> {
    const state = this.txState;
    if (!state) {
      throw new Error("Cannot rollback: no active SQLite transaction");
    }
    this.clearBatchBuffer();
    state.finishDeferred.reject(new SqliteRollbackSignal());
    try {
      await state.txPromise;
    } catch (error) {
      if (!(error instanceof SqliteRollbackSignal)) throw error;
    } finally {
      this.txState = null;
    }
  }

  async executeSavepointCommand(sql: string): Promise<void> {
    await this.flushBatch();
    await this.getActiveExecutor().execute(sql);
  }

  async execBatchInTransaction(sql: string): Promise<void> {
    if (!this.activeTxExecutor) {
      throw new Error(
        "Cannot execute transactional DDL batch without an active SQLite transaction",
      );
    }
    await this.flushBatch();
    await this.activeTxExecutor.execBatch(sql);
  }

  private async enqueueBatchedWrite(
    sql: string,
    params: readonly NormalizedBindValue[],
  ): Promise<void> {
    const estimated = estimateStatementBytes(sql, params);
    const exceedsCount = this.batchBuffer.length >= MAX_BATCH_STATEMENTS;
    const exceedsBytes =
      this.batchBuffer.length > 0 &&
      this.batchBytes + estimated > MAX_BATCH_BIND_BYTES;
    if (exceedsCount || exceedsBytes) {
      await this.flushBatch();
    }
    this.batchBuffer.push({ sql, params });
    this.batchBytes += estimated;
    if (
      this.batchBuffer.length >= MAX_BATCH_STATEMENTS ||
      this.batchBytes >= MAX_BATCH_BIND_BYTES
    ) {
      await this.flushBatch();
    }
  }

  async executeQuery<R>(
    compiledQuery: CompiledQuery,
  ): Promise<QueryResult<R>> {
    const params = normalizeBindParams(compiledQuery.parameters);
    const routing = classifySqlStatement(compiledQuery.sql);
    const canBatch =
      routing.batchableWrite &&
      this.batchDepth > 0 &&
      this.activeTxExecutor !== null;
    if (canBatch) {
      await this.enqueueBatchedWrite(compiledQuery.sql, params);
      return { rows: [], numAffectedRows: BigInt(0) };
    }
    await this.flushBatch();
    const executor = this.getActiveExecutor();
    if (routing.returnsRows) {
      const rows = await executor.query(compiledQuery.sql, params);
      const bridge = await this.getBridgeConnection();
      this.pendingRows = rows;
      try {
        return await bridge.executeQuery<R>(compiledQuery);
      } finally {
        this.pendingRows = [];
      }
    }
    const result = await executor.execute(compiledQuery.sql, params);
    return { rows: [], numAffectedRows: BigInt(result.changes) };
  }

  streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error("Streaming queries are not supported by SqliteExecutorConnection");
  }
}

/**
 * Direct-handoff FIFO async mutex serializing access to the single SQLite
 * Kysely connection in O(1) amortized scheduling per lock/unlock so concurrent
 * transactions queue cleanly without thundering-herd wakeups, and
 * non-transactional reads never piggyback onto an active transaction.
 * 단일 SQLite Kysely 커넥션 접근을 잠금·해제당 분할 상환 O(1)로 직렬화하는
 * 직접 인계 FIFO 비동기 뮤텍스. 동시 트랜잭션이 대량 재깨움 없이 순서대로
 * 대기하게 하며, 비-트랜잭션 읽기가 활성 트랜잭션 핸들에 섞여 들어가는 문제를
 * 방지한다.
 */
class ConnectionMutex {
  private locked = false;
  private readonly waiters: Array<() => void> = [];
  private waiterHead = 0;

  /**
   * Acquires exclusive ownership of the connection, queuing behind prior holders.
   * 이전 보유자 뒤에 대기한 뒤 커넥션의 독점 소유권을 획득한다.
   */
  lock(): Promise<void> {
    if (!this.locked) {
      this.locked = true;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.waiters.push(resolve);
    });
  }

  /**
   * Hands exclusive ownership directly to the next queued waiter, or unlocks.
   * 다음 대기 호출자에게 독점 소유권을 직접 인계하거나, 대기자가 없으면 잠금을 해제한다.
   */
  unlock(): void {
    if (this.waiterHead < this.waiters.length) {
      const next = this.waiters[this.waiterHead];
      this.waiterHead += 1;
      if (this.waiterHead === this.waiters.length) {
        this.waiters.length = 0;
        this.waiterHead = 0;
      } else if (this.waiterHead >= 64 && this.waiterHead * 2 >= this.waiters.length) {
        this.waiters.splice(0, this.waiterHead);
        this.waiterHead = 0;
      }
      next();
    } else {
      this.locked = false;
    }
  }
}

/**
 * Kysely `Driver` wrapping a single {@link SqliteExecutorConnection}.
 * 단일 {@link SqliteExecutorConnection}을 감싸는 Kysely `Driver`.
 */
class SqliteExecutorDriver implements Driver {
  private readonly connection: SqliteExecutorConnection;
  private readonly connectionMutex = new ConnectionMutex();
  private readonly executor: ISqliteExecutor;
  private destroyPromise: Promise<void> | null = null;

  constructor(executor: ISqliteExecutor, connection: SqliteExecutorConnection) {
    this.executor = executor;
    this.connection = connection;
  }

  init(): Promise<void> {
    return Promise.resolve();
  }

  async acquireConnection(): Promise<DatabaseConnection> {
    await this.connectionMutex.lock();
    return this.connection;
  }

  beginTransaction(): Promise<void> {
    return this.connection.beginTransaction();
  }

  commitTransaction(): Promise<void> {
    return this.connection.commitTransaction();
  }

  rollbackTransaction(): Promise<void> {
    return this.connection.rollbackTransaction();
  }

  savepoint(
    _connection: DatabaseConnection,
    savepointName: string,
  ): Promise<void> {
    return this.connection.executeSavepointCommand(
      `SAVEPOINT ${quoteSavepointName(savepointName)}`,
    );
  }

  rollbackToSavepoint(
    _connection: DatabaseConnection,
    savepointName: string,
  ): Promise<void> {
    return this.connection.executeSavepointCommand(
      `ROLLBACK TO SAVEPOINT ${quoteSavepointName(savepointName)}`,
    );
  }

  releaseSavepoint(
    _connection: DatabaseConnection,
    savepointName: string,
  ): Promise<void> {
    return this.connection.executeSavepointCommand(
      `RELEASE SAVEPOINT ${quoteSavepointName(savepointName)}`,
    );
  }

  releaseConnection(): Promise<void> {
    this.connectionMutex.unlock();
    return Promise.resolve();
  }

  destroy(): Promise<void> {
    if (!this.destroyPromise) {
      this.destroyPromise = this.executor.close();
    }
    return this.destroyPromise;
  }
}

/**
 * Creates a Kysely instance backed by an {@link ISqliteExecutor}, with schema
 * flattening, column coercion, callback-bridged transactions, and write batching.
 * 스키마 평탄화, 컬럼 변환, 콜백 브리지 트랜잭션 및 쓰기 배칭을 지원하는
 * {@link ISqliteExecutor} 기반 Kysely 인스턴스를 생성한다.
 *
 * @param executor - Platform SQLite executor. 플랫폼 SQLite 실행기.
 * @returns Kysely database handle, write-batch controller, and destroy hook. Kysely 데이터베이스 핸들, 쓰기 배치 컨트롤러 및 종료 훅.
 */
export function createSqliteKysely(executor: ISqliteExecutor): {
  db: Kysely<SqliteDatabase>;
  batchController: SqliteWriteBatchController;
  destroy(): Promise<void>;
} {
  const connection = new SqliteExecutorConnection(executor);
  const driver = new SqliteExecutorDriver(executor, connection);
  const db = new Kysely<SqliteDatabase>({
    dialect: {
      createAdapter: () => new SqliteAdapter(),
      createDriver: () => driver,
      createIntrospector: (instance) => new SqliteIntrospector(instance),
      createQueryCompiler: () => new SqliteQueryCompiler(),
    },
    plugins: [new SqliteRelationalPlugin()],
  });
  const batchController: SqliteWriteBatchController = {
    withBatchedWrites: (fn) => connection.withBatchedWrites(fn),
    execBatchInTransaction: (sql) => connection.execBatchInTransaction(sql),
  };
  return {
    db,
    batchController,
    destroy: () => db.destroy(),
  };
}
