import type { IncomingMessage } from "node:http";
import type { ServerType } from "@hono/node-server";
import type { Duplex } from "node:stream";
import { TRPCError } from "@trpc/server";
import { applyWSSHandler } from "@trpc/server/adapters/ws";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { z } from "zod";
import type { StorageTrpcContext } from "../../../api/trpc/init.ts";
import { storageTrpcRouter } from "../../../api/trpc/router.ts";
import type { AuthService } from "../auth/authService.ts";
import type { RealtimeEventHub } from "../http/realtimeEvents.ts";
import type { ProxyService } from "../proxy/proxyService.ts";

const authMessageSchema = z.strictObject({
  type: z.string().optional(),
  auth: z.string().optional(),
  clientId: z.string().nullable().optional(),
  lastEventId: z.union([z.string(), z.number()]).nullable().optional(),
});

const wsConnectionParamsSchema = z.strictObject({
  auth: z.string(),
  clientId: z.string().nullable().optional(),
});

const STORAGE_RPC_WS_MAX_PAYLOAD = 128 * 1024 * 1024;

/** Dependencies for WebSocket upgrade handling. */
export interface WebSocketServerDependencies {
  auth: AuthService;
  proxy: ProxyService;
  realtime: RealtimeEventHub;
  createStorageTrpcContext?: (
    sourceClientId: string | null,
  ) => StorageTrpcContext;
}

function firstString(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

function authHeaders(auth: string | undefined): Headers {
  const headers = new Headers();
  if (auth) headers.set("risu-auth", auth);
  return headers;
}

function rawMessageText(raw: RawData): string {
  if (raw instanceof ArrayBuffer) return Buffer.from(raw).toString();
  if (Array.isArray(raw)) return Buffer.concat(raw).toString();
  return raw.toString();
}

function rejectSocket(socket: Duplex, status: string): void {
  socket.write(`HTTP/1.1 ${status}\r\n\r\n`);
  socket.destroy();
}

function isProxyStreamPath(pathname: string): boolean {
  return (
    pathname.startsWith("/proxy-stream-jobs/") && pathname.endsWith("/ws")
  );
}

function jobIdFromPath(pathname: string): string {
  const parts = pathname.split("/").filter(Boolean);
  return parts.length >= 3 ? parts[1] : "";
}

async function authenticateUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  deps: WebSocketServerDependencies,
): Promise<boolean> {
  const auth = firstString(req.headers["risu-auth"]);
  if (await deps.auth.isAuthorizedHeaders(authHeaders(auth))) return true;
  rejectSocket(socket, "401 Unauthorized");
  return false;
}

interface WebSocketServers {
  realtime: WebSocketServer;
  storageRpc: WebSocketServer;
  proxy: WebSocketServer;
}

async function handleUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  context: {
    deps: WebSocketServerDependencies;
    servers: WebSocketServers;
  },
): Promise<void> {
  const { deps, servers } = context;
  try {
    const reqUrl = new URL(
      req.url ?? "/",
      `http://${req.headers.host ?? "localhost"}`,
    );
    if (reqUrl.pathname === "/api/realtime/ws") {
      servers.realtime.handleUpgrade(req, socket, head, (ws) => {
        servers.realtime.emit("connection", ws, req);
      });
      return;
    }
    if (reqUrl.pathname === "/api/v1/storage/ws") {
      if (!deps.createStorageTrpcContext) {
        rejectSocket(socket, "404 Not Found");
        return;
      }
      servers.storageRpc.handleUpgrade(req, socket, head, (ws) => {
        servers.storageRpc.emit("connection", ws, req);
      });
      return;
    }
    if (!isProxyStreamPath(reqUrl.pathname)) {
      socket.destroy();
      return;
    }
    if (!(await authenticateUpgrade(req, socket, deps))) return;
    const jobId = jobIdFromPath(reqUrl.pathname);
    if (!deps.proxy.jobs.get(jobId)) {
      rejectSocket(socket, "404 Not Found");
      return;
    }
    servers.proxy.handleUpgrade(req, socket, head, (ws) => {
      servers.proxy.emit("connection", ws, req, jobId);
    });
  } catch {
    rejectSocket(socket, "400 Bad Request");
  }
}

async function authenticateRealtime(
  message: z.infer<typeof authMessageSchema>,
  deps: WebSocketServerDependencies,
): Promise<boolean> {
  if (message.type !== "authenticate") {
    throw new Error("Authentication required");
  }
  return deps.auth.isAuthorizedHeaders(authHeaders(message.auth));
}

