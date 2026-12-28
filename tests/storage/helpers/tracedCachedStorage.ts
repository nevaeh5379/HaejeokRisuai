import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { createNodeSqliteExecutor } from "../../../drivers/sqlite/adapters/nodeAdapter.ts";
import type { ISqliteExecutor } from "../../../drivers/sqlite/adapters/executor.ts";
import { SqliteStorage } from "../../../drivers/sqlite/storage.ts";
import {
  getSqlStorage,
  setSqlStorageForTesting,
} from "src/ts/storage/sql/sqlStorageFactory";

export interface QueryTrace {
  sqls: string[];
}

export type CachedStorageScenario = (
  storage: ISqlStorage,
  trace: QueryTrace,
  sql: ISqlStorage,
) => Promise<void>;

/**
 * Wraps a real SQLite executor to record every SQL statement.
 * 모든 SQL 문을 기록하도록 실제 SQLite 실행기를 감쌈.
 *
 * @param inner - Real SQLite executor. 실제 SQLite 실행기.
 * @param trace - Mutable SQL recorder. 가변 SQL 기록기.
 * @returns Wrapped executor sharing the same connection. 동일 연결을 공유하는 래퍼 실행기.
 */
export function wrapQueryTracer(
  inner: ISqliteExecutor,
  trace: QueryTrace,
): ISqliteExecutor {
  return {
    query(sql, params) {
      trace.sqls.push(sql);
      return inner.query(sql, params);
    },
    execute(sql, params) {
      trace.sqls.push(sql);
      return inner.execute(sql, params);
    },
    execBatch(sql) {
      trace.sqls.push(sql);
      return inner.execBatch(sql);
    },
    transaction(fn) {
      return inner.transaction((tx) => fn(wrapQueryTracer(tx, trace)));
    },
    close: () => inner.close(),
  };
}

/**
 * Resets the recorded SQL statements.
 * 기록된 SQL 문 목록을 초기화함.
 *
 * @param trace - Mutable SQL recorder. 가변 SQL 기록기.
 */
export function resetTrace(trace: QueryTrace): void {
  trace.sqls.length = 0;
}

/**
 * Counts recorded queries targeting a specific table.
 * 특정 테이블을 대상으로 한 기록된 쿼리 수를 셈.
 *
 * @param trace - Mutable SQL recorder. 가변 SQL 기록기.
 * @param table - Target SQL table name. 대상 SQL 테이블 이름.
 * @returns Matching query count. 일치하는 쿼리 수.
 */
export function countQueries(trace: QueryTrace, table: string): number {
  const escaped = table.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`\\b(?:FROM|INTO|UPDATE)\\s+"?${escaped}"?\\b`, "i");
  return trace.sqls.filter((sql) => pattern.test(sql)).length;
}

/**
 * Opens a temporary real SQLite database wrapped by the cached storage facade.
 * 캐시 파사드로 감싼 임시 실제 SQLite 데이터베이스를 엶.
 *
 * @param run - Scenario executed against the cached storage. 캐시 저장소에서 실행할 시나리오.
 * @param prefix - Optional temporary directory prefix. 선택적 임시 디렉터리 접두사.
 */
export async function withCachedStorage(
  run: CachedStorageScenario,
  prefix = "risuai-storage-cache-",
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const trace: QueryTrace = { sqls: [] };
  const storage = new SqliteStorage(
    wrapQueryTracer(createNodeSqliteExecutor(join(dir, "test.sqlite")), trace),
    "node-sqlite",
  );
  try {
    await storage.init();
    setSqlStorageForTesting(storage);
    const sql = await getSqlStorage();
    await run(storage, trace, sql);
  } finally {
    setSqlStorageForTesting(null);
    await storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
