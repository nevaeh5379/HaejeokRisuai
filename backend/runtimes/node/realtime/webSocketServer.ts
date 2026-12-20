import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import type {
  BackendApiRouter,
  StorageRpcDispatchResult,
} from "../../../api/router.ts";
import type { AuthService } from "../auth/authService.ts";
import type { RealtimeEventHub } from "../http/realtimeEvents.ts";
import type { ProxyService } from "../proxy/proxyService.ts";

const STORAGE_RPC_WS_MAX_PAYLOAD = 128 * 1024 * 1024;
const STORAGE_RPC_WS_MAX_BATCH = 256;

/** Dependencies for WebSocket upgrade handling. 웹소켓 업그레이드 처리의 의존성입니다. */
export interface WebSocketServerDependencies {
  auth: AuthService;
  proxy: ProxyService;
  realtime: RealtimeEventHub;
  /** Optional direct storage RPC dispatcher for `/api/v1/storage/ws`. `/api/v1/storage/ws`용 선택적 직접 저장소 RPC 디스패처입니다. */
  storageRpc?: BackendApiRouter["dispatchRpc"];
}

/**
 * Attaches realtime, storage RPC, and proxy-stream WebSocket endpoints to the HTTP server.
 * HTTP 서버에 실시간·저장소 RPC·프록시 스트림 웹소켓 엔드포인트를 연결합니다.
 *
 * @param server - Node HTTP/HTTPS server. Node HTTP/HTTPS 서버입니다.
 * @param deps - Auth, proxy jobs, realtime hub, and optional storage RPC dispatcher. 인증·프록시 작업·실시간
 *   허브 및 선택적 저장소 RPC 디스패처입니다.
 */
