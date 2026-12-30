import type { IncomingMessage } from "node:http";
import type { ServerType } from "@hono/node-server";
import type { Duplex } from "node:stream";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import type {
  BackendApiRouter,
  StorageRpcCallInput,
  StorageRpcDispatchResult,
} from "../../../api/router.ts";
import type { AuthService } from "../auth/authService.ts";
import type { RealtimeEventHub } from "../http/realtimeEvents.ts";
import type { ProxyService } from "../proxy/proxyService.ts";
import { z } from "zod";
import { parseJsonObject, parseJsonValue } from "../../../../shared/protocol/jsonValue.ts";
import type { JsonValue, JsonObject } from "../../../../shared/protocol/json.ts";

const authMessageSchema = z.object({
  type: z.unknown().optional(),
  auth: z.unknown().optional(),
  clientId: z.unknown().optional(),
  lastEventId: z.unknown().optional(),
});

const rpcCallSchema = z.object({
  domain: z.unknown().optional(),
  method: z.unknown().optional(),
  args: z.unknown().optional(),
});

const rpcFrameSchema = z.object({
  id: z.unknown().optional(),
  type: z.unknown().optional(),
  domain: z.unknown().optional(),
  method: z.unknown().optional(),
  args: z.unknown().optional(),
  calls: z.unknown().optional(),
  ts: z.unknown().optional(),
});

const STORAGE_RPC_WS_MAX_PAYLOAD = 128 * 1024 * 1024;
const STORAGE_RPC_WS_MAX_BATCH = 256;

/** Dependencies for WebSocket upgrade handling. */
export interface WebSocketServerDependencies {
  auth: AuthService;
  proxy: ProxyService;
  realtime: RealtimeEventHub;
  storageRpc?: BackendApiRouter["dispatchRpc"];
}

type RpcCall = StorageRpcCallInput;
type BatchResult =
  | ({ ok: true } & Extract<
      StorageRpcDispatchResult,
      { ok: true }
    >["body"])
  | {
      ok: false;
      error: string;
      code: string;
      status: number;
      currentRevision?: number;
    };

