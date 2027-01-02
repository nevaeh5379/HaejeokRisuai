// @vitest-environment node

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";
import {
  createCapacitorSqliteExecutorFromPlugin,
  type NativeSqlitePlugin,
} from "../../../drivers/sqlite/adapters/capacitorAdapter.ts";

const MAX_TRANSPORT_CHUNK_CHARS = 256 * 1024;
const MAX_BRIDGE_BATCH_CHARS = 256 * 1024;

const streamedStatementSchema = z.strictObject({
  sql: z.string(),
  bind: z
    .array(z.union([z.string(), z.number(), z.boolean(), z.null()]))
    .optional(),
});
const streamedPayloadSchema = z.array(streamedStatementSchema);

interface BridgeMetrics {
  executeBatchCalls: number;
  maxExecuteBatchChars: number;
  restoreOpenCalls: number;
  restoreAppendCalls: number;
  maxRestoreAppendChars: number;
  restoreAbortCalls: number;
}

/**
 * Converts a normalized JSON bind parameter into a `node:sqlite` input value.
 * 정규화된 JSON 바인드 매개변수를 `node:sqlite` 입력 값으로 변환한다.
 *
 * @param value - JSON bind value. JSON 바인드 값.
 * @returns SQLite bind value. SQLite 바인드 값.
 */
function toNodeBindValue(value: unknown): SQLInputValue {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number" || typeof value === "string") return value;
  throw new Error(`Unsupported bind value type: ${typeof value}`);
}

interface HarnessState {
  activeTxId: string | null;
  seq: number;
  readonly metrics: BridgeMetrics;
}

/**
 * Builds query-stream methods backed by a real `DatabaseSync` handle.
 * 실제 `DatabaseSync` 핸들을 사용하는 쿼리 스트림 메서드를 구성한다.
 *
 * @param db - Real SQLite database. 실제 SQLite 데이터베이스.
 * @param state - Shared harness state. 공유 하네스 상태.
 * @returns Query stream methods. 쿼리 스트림 메서드 집합.
 */
function createQueryStreamHandlers(
  db: DatabaseSync,
  state: HarnessState,
): Pick<
  NativeSqlitePlugin,
  "queryStreamOpen" | "queryStreamRead" | "queryStreamClose"
> {
  const queryStreams = new Map<string, string[]>();
  return {
    async queryStreamOpen(options) {
      const id = `q-${++state.seq}`;
      const lines: string[] = [];
      for (let i = 0; i < options.queries.length; i++) {
        const q = options.queries[i];
        const params = (q.bind ?? []).map((v) => toNodeBindValue(v));
        const rows = db.prepare(q.sql).all(...params);
        for (const row of rows) {
          lines.push(JSON.stringify({ type: "row", queryIndex: i, row }));
        }
        lines.push(JSON.stringify({ type: "end", queryIndex: i }));
      }
      const payload = Buffer.from(`${lines.join("\n")}\n`, "utf8").toString(
        "base64",
      );
      const chunks: string[] = [];
      for (let offset = 0; offset < payload.length; offset += 64 * 1024) {
        chunks.push(payload.slice(offset, offset + 64 * 1024));
      }
      queryStreams.set(id, chunks);
      return { id };
    },
    async queryStreamRead(options) {
      const chunks = queryStreams.get(options.id) ?? [];
      const next = chunks.shift();
      if (next === undefined) return { data: "", done: true };
      return { data: next, done: chunks.length === 0 };
    },
    async queryStreamClose(options) {
      queryStreams.delete(options.id);
    },
  };
}

/**
 * Builds chunked write-stream (`restore*`) methods backed by a real `DatabaseSync` handle.
 * 실제 `DatabaseSync` 핸들을 사용하는 청크 쓰기 스트림(`restore*`) 메서드를 구성한다.
 *
 * @param db - Real SQLite database. 실제 SQLite 데이터베이스.
 * @param state - Shared harness state. 공유 하네스 상태.
 * @returns Restore stream methods. 복원 스트림 메서드 집합.
 */
function createRestoreStreamHandlers(
  db: DatabaseSync,
  state: HarnessState,
): Pick<
  Required<NativeSqlitePlugin>,
  "restoreOpen" | "restoreAppend" | "restoreFinish" | "restoreAbort"
