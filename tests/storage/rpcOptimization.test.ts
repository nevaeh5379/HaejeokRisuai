// @vitest-environment node

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { WebSocket as NodeWebSocket } from "ws";
import { createBackendApiRouter } from "../../backend/api/router.ts";
import { attachWebSocketServer } from "../../backend/runtimes/node/realtime/webSocketServer.ts";
import type { AuthService } from "../../backend/runtimes/node/auth/authService.ts";
import type { RealtimeEventHub } from "../../backend/runtimes/node/http/realtimeEvents.ts";
import type { ProxyService } from "../../backend/runtimes/node/proxy/proxyService.ts";
import { createNodeSqliteExecutor } from "../../drivers/sqlite/adapters/nodeAdapter.ts";
import { SqliteStorage } from "../../drivers/sqlite/storage.ts";
import { RpcSqlStorage } from "../../frontend/api/rpcSqlStorage.ts";
import {
  StorageRpcWebSocketClient,
  type StorageRpcWebSocketConstructor,
} from "../../frontend/api/storageRpcWebSocket.ts";
import type { StorageDriverRegistry } from "../../shared/storage/src/driverSpi.ts";

describe("RPC optimization & module.readMany (real SQLite + BackendApiRouter + RpcSqlStorage)", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  async function openRpcPair(options?: { disableBatchEndpoint?: boolean }): Promise<{
    sqlite: SqliteStorage;
    rpc: RpcSqlStorage;
    getRpcCount: () => number;
    getBatchCount: () => number;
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
    let batchCount = 0;
    const rpc = new RpcSqlStorage(
      async (path, init) => {
        if (path === "/api/v1/storage/rpc") rpcCount += 1;
        if (path === "/api/v1/storage/rpc/batch") {
          batchCount += 1;
          if (options?.disableBatchEndpoint) {
            return new Response(JSON.stringify({ error: "Not found" }), {
              status: 404,
              headers: { "content-type": "application/json" },
            });
          }
        }
        const req = new Request(`http://localhost${path}`, init);
        return router.fetch(req);
      },
      "node-sqlite",
    );
    await rpc.init();
    rpcCount = 0;
    batchCount = 0;

    return {
      sqlite,
      rpc,
      getRpcCount: () => rpcCount,
      getBatchCount: () => batchCount,
      resetRpcCount: () => {
        rpcCount = 0;
        batchCount = 0;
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

      // Mutation updates only patched fields via write-through (0 extra RPCs for cached fields)
      resetRpcCount();
      await rpc.character.update(char.id, { name: "Alice Liddell" });
      expect(getRpcCount()).toBe(1);
      const afterUpdate = await rpc.character.read(char.id, "name", "desc");
      expect(afterUpdate).toEqual({
        name: "Alice Liddell",
        desc: "Wonderland",
      });
      expect(getRpcCount()).toBe(1);
    } finally {
      await rpc.close();
    }
  });

  test("caches absent optional chat fields and coalesces message.list with immediate invalidation on save", async () => {
    const { rpc, getRpcCount, resetRpcCount } = await openRpcPair();
    try {
      const char = await rpc.character.create("Bob");
      const chat = await rpc.chat.create(char.id, "Session");

      // Chat read with optional undefined fields (e.g. hypaV2Data, activeBtwSessionId)
      resetRpcCount();
      const firstChat = await rpc.chat.read(
        chat.id,
        "id",
        "name",
        "hypaV2Data",
        "activeBtwSessionId",
      );
      expect(firstChat.name).toBe("Session");
      expect(getRpcCount()).toBe(1);

      // Repeating the same read including undefined optional fields hits cache (0 extra RPCs)
      const secondChat = await rpc.chat.read(
        chat.id,
        "id",
        "name",
        "hypaV2Data",
        "activeBtwSessionId",
      );
      expect(secondChat.name).toBe("Session");
      expect(getRpcCount()).toBe(1);

      // message.list normalizes omitted options and { mode: "full" } to the same cache key
      resetRpcCount();
      const list1 = await rpc.message.list(chat.id);
      const list2 = await rpc.message.list(chat.id, { mode: "full" });
      expect(list1).toEqual([]);
      expect(list2).toEqual([]);
      expect(getRpcCount()).toBe(1);

      await rpc.message.save(chat.id, {
        role: "user",
        data: "Hello",
        chatId: "msg-1",
        position: 0,
      });
      const list3 = await rpc.message.list(chat.id, { mode: "full" });
      expect(list3).toHaveLength(1);
      expect(list3[0].data).toBe("Hello");
    } finally {
      await rpc.close();
    }
  });

  test("HTTP batch RPC combines concurrent cross-domain reads into one request and isolates per-item errors", async () => {
    const { rpc, getRpcCount, getBatchCount, resetRpcCount } =
      await openRpcPair();
    try {
      const char = await rpc.character.create("Charlie");
      const chat = await rpc.chat.create(char.id, "Main");
      const mod = await rpc.module.create("ModA");
      await rpc.setting.set("theme", "dark");

      rpc.invalidateReadCache();
      resetRpcCount();

      const [charFields, chatFields, modules, theme] = await Promise.all([
        rpc.character.read(char.id, "name"),
        rpc.chat.read(chat.id, "name"),
        rpc.module.readMany([mod.id]),
        rpc.setting.get("theme"),
      ]);

      expect(charFields.name).toBe("Charlie");
      expect(chatFields.name).toBe("Main");
      expect(modules.map((m) => m.name)).toEqual(["ModA"]);
      expect(theme).toBe("dark");
      // All 4 cross-domain reads arrive within the 8ms window and coalesce into 1 batch HTTP request
      expect(getBatchCount()).toBe(1);
      expect(getRpcCount()).toBe(0);

      // Partial failure inside a batch rejects only the failing call while resolving siblings
      rpc.invalidateReadCache();
      resetRpcCount();
      const [okOutcome, failOutcome] = await Promise.allSettled([
        rpc.chat.read(chat.id, "name"),
        rpc.character.read("non-existent-character-id", "name"),
      ]);

      expect(getBatchCount()).toBe(1);
      expect(okOutcome.status).toBe("fulfilled");
      if (okOutcome.status === "fulfilled") {
        expect(okOutcome.value.name).toBe("Main");
      }
      expect(failOutcome.status).toBe("rejected");
    } finally {
      await rpc.close();
    }
  });

  test("HTTP batch RPC falls back to single /api/v1/storage/rpc when batch endpoint returns 404", async () => {
    const { rpc, getRpcCount, getBatchCount, resetRpcCount } =
      await openRpcPair({ disableBatchEndpoint: true });
    try {
      const char = await rpc.character.create("Dana");
      const chat = await rpc.chat.create(char.id, "FallbackChat");

      rpc.invalidateReadCache();
      resetRpcCount();

      const [charFields, chatFields] = await Promise.all([
        rpc.character.read(char.id, "name"),
        rpc.chat.read(chat.id, "name"),
      ]);

      expect(charFields.name).toBe("Dana");
      expect(chatFields.name).toBe("FallbackChat");
      expect(getBatchCount()).toBe(1);
      expect(getRpcCount()).toBe(2);

      // Subsequent concurrent reads skip the 404 batch endpoint directly
      rpc.invalidateReadCache();
      resetRpcCount();
      await Promise.all([
        rpc.character.read(char.id, "name"),
        rpc.chat.read(chat.id, "name"),
      ]);
      expect(getBatchCount()).toBe(0);
      expect(getRpcCount()).toBe(2);
    } finally {
      await rpc.close();
    }
  });

  test("WebSocket RPC multiplexes calls with zero HTTP requests, propagates errors, and falls back to HTTP when closed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "risuai-ws-rpc-"));
    tempDirs.push(dir);
    const executor = createNodeSqliteExecutor(join(dir, "test.sqlite"));
    const sqlite = new SqliteStorage(executor, "node-sqlite");
    await sqlite.init();

    const observedClientIds: Array<string | null> = [];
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
      onStorageRpc: (inv) => {
        observedClientIds.push(inv.sourceClientId);
      },
    });

    const server: Server = createServer();
    const authStub = {
      isAuthorizedHeaders: async (headers: Headers) =>
        headers.get("risu-auth") === "secret-token",
    } as unknown as AuthService;
    const proxyStub = {
      jobs: new Map(),
      abortStreamJob: () => {},
    } as unknown as ProxyService;
    const realtimeStub = {
      connectWebSocket: () => {},
    } as unknown as RealtimeEventHub;

    attachWebSocketServer(server, {
      auth: authStub,
      proxy: proxyStub,
      realtime: realtimeStub,
      storageRpc: (call) => router.dispatchRpc(call),
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });

    const { port } = server.address() as AddressInfo;
    let httpCallCount = 0;

    const wsClient = new StorageRpcWebSocketClient({
      resolveUrl: () => `http://127.0.0.1:${port}/api/v1/storage/ws`,
      getAuth: async () => "secret-token",
      clientId: "test-ws-client",
      WebSocketImpl: NodeWebSocket as unknown as StorageRpcWebSocketConstructor,
    });

    const rpc = new RpcSqlStorage(
      async (path, init) => {
        if (
          path === "/api/v1/storage/rpc" ||
          path === "/api/v1/storage/rpc/batch"
        ) {
          httpCallCount += 1;
        }
        const req = new Request(`http://127.0.0.1:${port}${path}`, init);
        return router.fetch(req);
      },
      "node",
      undefined,
      wsClient,
    );

    try {
      await rpc.init();
      wsClient.ensureConnected();

      // Wait briefly for WebSocket handshake + authentication
      const deadline = Date.now() + 3_000;
      while (!wsClient.isReady() && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(wsClient.isReady()).toBe(true);

      httpCallCount = 0;
      observedClientIds.length = 0;

      const char = await rpc.character.create("WsAlice");
      const chat = await rpc.chat.create(char.id, "WsChat");
      await rpc.setting.set("theme", "midnight");

      rpc.invalidateReadCache();
      const [charFields, chatFields, theme] = await Promise.all([
        rpc.character.read(char.id, "name"),
        rpc.chat.read(chat.id, "name"),
        rpc.setting.get("theme"),
      ]);

      expect(charFields.name).toBe("WsAlice");
      expect(chatFields.name).toBe("WsChat");
      expect(theme).toBe("midnight");
      // Every single call went over WebSocket with 0 HTTP requests
      expect(httpCallCount).toBe(0);
      expect(observedClientIds.every((id) => id === "test-ws-client")).toBe(
        true,
      );

      // Server-side RPC errors propagate cleanly over WebSocket
      await expect(
        rpc.character.read("missing-character-id", "name"),
      ).rejects.toThrow(/Storage RPC failed/);

      // Closing the WebSocket falls back seamlessly to HTTP batch RPC
      wsClient.close();
      expect(wsClient.isReady()).toBe(false);
      rpc.invalidateReadCache();

      const [fallbackChar, fallbackChat] = await Promise.all([
        rpc.character.read(char.id, "name"),
        rpc.chat.read(chat.id, "name"),
      ]);
      expect(fallbackChar.name).toBe("WsAlice");
      expect(fallbackChat.name).toBe("WsChat");
      expect(httpCallCount).toBe(1);
    } finally {
      await rpc.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
