// @vitest-environment node

import { createServer, type Server } from "node:http";
import { expect, test } from "vitest";
import { WebSocket as NodeWebSocket } from "ws";
import { createBackendApiRouter } from "../../../backend/api/router.ts";
import { attachWebSocketServer } from "../../../backend/runtimes/node/realtime/webSocketServer.ts";
import type { AuthService } from "../../../backend/runtimes/node/auth/authService.ts";
import { createRealtimeEventHub } from "../../../backend/runtimes/node/http/realtimeEvents.ts";
import type { ProxyService } from "../../../backend/runtimes/node/proxy/proxyService.ts";
import { RpcSqlStorage } from "../../../frontend/api/rpcSqlStorage.ts";
import { StorageRpcWebSocketClient } from "../../../frontend/api/storageRpcWebSocket.ts";
import {
  getSqlStorage,
  setSqlStorageForTesting,
} from "../../../frontend/ts/storage/sql/sqlStorageFactory.ts";
import { StorageDriverRegistry } from "../../../shared/storage/src/driverSpi.ts";
import {
  describeSqlStorage,
  type StorageTestHandle,
} from "../helpers/storageDrivers.ts";

/**
 * Closes the RPC client and its underlying storage handle.
 * RPC 클라이언트와 기반 저장소 핸들을 닫는다.
 *
 * @param handle - Storage handle to release. 해제할 저장소 핸들.
 * @param rpc - RPC client to close. 닫을 RPC 클라이언트.
 */
async function closeRpcPair(
  handle: StorageTestHandle,
  rpc: RpcSqlStorage,
): Promise<void> {
  try {
    await rpc.close();
  } finally {
    await handle.close();
  }
}

/**
 * Closes WebSocket RPC resources without skipping server cleanup.
 * 서버 정리를 건너뛰지 않고 WebSocket RPC 리소스를 닫는다.
 *
 * @param rpc - Optional RPC client. 선택적 RPC 클라이언트.
 * @param server - Optional HTTP server. 선택적 HTTP 서버.
 * @param wsClient - Optional WebSocket client. 선택적 WebSocket 클라이언트.
 */
async function closeWebSocketResources(
  rpc: RpcSqlStorage | undefined,
  server: Server | undefined,
  wsClient: StorageRpcWebSocketClient | undefined,
): Promise<void> {
  try {
    wsClient?.close();
  } finally {
    try {
      if (rpc) await rpc.close();
    } finally {
      if (server) {
        const activeServer = server;
        await new Promise<void>((resolve) => {
          activeServer.close(() => resolve());
        });
      }
    }
  }
}

