import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import type { AuthService } from "../auth/authService.ts";
import type { RealtimeEventHub } from "../http/realtimeEvents.ts";
import type { ProxyService } from "../proxy/proxyService.ts";

/** Dependencies for WebSocket upgrade handling. 웹소켓 업그레이드 처리의 의존성입니다. */
export interface WebSocketServerDependencies {
  auth: AuthService;
  proxy: ProxyService;
  realtime: RealtimeEventHub;
}

/**
 * Attaches realtime and proxy-stream WebSocket endpoints to the HTTP server.
 * HTTP 서버에 실시간·프록시 스트림 웹소켓 엔드포인트를 연결합니다.
 *
 * @param server - Node HTTP/HTTPS server. Node HTTP/HTTPS 서버입니다.
 * @param deps - Auth, proxy jobs, and realtime hub. 인증·프록시 작업·실시간
 *   허브입니다.
 */
export function attachWebSocketServer(
  server: Server,
  deps: WebSocketServerDependencies,
): void {
  const wsServer = new WebSocketServer({ noServer: true });
  const realtimeWsServer = new WebSocketServer({ noServer: true });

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