> {
  const restoreBuffers = new Map<string, Buffer[]>();
  return {
    async restoreOpen(options) {
      if (options.transactionId !== state.activeTxId) {
        throw new Error("Inactive transaction");
      }
      state.metrics.restoreOpenCalls += 1;
      const id = `r-${++state.seq}`;
      restoreBuffers.set(id, []);
      return { id };
    },
    async restoreAppend(options) {
      if (options.data.length > MAX_TRANSPORT_CHUNK_CHARS) {
        throw new Error("Native SQLite stream chunk exceeds transport limit");
      }
      const chunks = restoreBuffers.get(options.id);
      if (!chunks) throw new Error("Unknown restore session");
      state.metrics.restoreAppendCalls += 1;
      state.metrics.maxRestoreAppendChars = Math.max(
        state.metrics.maxRestoreAppendChars,
        options.data.length,
      );
      chunks.push(Buffer.from(options.data, "base64"));
    },
    async restoreFinish(options) {
      const chunks = restoreBuffers.get(options.id);
      if (!chunks) throw new Error("Unknown restore session");
      restoreBuffers.delete(options.id);
      const rawJson = Buffer.concat(chunks).toString("utf8");
      const statements = streamedPayloadSchema.parse(JSON.parse(rawJson));
      for (const stmt of statements) {
        const params = (stmt.bind ?? []).map((v) => toNodeBindValue(v));
        db.prepare(stmt.sql).run(...params);
      }
      return { statements: statements.length };
    },
    async restoreAbort(options) {
      state.metrics.restoreAbortCalls += 1;
      restoreBuffers.delete(options.id);
    },
  };
}

/**
 * Builds transaction and batch-write methods backed by a real `DatabaseSync` handle.
 * 실제 `DatabaseSync` 핸들을 사용하는 트랜잭션 및 배치 쓰기 메서드를 구성한다.
 *
 * @param db - Real SQLite database. 실제 SQLite 데이터베이스.
 * @param state - Shared harness state. 공유 하네스 상태.
 * @returns Transaction and batch execution methods. 트랜잭션 및 배치 실행 메서드 집합.
 */
function createTransactionHandlers(
  db: DatabaseSync,
  state: HarnessState,
): Pick<
  NativeSqlitePlugin,
  "beginTransaction" | "executeBatch" | "commitTransaction" | "rollbackTransaction"
> {
  return {
    async beginTransaction() {
      if (state.activeTxId) throw new Error("Transaction already active");
      state.activeTxId = `tx-${++state.seq}`;
      db.exec("BEGIN IMMEDIATE");
      return { id: state.activeTxId };
    },
    async executeBatch(options) {
      if (options.id !== state.activeTxId) throw new Error("Inactive transaction");
      state.metrics.executeBatchCalls += 1;
      const serialized = JSON.stringify(options);
      state.metrics.maxExecuteBatchChars = Math.max(
        state.metrics.maxExecuteBatchChars,
        serialized.length,
      );
      if (serialized.length > MAX_BRIDGE_BATCH_CHARS) {
        throw new Error(
          `Bridge payload exceeded limit: ${serialized.length} chars`,
        );
      }
      let lastChanges = 0;
      for (const stmt of options.statements) {
        const params = (stmt.bind ?? []).map((v) => toNodeBindValue(v));
        const info = db.prepare(stmt.sql).run(...params);
        lastChanges = Number(info.changes);
      }
      return { statements: options.statements.length, changes: lastChanges };
    },
    async commitTransaction(options) {
      if (options.id !== state.activeTxId) throw new Error("Inactive transaction");
      db.exec("COMMIT");
      state.activeTxId = null;
    },
    async rollbackTransaction(options) {
      if (options.id !== state.activeTxId) throw new Error("Inactive transaction");
      db.exec("ROLLBACK");
      state.activeTxId = null;
    },
  };
}

/**
 * Creates a real-SQLite-backed `NativeSqlitePlugin` harness mirroring Android's
 * `NativeSqlitePlugin.java` transport limits and recording bridge payload metrics.
 * Android `NativeSqlitePlugin.java`의 전송 한도를 그대로 반영하고 브리지 페이로드 지표를
 * 기록하는 실제 SQLite 기반 `NativeSqlitePlugin` 테스트 하네스를 생성한다.
 *
 * @param db - Real `DatabaseSync` instance. 실제 `DatabaseSync` 인스턴스.
 * @returns Plugin handle and collected bridge metrics. 플러그인 핸들과 수집된 브리지 지표.
 */
function createRealAndroidBridgeHarness(db: DatabaseSync): {
  plugin: NativeSqlitePlugin;
  metrics: BridgeMetrics;
} {
  const state: HarnessState = {
    activeTxId: null,
    seq: 0,
    metrics: {
      executeBatchCalls: 0,
      maxExecuteBatchChars: 0,
      restoreOpenCalls: 0,
      restoreAppendCalls: 0,
      maxRestoreAppendChars: 0,
      restoreAbortCalls: 0,
    },
  };

  const plugin: NativeSqlitePlugin = {
    async open() {},
    async close() {
      db.close();
    },
    ...createQueryStreamHandlers(db, state),
    ...createRestoreStreamHandlers(db, state),
    ...createTransactionHandlers(db, state),
  };

  return { plugin, metrics: state.metrics };
}