describeSqlStorage("RPC optimization & module.readMany (BackendApiRouter + RpcSqlStorage)", (driver) => {
  async function openRpcPair(options?: { disableBatchEndpoint?: boolean }): Promise<{
    handle: StorageTestHandle;
    rpc: RpcSqlStorage;
    getRpcCount: () => number;
    getBatchCount: () => number;
    resetRpcCount: () => void;
  }> {
    const handle = await driver.open("risuai-rpc-opt-");
    let rpc: RpcSqlStorage | undefined;
    try {
      const { storage } = handle;
      const emptyRegistry = new StorageDriverRegistry();

      const router = createBackendApiRouter({
        platform: "node",
        drivers: emptyRegistry,
        getStorage: () => storage,
        setStorage: () => {},
      });

      let rpcCount = 0;
      let batchCount = 0;
      const activeRpc = new RpcSqlStorage(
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
        storage.backendKind,
      );
      rpc = activeRpc;
      await activeRpc.init();
      rpcCount = 0;
      batchCount = 0;

      return {
        handle,
        rpc: activeRpc,
        getRpcCount: () => rpcCount,
        getBatchCount: () => batchCount,
        resetRpcCount: () => {
          rpcCount = 0;
          batchCount = 0;
        },
      };
    } catch (error) {
      if (rpc) await rpc.close().catch(() => {});
      await handle.close().catch(() => {});
      throw error;
    }
  }

  test("module.readMany fetches multiple modules in one RPC preserving order", async () => {
    const { handle, rpc, getRpcCount, resetRpcCount } = await openRpcPair();
    try {
      setSqlStorageForTesting(rpc);
      const cached = await getSqlStorage();
      const m1 = await cached.module.create("Alpha");
      await m1.update({ description: "first" });
      const m2 = await cached.module.create("Beta");
      await m2.update({ description: "second" });
      const m3 = await cached.module.create("Gamma");
      await m3.update({ description: "third" });

      resetRpcCount();
      const loaded = await cached.module.readMany([m3.id, "missing", m1.id, m2.id]);
      expect(getRpcCount()).toBe(1);
      expect(loaded.map((m) => m.name)).toEqual(["Gamma", "Alpha", "Beta"]);
      expect(loaded.map((m) => m.description)).toEqual([
        "third",
        "first",
        "second",
      ]);

      // Second identical readMany hits DBCache (0 additional RPCs)
      const second = await cached.module.readMany([m3.id, "missing", m1.id, m2.id]);
      expect(getRpcCount()).toBe(1);
      expect(second.map((m) => m.name)).toEqual(["Gamma", "Alpha", "Beta"]);
    } finally {
      setSqlStorageForTesting(null);
      await closeRpcPair(handle, rpc);
    }
  });

  test("DBCache serves overlapping field reads with zero extra RPCs and write-through updates", async () => {
    const { handle, rpc, getRpcCount, resetRpcCount } = await openRpcPair();
    try {
      const char = await rpc.character.create("Alice");
      await char.update({ desc: "Wonderland", notes: "Initial note" });
      setSqlStorageForTesting(rpc);
      const cached = await getSqlStorage();

      resetRpcCount();
      const first = await cached.character.read(char.id, "name", "desc");
      expect(first).toEqual({ name: "Alice", desc: "Wonderland" });
      expect(getRpcCount()).toBe(1);

      // Subset read across ticks hits DBCache (0 RPCs)
      const subset = await cached.character.read(char.id, "name");
      expect(subset).toEqual({ name: "Alice" });
      expect(getRpcCount()).toBe(1);

      // Partially overlapping read fetches only the missing field ("notes")
      const extended = await cached.character.read(char.id, "name", "notes");
      expect(extended).toEqual({ name: "Alice", notes: "Initial note" });
      expect(getRpcCount()).toBe(2);

      // All three fields now cached (0 additional RPCs)
      const allThree = await cached.character.read(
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
      await cached.character.update(char.id, { name: "Alice Liddell" });
      expect(getRpcCount()).toBe(1);
      const afterUpdate = await cached.character.read(char.id, "name", "desc");
      expect(afterUpdate).toEqual({
        name: "Alice Liddell",
        desc: "Wonderland",
      });
      expect(getRpcCount()).toBe(1);
    } finally {
      setSqlStorageForTesting(null);
      await closeRpcPair(handle, rpc);
    }
  });

  test("DBCache deduplicates overlapping in-flight field reads across microtasks", async () => {
    const { handle, rpc, getRpcCount, resetRpcCount } = await openRpcPair({
      disableBatchEndpoint: true,
    });
    try {
      setSqlStorageForTesting(rpc);
      const cached = await getSqlStorage();
      const char = await cached.character.create("Alice");
      await char.update({ desc: "Wonderland", notes: "Initial note" });
      // Trigger batch endpoint fallback detection once before measuring single RPC count.
      await rpc.character.read(char.id, "name");
      setSqlStorageForTesting(rpc);
      const fresh = await getSqlStorage();

      resetRpcCount();
      // Trigger the first batch flush so (name, desc) is in-flight over RPC.
      const firstPromise = fresh.character.read(char.id, "name", "desc");
      await Promise.resolve();

      // Subset read arriving in a later microtask attaches to the in-flight RPC (0 extra RPCs).
      const subsetPromise = fresh.character.read(char.id, "name");
      // Partially overlapping read reuses in-flight "desc" and only fetches "notes" (+1 RPC).
      const partialPromise = fresh.character.read(char.id, "desc", "notes");

      const [first, subset, partial] = await Promise.all([
        firstPromise,
        subsetPromise,
        partialPromise,
      ]);
      expect(first).toEqual({ name: "Alice", desc: "Wonderland" });
      expect(subset).toEqual({ name: "Alice" });
      expect(partial).toEqual({ desc: "Wonderland", notes: "Initial note" });
      expect(getRpcCount()).toBe(2);
    } finally {
      setSqlStorageForTesting(null);
      await closeRpcPair(handle, rpc);
    }
  });

  test("DBCache caches absent optional chat fields and normalizes message.list with immediate invalidation on save", async () => {
    const { handle, rpc, getRpcCount, resetRpcCount } = await openRpcPair();
    try {
      setSqlStorageForTesting(rpc);
      const cached = await getSqlStorage();
      const char = await cached.character.create("Bob");
      const chat = await cached.chat.create(char.id, "Session");

      // Chat read with optional undefined fields (e.g. hypaV2Data, activeBtwSessionId)
      resetRpcCount();
      const firstChat = await cached.chat.read(
        chat.id,
        "id",
        "name",
        "hypaV2Data",
        "activeBtwSessionId",
      );
      expect(firstChat.name).toBe("Session");
      expect(getRpcCount()).toBe(1);

      // Repeating the same read including undefined optional fields hits DBCache (0 extra RPCs)
      const secondChat = await cached.chat.read(
        chat.id,
        "id",
        "name",
        "hypaV2Data",
        "activeBtwSessionId",
      );
      expect(secondChat.name).toBe("Session");
      expect(getRpcCount()).toBe(1);

      // message.list caches the message ID array and invalidates on message.create
      resetRpcCount();
      const list1 = await cached.message.list(chat.id);
      const list2 = await cached.message.list(chat.id);
      expect(list1).toEqual([]);
      expect(list2).toEqual([]);
      expect(getRpcCount()).toBe(1);

      await cached.message.create(chat.id, {
        illustrations: [],
        role: "user",
        data: "Hello",
        saying: "",
        chatId: "msg-1",
        time: Date.now(),
        generationInfo: {},
        promptInfo: {},
        name: "",
        otherUser: false,
        disabled: false,
        isComment: false,
      });
      const list3 = await cached.message.list(chat.id);
      expect(list3).toEqual(["msg-1"]);
      const readBack = await cached.message.read("msg-1", "data");
      expect(readBack.data).toBe("Hello");
    } finally {
      setSqlStorageForTesting(null);
      await closeRpcPair(handle, rpc);
    }
  });

  test("HTTP batch RPC combines concurrent cross-domain reads into one request and isolates per-item errors", async () => {
    const { handle, rpc, getRpcCount, getBatchCount, resetRpcCount } =
      await openRpcPair();
    try {
      const char = await rpc.character.create("Charlie");
      const chat = await rpc.chat.create(char.id, "Main");
      const mod = await rpc.module.create("ModA");
      await rpc.setting.set("theme", "dark");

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
      await closeRpcPair(handle, rpc);
    }
  });

  test("HTTP batch RPC falls back to single /api/v1/storage/rpc when batch endpoint returns 404", async () => {
    const { handle, rpc, getRpcCount, getBatchCount, resetRpcCount } =
      await openRpcPair({ disableBatchEndpoint: true });
    try {
      const char = await rpc.character.create("Dana");
      const chat = await rpc.chat.create(char.id, "FallbackChat");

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
      resetRpcCount();
      await Promise.all([
        rpc.character.read(char.id, "name"),
        rpc.chat.read(chat.id, "name"),
      ]);
      expect(getBatchCount()).toBe(0);
      expect(getRpcCount()).toBe(2);
    } finally {
      await closeRpcPair(handle, rpc);
    }
  });

  test("WebSocket RPC multiplexes calls with zero HTTP requests, propagates errors, and falls back to HTTP when closed", async () => {
    const handle = await driver.open("risuai-ws-rpc-");
    const { storage } = handle;
    let rpc: RpcSqlStorage | undefined;
    let server: Server | undefined;
    let wsClient: StorageRpcWebSocketClient | undefined;
    try {
      const observedClientIds: Array<string | null> = [];
      const emptyRegistry = new StorageDriverRegistry();

      const router = createBackendApiRouter({
        platform: "node",
        drivers: emptyRegistry,
        getStorage: () => storage,
        setStorage: () => {},
        onStorageRpc: (inv) => {
          observedClientIds.push(inv.sourceClientId);
        },
      });

      const activeServer = createServer();
      server = activeServer;
      const authStub: AuthService = {
        authCodePath: "",
        getPassword: () => "",
        commitPassword: () => {},
        rememberPublicKey: async () => {},
        evaluateRequest: async () => ({
          ok: false,
          status: 401,
          error: "Unauthorized",
        }),
        evaluateProxyRequest: async () => ({
          ok: false,
          status: 401,
          error: "Unauthorized",
        }),
        isAuthorizedHeaders: async (headers) =>
          headers.get("risu-auth") === "secret-token",
        getAuthenticatedIndexScope: async () => "",
      };
      const proxyStub: ProxyService = {
        jobs: new Map(),
        maxBodyBase64Bytes: 0,
        maxActiveJobs: 0,
        handleReverseProxy: async () => new Response(null, { status: 501 }),
        handleHubProxy: async () => new Response(null, { status: 501 }),
        sanitizeTargetUrl: () => null,
        normalizeForwardHeaders: () => ({}),
        normalizeHeartbeatSec: (heartbeatSec) => heartbeatSec ?? 60,
        createStreamJob: () => {
          throw new Error("Unexpected proxy stream job");
        },
        runStreamJob: () => {},
        abortStreamJob: () => {},
        getStreamJob: () => undefined,
        getStreamJobCount: () => 0,
      };

      attachWebSocketServer(activeServer, {
        auth: authStub,
        proxy: proxyStub,
        realtime: createRealtimeEventHub(),
        storageRpc: (call) => router.dispatchRpc(call),
      });

      await new Promise<void>((resolve) => {
        activeServer.listen(0, "127.0.0.1", () => resolve());
      });

      const address = activeServer.address();
      if (address === null || typeof address === "string") {
        throw new Error("Expected a TCP server address");
      }
      const { port } = address;
      let httpCallCount = 0;

      const activeWsClient = new StorageRpcWebSocketClient({
        resolveUrl: () => `http://127.0.0.1:${port}/api/v1/storage/ws`,
        getAuth: async () => "secret-token",
        clientId: "test-ws-client",
        WebSocketImpl: NodeWebSocket,
      });
      wsClient = activeWsClient;

      const activeRpc = new RpcSqlStorage(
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
        activeWsClient,
      );
      rpc = activeRpc;

      await activeRpc.init();
      activeWsClient.ensureConnected();

      // Wait briefly for WebSocket handshake + authentication
      const deadline = Date.now() + 3_000;
      while (!activeWsClient.isReady() && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(activeWsClient.isReady()).toBe(true);

      httpCallCount = 0;
      observedClientIds.length = 0;

      const char = await activeRpc.character.create("WsAlice");
      const chat = await activeRpc.chat.create(char.id, "WsChat");
      await activeRpc.setting.set("theme", "midnight");

      const [charFields, chatFields, theme] = await Promise.all([
        activeRpc.character.read(char.id, "name"),
        activeRpc.chat.read(chat.id, "name"),
        activeRpc.setting.get("theme"),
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
        activeRpc.character.read("missing-character-id", "name"),
      ).rejects.toThrow(/Storage RPC failed/);

      // Closing the WebSocket falls back seamlessly to HTTP batch RPC
      activeWsClient.close();
      expect(activeWsClient.isReady()).toBe(false);

      const [fallbackChar, fallbackChat] = await Promise.all([
        activeRpc.character.read(char.id, "name"),
        activeRpc.chat.read(chat.id, "name"),
      ]);
      expect(fallbackChar.name).toBe("WsAlice");
      expect(fallbackChat.name).toBe("WsChat");
      expect(httpCallCount).toBe(1);
    } finally {
      await closeWebSocketResources(rpc, server, wsClient).finally(() =>
        handle.close(),
      );
    }
  });
});
