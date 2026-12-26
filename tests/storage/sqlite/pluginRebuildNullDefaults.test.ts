// @vitest-environment node

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createNodeSqliteExecutor } from "../../../drivers/sqlite/adapters/nodeAdapter.ts";
import { SqliteStorage } from "../../../drivers/sqlite/storage.ts";

describe("SQLite plugin record hydration with null extension fields", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("restores safe defaults when system__plugin_values stores null extension entries", async () => {
    const dir = mkdtempSync(join(tmpdir(), "risu-plugin-null-defaults-"));
    tempDirs.push(dir);
    const executor = createNodeSqliteExecutor(join(dir, "test.sqlite"));
    const storage = new SqliteStorage(executor, "node-sqlite");
    await storage.init();

    try {
      await executor.execute(
        `INSERT INTO system__plugin_records (
          plugin_id, position, name, display_name, api_version, plugin_version, update_url, enabled
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ["plug-null-1", 0, "null_ext_plugin", "Null Ext Plugin", "3.0", "1.0.0", null, 1],
      );
      await executor.execute(
        `INSERT INTO system__plugin_values (
          plugin_id, node_id, parent_node_id, member_key, encoded_member_key, position,
          value_type, text_value, encoded_text_value, number_value, boolean_value
        ) VALUES
          ('plug-null-1', 0, NULL, NULL, NULL, NULL, 'object', NULL, NULL, NULL, NULL),
          ('plug-null-1', 1, 0, 'arguments', NULL, NULL, 'null', NULL, NULL, NULL, NULL),
          ('plug-null-1', 2, 0, 'realArg', NULL, NULL, 'null', NULL, NULL, NULL, NULL),
          ('plug-null-1', 3, 0, 'customLink', NULL, NULL, 'null', NULL, NULL, NULL, NULL),
          ('plug-null-1', 4, 0, 'argMeta', NULL, NULL, 'null', NULL, NULL, NULL, NULL)`,
      );

      const loaded = await storage.plugin.loadAll();
      expect(loaded).toHaveLength(1);
      expect(loaded[0].arguments).toEqual({});
      expect(loaded[0].realArg).toEqual({});
      expect(loaded[0].customLink).toEqual([]);
      expect(loaded[0].argMeta).toEqual({});
    } finally {
      await storage.close();
    }
  });

  test("throws when system__plugin_values stores an invalid null allowedIPC", async () => {
    const dir = mkdtempSync(join(tmpdir(), "risu-plugin-invalid-ipc-"));
    tempDirs.push(dir);
    const executor = createNodeSqliteExecutor(join(dir, "test.sqlite"));
    const storage = new SqliteStorage(executor, "node-sqlite");
    await storage.init();

    try {
      await executor.execute(
        `INSERT INTO system__plugin_records (
          plugin_id, position, name, display_name, api_version, plugin_version, update_url, enabled
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ["plug-invalid-ipc", 0, "invalid_ipc_plugin", "Invalid IPC Plugin", "3.0", "1.0.0", null, 1],
      );
      await executor.execute(
        `INSERT INTO system__plugin_values (
          plugin_id, node_id, parent_node_id, member_key, encoded_member_key, position,
          value_type, text_value, encoded_text_value, number_value, boolean_value
        ) VALUES
          ('plug-invalid-ipc', 0, NULL, NULL, NULL, NULL, 'object', NULL, NULL, NULL, NULL),
          ('plug-invalid-ipc', 1, 0, 'allowedIPC', NULL, NULL, 'null', NULL, NULL, NULL, NULL)`,
      );

      await expect(storage.plugin.loadAll()).rejects.toThrow(/allowedIPC/);
    } finally {
      await storage.close();
    }
  });
});
