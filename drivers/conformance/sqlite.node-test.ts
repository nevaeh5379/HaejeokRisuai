import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNodeSqliteExecutor } from "../sqlite/adapters/nodeAdapter.ts";
import { SqliteStorage } from "../sqlite/storage.ts";
import { runStorageConformanceSuite } from "./runConformanceSuite.ts";

/**
 * Runs the official conformance suite against a real SQLite database file.
 *
 * The file lives in a temporary directory rather than `:memory:` so the run
 * exercises the same journal and pragma setup as a shipped database.
 * 공식 적합성 스위트를 실제 SQLite 데이터베이스 파일에 대해 실행합니다. 임시
 * 디렉터리에 파일을 만들어 `:memory:` 대신 사용하므로, 배포되는 데이터베이스와
 * 동일한 저널·프라그마 설정에서 실행됩니다.
 */
const directory = mkdtempSync(join(tmpdir(), "risuai-conformance-sqlite-"));
process.on("exit", () => {
  rmSync(directory, { recursive: true, force: true });
});

runStorageConformanceSuite("SQLite (node:sqlite, real file)", async () => {
  const executor = createNodeSqliteExecutor(join(directory, "conformance.sqlite"));
  const storage = new SqliteStorage(executor, "web-sqlite");
  await storage.init();
  return storage;
});