async function handleRealtimeMessage(
  raw: RawData,
  ws: WebSocket,
  deps: WebSocketServerDependencies,
): Promise<boolean> {
  const parsed = authMessageSchema.safeParse(JSON.parse(rawMessageText(raw)));
  if (!parsed.success || !(await authenticateRealtime(parsed.data, deps))) {
    return false;
  }
  deps.realtime.connectWebSocket(ws, {
    clientId: parsed.data.clientId,
    lastEventId: parsed.data.lastEventId,
  });
  return true;
}

function attachRealtimeServer(
  server: WebSocketServer,
  deps: WebSocketServerDependencies,
): void {
  server.on("connection", (ws: WebSocket) => {
    const authTimer = setTimeout(
      () => ws.close(1008, "Authentication timeout"),
      10_000,
    );
    authTimer.unref();
    ws.once("message", (raw) => {
      void handleRealtimeMessage(raw, ws, deps)
        .then((authenticated) => {
          clearTimeout(authTimer);
          if (!authenticated) ws.close(1008, "Unauthorized");
        })
        .catch(() => {
          clearTimeout(authTimer);
          ws.close(1008, "Invalid authentication message");
        });
    });
    ws.once("close", () => clearTimeout(authTimer));
  });
}

/**
 * Attaches the tRPC WebSocket adapter (`applyWSSHandler`) to the storage WS server.
 * 저장소 WS 서버에 tRPC WebSocket 어댑터(`applyWSSHandler`)를 연결한다.
 */
function attachStorageTrpcWsServer(
  wss: WebSocketServer,
  deps: WebSocketServerDependencies,
): void {
  const createStorageContext = deps.createStorageTrpcContext;
  if (!createStorageContext) return;
  applyWSSHandler({
    wss,
    router: storageTrpcRouter,
    keepAlive: {
      enabled: true,
      pingMs: 30_000,
      pongWaitMs: 5_000,
    },
    createContext: async (opts) => {
      const parsed = wsConnectionParamsSchema.safeParse(
        opts.info.connectionParams,
      );
      if (
        !parsed.success ||
        !(await deps.auth.isAuthorizedHeaders(authHeaders(parsed.data.auth)))
      ) {
        throw new TRPCError({ code: "UNAUTHORIZED", message: "Unauthorized" });
      }
      const clientId = parsed.data.clientId?.trim() || null;
      return createStorageContext(clientId);
    },
  });
}

function attachProxyConnection(
  ws: WebSocket,
  jobId: string | undefined,
  deps: WebSocketServerDependencies,
): void {
  const job = jobId === undefined ? undefined : deps.proxy.jobs.get(jobId);
  if (!job) {
    ws.close();
    return;
  }
  job.clients.add(ws);
  ws.send(JSON.stringify({ type: "job_accepted", jobId }));
  for (const event of job.pendingEvents) ws.send(event);
  job.pendingEvents = [];
  job.pendingBytes = 0;
  const pingTimer = setInterval(() => {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({ type: "ping", ts: Date.now() }));
    }
  }, job.heartbeatSec * 1000);
  ws.on("close", () => {
    clearInterval(pingTimer);
    if (jobId === undefined) return;
    const currentJob = deps.proxy.jobs.get(jobId);
    if (!currentJob) return;
    currentJob.clients.delete(ws);
    if (currentJob.done && currentJob.clients.size === 0) {
      deps.proxy.abortStreamJob(jobId);
    }
  });
  ws.on("error", () => clearInterval(pingTimer));
}

/**
 * Attaches realtime, storage tRPC WebSocket, and proxy-stream WebSocket endpoints.
 * 실시간·저장소 tRPC 웹소켓·프록시 스트림 웹소켓 엔드포인트를 연결한다.
 */
export function attachWebSocketServer(
  server: ServerType,
  deps: WebSocketServerDependencies,
): void {
  const wsServer = new WebSocketServer({ noServer: true });
  const realtimeWsServer = new WebSocketServer({ noServer: true });
  const storageRpcWsServer = new WebSocketServer({
    noServer: true,
    maxPayload: STORAGE_RPC_WS_MAX_PAYLOAD,
  });
  server.on(
    "upgrade",
    (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      void handleUpgrade(req, socket, head, {
        deps,
        servers: {
          realtime: realtimeWsServer,
          storageRpc: storageRpcWsServer,
          proxy: wsServer,
        },
      });
    },
  );
  attachRealtimeServer(realtimeWsServer, deps);
  attachStorageTrpcWsServer(storageRpcWsServer, deps);
  wsServer.on(
    "connection",
    (ws: WebSocket, _req: IncomingMessage, jobId?: string) => {
      attachProxyConnection(ws, jobId, deps);
    },
  );
}
