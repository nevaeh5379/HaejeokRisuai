// @vitest-environment node

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createBackendApiRouter } from "../../backend/api/router.ts";
import { createNodeSqliteExecutor } from "../../drivers/sqlite/adapters/nodeAdapter.ts";
import { SqliteStorage } from "../../drivers/sqlite/storage.ts";
import { RpcSqlStorage } from "../../frontend/api/rpcSqlStorage.ts";
import type { StorageDriverRegistry } from "../../shared/storage/src/driverSpi.ts";

describe("RPC optimization & module.readMany (real SQLite + BackendApiRouter + RpcSqlStorage)", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  async function openRpcPair(): Promise<{
    sqlite: SqliteStorage;
    rpc: RpcSqlStorage;
    getRpcCount: () => number;
    resetRpcCount: () => void;
  }> {
    const dir = mkdtempSync(join(tmpdir(), "risuai-rpc-opt-"));
    tempDirs.push(dir);
    const executor = createNodeSqliteExecutor(join(dir, "test.sqlite"));
    const sqlite = new SqliteStorage(executor, "node-sqlite");
    await sqlite.init();

    const emptyRegistry = {
      list: () => [],
      get: () => undefined,
      register: () => {},
    } as unknown as StorageDriverRegistry;

    const router = createBackendApiRouter({
      platform: "node",
      drivers: emptyRegistry,
      getStorage: () => sqlite,
      setStorage: () => {},
    });

    let rpcCount = 0;
    const rpc = new RpcSqlStorage(
      async (path, init) => {
        if (path === "/api/v1/storage/rpc") rpcCount += 1;
        const req = new Request(`http://localhost${path}`, init);
        return router.fetch(req);
      },
      "node-sqlite",
    );
    await rpc.init();
    rpcCount = 0;

    return {
      sqlite,
      rpc,
      getRpcCount: () => rpcCount,
      resetRpcCount: () => {
        rpcCount = 0;
      },
    };
  }

  test("module.readMany fetches multiple modules in one RPC preserving order", async () => {
    const { sqlite, rpc, getRpcCount, resetRpcCount } = await openRpcPair();
    try {
      const m1 = await rpc.module.create("Alpha");
      await m1.update({ description: "first" });
      const m2 = await rpc.module.create("Beta");
      await m2.update({ description: "second" });
      const m3 = await rpc.module.create("Gamma");
      await m3.update({ description: "third" });

      resetRpcCount();
      const loaded = await rpc.module.readMany([m3.id, "missing", m1.id, m2.id]);
      expect(getRpcCount()).toBe(1);
      expect(loaded.map((m) => m.name)).toEqual(["Gamma", "Alpha", "Beta"]);
      expect(loaded.map((m) => m.description)).toEqual([
        "third",
        "first",
        "second",
      ]);

      // Second identical readMany hits 60s coalesce cache (0 additional RPCs)
      const cached = await rpc.module.readMany([m3.id, "missing", m1.id, m2.id]);
      expect(getRpcCount()).toBe(1);
      expect(cached.map((m) => m.name)).toEqual(["Gamma", "Alpha", "Beta"]);
    } finally {
      await rpc.close();
    }
  });

  test("recordFieldCache serves overlapping field reads with zero extra RPCs and invalidates on write", async () => {
    const { sqlite, rpc, getRpcCount, resetRpcCount } = await openRpcPair();
    try {
      const char = await rpc.character.create("Alice");
      await char.update({ desc: "Wonderland", notes: "Initial note" });

      resetRpcCount();
      const first = await rpc.character.read(char.id, "name", "desc");
      expect(first).toEqual({ name: "Alice", desc: "Wonderland" });
      expect(getRpcCount()).toBe(1);

      // Subset read across ticks hits recordFieldCache (0 RPCs)
      const subset = await rpc.character.read(char.id, "name");
      expect(subset).toEqual({ name: "Alice" });
      expect(getRpcCount()).toBe(1);

      // Partially overlapping read fetches only the missing field ("notes")
      const extended = await rpc.character.read(char.id, "name", "notes");
      expect(extended).toEqual({ name: "Alice", notes: "Initial note" });
      expect(getRpcCount()).toBe(2);

      // All three fields now cached (0 additional RPCs)
      const allThree = await rpc.character.read(
        char.id,
        "name",
        "desc",
        "notes",
      );
      expect(allThree).toEqual({
        name: "Alice",
        desc: "Wonderland",
        notes: "Initial note",
      });
      expect(getRpcCount()).toBe(2);

      // Mutation immediately invalidates the character field cache
      await rpc.character.update(char.id, { name: "Alice Liddell" });
      const afterUpdate = await rpc.character.read(char.id, "name");
      expect(afterUpdate).toEqual({ name: "Alice Liddell" });
    } finally {
      await rpc.close();
    }
  });
});
