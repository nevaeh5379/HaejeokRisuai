// @vitest-environment node

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createNodeSqliteExecutor } from "../../../drivers/sqlite/adapters/nodeAdapter.ts";
import { SqliteStorage } from "../../../drivers/sqlite/storage.ts";

const tempDirs: string[] = [];

/**
 * Seeds one plugin record and its `system__plugin_values` rows in a temporary SQLite database, then runs a callback against the initialized storage.
 * 임시 SQLite 데이터베이스에 플러그인 레코드 하나와 `system__plugin_values` 행들을 시드한 뒤, 초기화된 스토리지로 콜백을 실행한다.
 */
async function withSeededPluginStorage(
  pluginId: string,
  valuesSql: string,
  run: (storage: SqliteStorage) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), `risu-${pluginId}-`));
  tempDirs.push(dir);
  const executor = createNodeSqliteExecutor(join(dir, "test.sqlite"));
  const storage = new SqliteStorage(executor, "node-sqlite");
  await storage.init();

  try {
    await executor.execute(
      `INSERT INTO system__plugin_records (
        plugin_id, position, name, display_name, api_version, plugin_version, update_url, enabled
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [pluginId, 0, pluginId, pluginId, "3.0", "1.0.0", null, 1],
    );
    await executor.execute(
      `INSERT INTO system__plugin_values (
        plugin_id, node_id, parent_node_id, member_key, encoded_member_key, position,
        value_type, text_value, encoded_text_value, number_value, boolean_value
      ) VALUES ${valuesSql}`,
    );
    await run(storage);
  } finally {
    await storage.close();
  }
}

describe("SQLite plugin record hydration with null extension fields", () => {
  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("restores safe defaults when system__plugin_values stores null extension entries", async () => {
    await withSeededPluginStorage(
      "plug-null-1",
      `('plug-null-1', 0, NULL, NULL, NULL, NULL, 'object', NULL, NULL, NULL, NULL),
       ('plug-null-1', 1, 0, 'arguments', NULL, NULL, 'null', NULL, NULL, NULL, NULL),
       ('plug-null-1', 2, 0, 'realArg', NULL, NULL, 'null', NULL, NULL, NULL, NULL),
       ('plug-null-1', 3, 0, 'customLink', NULL, NULL, 'null', NULL, NULL, NULL, NULL),
       ('plug-null-1', 4, 0, 'argMeta', NULL, NULL, 'null', NULL, NULL, NULL, NULL)`,
      async (storage) => {
        const loaded = await storage.plugin.loadAll();
        expect(loaded).toHaveLength(1);
        expect(loaded[0].arguments).toEqual({});
        expect(loaded[0].realArg).toEqual({});
        expect(loaded[0].customLink).toEqual([]);
        expect(loaded[0].argMeta).toEqual({});
      },
    );
  });

  test("throws when system__plugin_values stores an invalid null allowedIPC", async () => {
    await withSeededPluginStorage(
      "plug-invalid-ipc",
      `('plug-invalid-ipc', 0, NULL, NULL, NULL, NULL, 'object', NULL, NULL, NULL, NULL),
       ('plug-invalid-ipc', 1, 0, 'allowedIPC', NULL, NULL, 'null', NULL, NULL, NULL, NULL)`,
      async (storage) => {
        await expect(storage.plugin.loadAll()).rejects.toThrow(/allowedIPC/);
      },
    );
  });

  test("throws when system__plugin_values stores a non-object root payload", async () => {
    await withSeededPluginStorage(
      "plug-invalid-root",
      `('plug-invalid-root', 0, NULL, NULL, NULL, NULL, 'null', NULL, NULL, NULL, NULL)`,
      async (storage) => {
        await expect(storage.plugin.loadAll()).rejects.toThrow(
          /Invalid plugin extension payload: plug-invalid-root/,
        );
      },
    );
  });
});