/**
 * Wraps a real-SQLite plugin harness so a typed probe query emits scalar, null,
 * boolean, and BLOB-array NDJSON cells matching Android `SqliteQueryJsonWriter`.
 * 실제 SQLite 플러그인 하네스를 감싸 타입 프로브 쿼리가 Android
 * `SqliteQueryJsonWriter`와 동일한 스칼라·null·불리언·BLOB 배열 NDJSON 셀을
 * 반환하도록 한다.
 *
 * @param db - Real `DatabaseSync` instance. 실제 `DatabaseSync` 인스턴스.
 * @returns Configured plugin handle. 구성된 플러그인 핸들.
 */
function createTypedProbePlugin(db: DatabaseSync): NativeSqlitePlugin {
  const { plugin } = createRealAndroidBridgeHarness(db);
  const originalOpen = plugin.queryStreamOpen;
  const originalRead = plugin.queryStreamRead;
  const originalClose = plugin.queryStreamClose;
  const customStreams = new Map<string, string[]>();

  plugin.queryStreamOpen = async (options) => {
    if (!options.queries[0]?.sql.includes("__typed_probe__")) {
      return originalOpen(options);
    }
    const id = "typed-probe-1";
    const lines = [
      JSON.stringify({
        type: "row",
        queryIndex: 0,
        row: { text: "hello", num: 42.5, flag: true, empty: null, blob: [1, 2, 255] },
      }),
      JSON.stringify({ type: "end", queryIndex: 0 }),
    ];
    customStreams.set(id, [
      Buffer.from(`${lines.join("\n")}\n`, "utf8").toString("base64"),
    ]);
    return { id };
  };
  plugin.queryStreamRead = async (options) => {
    const chunks = customStreams.get(options.id);
    if (!chunks) return originalRead(options);
    const next = chunks.shift();
    return { data: next ?? "", done: chunks.length === 0 };
  };
  plugin.queryStreamClose = async (options) => {
    if (customStreams.delete(options.id)) return;
    return originalClose(options);
  };
  return plugin;
}

describe("Capacitor Android SQLite adapter chunked write streaming (real SQLite)", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("streams oversized batch and single writes in bounded chunks without overflowing bridge", async () => {
    const dir = mkdtempSync(join(tmpdir(), "risuai-cap-stream-"));
    tempDirs.push(dir);
    const db = new DatabaseSync(join(dir, "test.sqlite3"));
    db.exec("CREATE TABLE items (id TEXT PRIMARY KEY, payload TEXT NOT NULL)");

    const { plugin, metrics } = createRealAndroidBridgeHarness(db);
    const executor = createCapacitorSqliteExecutorFromPlugin(plugin);

    // Include ASCII, multi-byte Korean, and UTF-16 surrogate pairs (emoji)
    // across chunk boundaries (~600 KiB total per payload).
    const largePayloadA = "가나다라😀".repeat(60_000);
    const largePayloadB = "XYZ123🚀".repeat(50_000);

    await executor.transaction(async (tx) => {
      if (!tx.executeBatch) {
        throw new Error("Expected transaction executor to expose executeBatch");
      }
      await tx.executeBatch([
        { sql: "INSERT INTO items (id, payload) VALUES (?, ?)", params: ["small-1", "tiny"] },
        { sql: "INSERT INTO items (id, payload) VALUES (?, ?)", params: ["big-1", largePayloadA] },
        { sql: "INSERT INTO items (id, payload) VALUES (?, ?)", params: ["small-2", "tiny-2"] },
      ]);
      await tx.execute("INSERT INTO items (id, payload) VALUES (?, ?)", [
        "big-2",
        largePayloadB,
      ]);
    });

    expect(metrics.restoreOpenCalls).toBe(2);
    expect(metrics.restoreAppendCalls).toBeGreaterThan(4);
    expect(metrics.maxRestoreAppendChars).toBeLessThanOrEqual(MAX_TRANSPORT_CHUNK_CHARS);
    expect(metrics.maxExecuteBatchChars).toBeLessThanOrEqual(MAX_BRIDGE_BATCH_CHARS);

    const rows = await executor.query("SELECT id, payload FROM items ORDER BY id ASC");
    expect(rows).toEqual([
      { id: "big-1", payload: largePayloadA },
      { id: "big-2", payload: largePayloadB },
      { id: "small-1", payload: "tiny" },
      { id: "small-2", payload: "tiny-2" },
    ]);

    await executor.close();
  });

  test("decodes scalar, null, boolean, and blob-array query stream rows directly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "risuai-cap-types-"));
    tempDirs.push(dir);
    const db = new DatabaseSync(join(dir, "types.sqlite3"));
    const executor = createCapacitorSqliteExecutorFromPlugin(
      createTypedProbePlugin(db),
    );
    const rows = await executor.query("SELECT '__typed_probe__'");
    expect(rows).toEqual([
      { text: "hello", num: 42.5, flag: true, empty: null, blob: [1, 2, 255] },
    ]);
    await executor.close();
  });
});