function firstString(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

function authValue(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return parseJsonValue(value[0]);
}

function authHeaders(value: unknown): Headers {
  const headers = new Headers();
  const auth = authValue(value);
  if (typeof auth === "string" && auth) headers.set("risu-auth", auth);
  return headers;
}

function rawMessageText(raw: RawData): string {
  if (raw instanceof ArrayBuffer) return Buffer.from(raw).toString();
  if (Array.isArray(raw)) return Buffer.concat(raw).toString();
  return raw.toString();
}

function parseMessage(raw: RawData): JsonObject | null {
  return parseJsonObject(JSON.parse(rawMessageText(raw)));
}

function readString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function readArgs(value: unknown): JsonValue[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => [parseJsonValue(item) ?? null]);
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
      if (!deps.storageRpc) {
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
  const parsed = authMessageSchema.safeParse(parseMessage(raw));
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

function safeSend(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(payload));
}

function readRpcCall(value: unknown): RpcCall {
  const parsed = rpcCallSchema.safeParse(parseJsonObject(value));
  if (!parsed.success) {
    return { domain: undefined, method: undefined, args: [] };
  }
  return {
    domain: readString(parsed.data.domain) || undefined,
    method: readString(parsed.data.method) || undefined,
    args: readArgs(parsed.data.args),
  };
}

async function dispatchBatch(
  calls: readonly JsonObject[],
  dispatchRpc: BackendApiRouter["dispatchRpc"],
  sourceClientId: string | null,
): Promise<BatchResult[]> {
  const results: BatchResult[] = [];
  for (const entry of calls) {
    const call = readRpcCall(entry);
    const outcome = await dispatchRpc({ ...call, sourceClientId });
    if (outcome.ok) {
      results.push({ ok: true, ...outcome.body });
    } else {
      results.push({
        ok: false,
        error: outcome.error,
        code: outcome.code,
        status: outcome.status,
        ...(outcome.currentRevision !== undefined
          ? { currentRevision: outcome.currentRevision }
          : {}),
      });
    }
  }
  return results;
}

function sendBatchError(
  ws: WebSocket,
  id: number,
  message: string,
  status: number,
): void {
  safeSend(ws, {
    type: "rpc_batch_result",
    id,
    ok: false,
    error: message,
    status,
  });
}

async function handleRpcFrame(
  ws: WebSocket,
  frame: z.infer<typeof rpcFrameSchema>,
  dispatchRpc: BackendApiRouter["dispatchRpc"],
  sourceClientId: string | null,
): Promise<void> {
  const id = frame.id;
  if (typeof id !== "number" || !Number.isSafeInteger(id)) return;
  const type = frame.type;
  if (type === "rpc") {
    const outcome = await dispatchRpc({
      domain: readString(frame.domain) || undefined,
      method: readString(frame.method) || undefined,
      args: readArgs(frame.args),
      sourceClientId,
    });
    if (outcome.ok) {
      safeSend(ws, { type: "rpc_result", id, ok: true, ...outcome.body });
    } else {
      safeSend(ws, {
        type: "rpc_result",
        id,
        ok: false,
        error: outcome.error,
        code: outcome.code,
        status: outcome.status,
        ...(outcome.currentRevision !== undefined
          ? { currentRevision: outcome.currentRevision }
          : {}),
      });
    }
    return;
  }
  if (type !== "rpc_batch") return;
  const calls = frame.calls;
  if (!Array.isArray(calls)) {
    sendBatchError(ws, id, "calls array is required", 400);
    return;
  }
  if (calls.length > STORAGE_RPC_WS_MAX_BATCH) {
    sendBatchError(
      ws,
      id,
      `Batch size ${calls.length} exceeds limit of ${STORAGE_RPC_WS_MAX_BATCH}`,
      400,
    );
    return;
  }
  const results = await dispatchBatch(
    calls,
    dispatchRpc,
    sourceClientId,
  );
  safeSend(ws, { type: "rpc_batch_result", id, ok: true, results });
}

async function handleStorageMessage(
  raw: RawData,
  ws: WebSocket,
  deps: WebSocketServerDependencies,
): Promise<boolean> {
  const parsed = authMessageSchema.safeParse(parseMessage(raw));
  if (!parsed.success || !(await authenticateRealtime(parsed.data, deps))) {
    return false;
  }
  const clientId = readString(parsed.data.clientId);
  const sourceClientId = clientId.length > 0 ? clientId : null;
  safeSend(ws, { type: "authenticated" });
  const dispatchRpc = deps.storageRpc;
  if (!dispatchRpc) throw new Error("Storage RPC unavailable");
  ws.on("message", (frameRaw) => {
    const parsedFrame = rpcFrameSchema.safeParse(parseMessage(frameRaw));
    if (!parsedFrame.success) return;
    if (parsedFrame.data.type === "ping") {
      safeSend(ws, {
        type: "pong",
        ts: parsedFrame.data.ts ?? Date.now(),
      });
      return;
    }
    void handleRpcFrame(ws, parsedFrame.data, dispatchRpc, sourceClientId).catch(
      () => {},
    );
  });
  return true;
}

function attachStorageRpcServer(
  server: WebSocketServer,
  deps: WebSocketServerDependencies,
): void {
  server.on("connection", (ws: WebSocket) => {
    if (!deps.storageRpc) {
      ws.close(1011, "Storage RPC unavailable");
      return;
    }
    const authTimer = setTimeout(
      () => ws.close(1008, "Authentication timeout"),
      10_000,
    );
    authTimer.unref();
    ws.once("message", (raw) => {
      void handleStorageMessage(raw, ws, deps)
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
 * Attaches realtime, storage RPC, and proxy-stream WebSocket endpoints.
 * 실시간·저장소 RPC·프록시 스트림 웹소켓 엔드포인트를 연결한다.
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
  attachStorageRpcServer(storageRpcWsServer, deps);
  wsServer.on(
    "connection",
    (ws: WebSocket, _req: IncomingMessage, jobId?: string) => {
      attachProxyConnection(ws, jobId, deps);
    },
  );
}