export function attachWebSocketServer(
  server: Server,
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
    async (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      try {
        const reqUrl = new URL(
          req.url ?? "/",
          `http://${req.headers.host ?? "localhost"}`,
        );
        const auth =
          reqUrl.searchParams.get("risu-auth") || req.headers["risu-auth"];
        const authHeaders = new Headers();
        if (Array.isArray(auth)) {
          if (auth[0]) authHeaders.set("risu-auth", auth[0]);
        } else if (auth) {
          authHeaders.set("risu-auth", auth);
        }

        if (reqUrl.pathname === "/api/realtime/ws") {
          realtimeWsServer.handleUpgrade(req, socket, head, (ws) => {
            realtimeWsServer.emit("connection", ws, req);
          });
          return;
        }

        if (reqUrl.pathname === "/api/v1/storage/ws") {
          if (!deps.storageRpc) {
            socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
            socket.destroy();
            return;
          }
          storageRpcWsServer.handleUpgrade(req, socket, head, (ws) => {
            storageRpcWsServer.emit("connection", ws, req);
          });
          return;
        }

        if (
          !reqUrl.pathname.startsWith("/proxy-stream-jobs/") ||
          !reqUrl.pathname.endsWith("/ws")
        ) {
          socket.destroy();
          return;
        }

        if (!(await deps.auth.isAuthorizedHeaders(authHeaders))) {
          socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
          socket.destroy();
          return;
        }

        const pathParts = reqUrl.pathname.split("/").filter(Boolean);
        const jobId = pathParts.length >= 3 ? pathParts[1] : "";
        const job = deps.proxy.jobs.get(jobId);
        if (!job) {
          socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
          socket.destroy();
          return;
        }

        wsServer.handleUpgrade(req, socket, head, (ws) => {
          wsServer.emit("connection", ws, req, jobId);
        });
      } catch {
        socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
        socket.destroy();
      }
    },
  );

  realtimeWsServer.on("connection", (ws: WebSocket) => {
    const authTimer = setTimeout(
      () => ws.close(1008, "Authentication timeout"),
      10_000,
    );
    authTimer.unref?.();
    ws.once("message", async (raw) => {
      try {
        const message = JSON.parse(raw.toString());
        if (message?.type !== "authenticate") {
          throw new Error("Authentication required");
        }
        const headers = new Headers();
        if (
          Array.isArray(message.auth) &&
          typeof message.auth[0] === "string"
        ) {
          headers.set("risu-auth", message.auth[0]);
        } else if (typeof message.auth === "string") {
          headers.set("risu-auth", message.auth);
        }
        if (!(await deps.auth.isAuthorizedHeaders(headers))) {
          ws.close(1008, "Unauthorized");
          return;
        }
        clearTimeout(authTimer);
        deps.realtime.connectWebSocket(ws, {
          clientId: message.clientId,
          lastEventId: message.lastEventId,
        });
      } catch {
        clearTimeout(authTimer);
        ws.close(1008, "Invalid authentication message");
      }
    });
    ws.once("close", () => clearTimeout(authTimer));
  });

  storageRpcWsServer.on("connection", (ws: WebSocket) => {
    const dispatchRpc = deps.storageRpc;
    if (!dispatchRpc) {
      ws.close(1011, "Storage RPC unavailable");
      return;
    }

    const authTimer = setTimeout(
      () => ws.close(1008, "Authentication timeout"),
      10_000,
    );
    authTimer.unref?.();

    const safeSend = (payload: unknown): void => {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify(payload));
      }
    };

    ws.once("message", async (raw) => {
      try {
        const message = JSON.parse(raw.toString()) as {
          type?: unknown;
          auth?: unknown;
          clientId?: unknown;
        };
        if (message?.type !== "authenticate") {
          throw new Error("Authentication required");
        }
        const headers = new Headers();
        if (
          Array.isArray(message.auth) &&
          typeof message.auth[0] === "string"
        ) {
          headers.set("risu-auth", message.auth[0]);
        } else if (typeof message.auth === "string") {
          headers.set("risu-auth", message.auth);
        }
        if (!(await deps.auth.isAuthorizedHeaders(headers))) {
          ws.close(1008, "Unauthorized");
          return;
        }
        clearTimeout(authTimer);
        const sourceClientId =
          typeof message.clientId === "string" && message.clientId.length > 0
            ? message.clientId
            : null;
        safeSend({ type: "authenticated" });

        ws.on("message", async (frameRaw) => {
          let frame: {
            type?: unknown;
            id?: unknown;
            domain?: unknown;
            method?: unknown;
            args?: unknown;
            calls?: unknown;
            ts?: unknown;
          };
          try {
            frame = JSON.parse(frameRaw.toString());
          } catch {
            return;
          }

          if (frame?.type === "ping") {
            safeSend({ type: "pong", ts: frame.ts ?? Date.now() });
            return;
          }

          if (typeof frame?.id !== "number" || !Number.isSafeInteger(frame.id)) {
            return;
          }

          if (frame.type === "rpc") {
            const outcome = await dispatchRpc({
              domain: typeof frame.domain === "string" ? frame.domain : undefined,
              method: typeof frame.method === "string" ? frame.method : undefined,
              args: Array.isArray(frame.args) ? frame.args : [],
              sourceClientId,
            });
            if (outcome.ok) {
              safeSend({ type: "rpc_result", id: frame.id, ok: true, ...outcome.body });
            } else {
              safeSend({
                type: "rpc_result",
                id: frame.id,
                ok: false,
                error: outcome.error,
                code: outcome.code,
                status: outcome.status,
              });
            }
            return;
          }

          if (frame.type === "rpc_batch") {
            if (!Array.isArray(frame.calls)) {
              safeSend({
                type: "rpc_batch_result",
                id: frame.id,
                ok: false,
                error: "calls array is required",
                status: 400,
              });
              return;
            }
            if (frame.calls.length > STORAGE_RPC_WS_MAX_BATCH) {
              safeSend({
                type: "rpc_batch_result",
                id: frame.id,
                ok: false,
                error: `Batch size ${frame.calls.length} exceeds limit of ${STORAGE_RPC_WS_MAX_BATCH}`,
                status: 400,
              });
              return;
            }
            const results: Array<
              | ({ ok: true } & Extract<
                  StorageRpcDispatchResult,
                  { ok: true }
                >["body"])
              | { ok: false; error: string; code: string; status: number }
            > = [];
            for (const entry of frame.calls) {
              const call =
                entry && typeof entry === "object"
                  ? (entry as { domain?: unknown; method?: unknown; args?: unknown })
                  : {};
              const outcome = await dispatchRpc({
                domain: typeof call.domain === "string" ? call.domain : undefined,
                method: typeof call.method === "string" ? call.method : undefined,
                args: Array.isArray(call.args) ? call.args : [],
                sourceClientId,
              });
              if (outcome.ok) {
                results.push({ ok: true, ...outcome.body });
              } else {
                results.push({
                  ok: false,
                  error: outcome.error,
                  code: outcome.code,
                  status: outcome.status,
                });
              }
            }
            safeSend({
              type: "rpc_batch_result",
              id: frame.id,
              ok: true,
              results,
            });
          }
        });
      } catch {
        clearTimeout(authTimer);
        ws.close(1008, "Invalid authentication message");
      }
    });

    ws.once("close", () => clearTimeout(authTimer));
  });

  wsServer.on(
    "connection",
    (ws: WebSocket, _req: IncomingMessage, jobId?: string) => {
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
        if (ws.readyState !== ws.OPEN) return;
        ws.send(JSON.stringify({ type: "ping", ts: Date.now() }));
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
    },
  );
}
