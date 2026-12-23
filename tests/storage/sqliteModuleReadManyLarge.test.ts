// @vitest-environment node

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createNodeSqliteExecutor } from "../../drivers/sqlite/adapters/nodeAdapter.ts";
import { SqliteStorage } from "../../drivers/sqlite/storage.ts";

/**
 * Number of array elements seeded into a module so its flattened
 * `system.module_values` row count exceeds V8's `Function.prototype.apply` /
 * spread argument stack limit (~120k arguments).
 * 평탄화된 `system.module_values` 행 수가 V8의 `Function.prototype.apply` 및
 * 전개 인자 스택 한계(약 12만 개)를 넘도록 모듈에 시드할 배열 원소 수.
 */
const LARGE_ASSET_COUNT = 45_000;

/**
 * Builds a synthetic assets tuple list whose flattened value tree exceeds 180,000 rows
 * (4 rows per `[name, data, ext]` tuple: array container + 3 string elements).
 * 평탄화된 값 트리가 180,000행을 넘도록 합성 에셋 튜플 목록을 생성한다
 * (`[name, data, ext]` 튜플당 4행: 배열 컨테이너 + 문자열 원소 3개).
 *
 * @param count - Number of asset tuples to generate. 생성할 에셋 튜플 수.
 * @returns Array of `[name, data, ext]` tuples. `[name, data, ext]` 튜플 배열.
 */
function buildLargeAssets(count: number): Array<[string, string, string]> {
  const assets: Array<[string, string, string]> = [];
  for (let i = 0; i < count; i++) {
    assets.push([`a${i}`, "d", "png"]);
  }
  return assets;
}

describe("SQLite module.readMany large value tree (real SQLite)", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("reads modules with >180k module_values rows without exceeding the JS call stack", async () => {
    const dir = mkdtempSync(join(tmpdir(), "risuai-mod-large-"));
    tempDirs.push(dir);
    const executor = createNodeSqliteExecutor(join(dir, "test.sqlite"));
    const storage = new SqliteStorage(executor, "node-sqlite");
    await storage.init();

    try {
      const largeAssets = buildLargeAssets(LARGE_ASSET_COUNT);
      const mod = await storage.module.create("Heavy Module");
      await mod.update({
        description: "Module with >180k value-tree rows",
        assets: largeAssets,
      });

      const modules = await storage.module.readMany([mod.id]);
      expect(modules).toHaveLength(1);
      expect(modules[0].id).toBe(mod.id);
      expect(modules[0].name).toBe("Heavy Module");
      expect(modules[0].assets).toHaveLength(LARGE_ASSET_COUNT);
      expect(modules[0].assets?.[0]).toEqual(["a0", "d", "png"]);
      expect(modules[0].assets?.[LARGE_ASSET_COUNT - 1]).toEqual([
        `a${LARGE_ASSET_COUNT - 1}`,
        "d",
        "png",
      ]);
    } finally {
      await storage.close();
    }
  }, 30_000);
});
