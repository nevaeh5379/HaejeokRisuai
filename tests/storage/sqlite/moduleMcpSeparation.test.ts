// @vitest-environment node

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createNodeSqliteExecutor } from "../../../drivers/sqlite/adapters/nodeAdapter.ts";
import { SqliteStorage } from "../../../drivers/sqlite/storage.ts";
import {
  isMcpModule,
  listMcpModuleCatalog,
  listStandardModuleCatalog,
} from "../../../frontend/lib/Setting/Pages/Module/moduleStorage.ts";

describe("module and MCP catalog separation", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  /**
   * Creates an initialized real SQLite storage instance in a temporary directory.
   * 임시 디렉터리에 초기화된 실제 SQLite 저장소 인스턴스를 생성한다.
   *
   * @returns Initialized SQLite storage handle. 초기화된 SQLite 저장소 핸들.
   */
  async function createTestStorage(): Promise<SqliteStorage> {
    const dir = mkdtempSync(join(tmpdir(), "risuai-mcp-sep-"));
    tempDirs.push(dir);
    const executor = createNodeSqliteExecutor(join(dir, "test.sqlite"));
    const storage = new SqliteStorage(executor);
    await storage.init();
    return storage;
  }

  test("listStandardModuleCatalog and listMcpModuleCatalog partition modules and MCP entries", async () => {
    const storage = await createTestStorage();
    try {
      const regularMod = await storage.module.create("Regular Module");
      await regularMod.update({
        description: "A standard module",
        namespace: "regular.mod",
      });

      const mcpMod = await storage.module.create("Dice MCP");
      await mcpMod.update({
        description: "MCP from internal:dice",
        mcp: { url: "internal:dice" },
      });

      const secondRegular = await storage.module.create("Second Module");
      await secondRegular.update({
        description: "Another regular module",
      });

      const [standardCatalog, mcpCatalog] = await Promise.all([
        listStandardModuleCatalog(storage),
        listMcpModuleCatalog(storage),
      ]);

      expect(standardCatalog.map((entry) => entry.id)).toEqual([
        regularMod.id,
        secondRegular.id,
      ]);
      expect(standardCatalog.every((entry) => !isMcpModule(entry))).toBe(true);

      expect(mcpCatalog.map((entry) => entry.id)).toEqual([mcpMod.id]);
      expect(mcpCatalog[0]?.mcp?.url).toBe("internal:dice");
      expect(mcpCatalog.every(isMcpModule)).toBe(true);
    } finally {
      await storage.close();
    }
  });
});
