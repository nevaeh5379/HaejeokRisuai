import * as fs from "node:fs/promises";
import * as http from "node:http";
import * as https from "node:https";
import * as path from "node:path";
import { serve, type ServerType } from "@hono/node-server";
import { createNodeServerApp } from "./http/app.ts";
import { formatListenHost, resolveListenHost } from "./http/listenAddress.ts";
import {
  readStorageStartupSettings,
  runStartupStage,
  sanitizeSensitiveText,
} from "./http/startupDiagnostics.ts";
import { toServerError } from "./http/serverError.ts";
import { attachWebSocketServer } from "./realtime/webSocketServer.ts";
import { startProxyStreamJobGc } from "./proxy/proxyService.ts";
import { createNodeAppOptions } from "./runtime/appOptions.ts";
import { createNodeServices, type NodeServices } from "./runtime/services.ts";
import { configureServerLogging } from "./logging/logtape.ts";

// Configure logging before services or drivers create their loggers.
// 서비스나 드라이버가 로거를 만들기 전에 로깅을 설정합니다.
configureServerLogging();

process.on("uncaughtException", (error: NodeJS.ErrnoException) => {
  if (
    error?.code === "EPIPE" ||
    error?.code === "ECONNRESET" ||
    error?.code === "ECONNABORTED"
  ) {
    console.warn("[Server] Swallowed socket error:", error.code, error.message);
    return;
  }
  console.error("[Server] Uncaught exception:", error);
});
process.on("unhandledRejection", (error?: any) => {
  if (
    error?.code === "EPIPE" ||
    error?.code === "ECONNRESET" ||
    error?.code === "ECONNABORTED"
  ) {
    console.warn(
      "[Server] Swallowed socket rejection:",
      error.code,
      error.message,
    );
    return;
  }
  console.error("[Server] Unhandled rejection:", error);
});

let activeHttpServer: ServerType | null = null;
let shutdownInProgress = false;

/**
 * Loads the optional TLS key pair.
 * 선택적 TLS 키 쌍을 읽습니다.
 *
 * @returns HTTPS options, or null when the files are unavailable.
 *   HTTPS 옵션, 파일을 사용할 수 없으면 null입니다.
 */
async function getHttpsOptions(): Promise<https.ServerOptions | null> {
  const sslPath = path.join(import.meta.dirname, "ssl/certificate");
  const keyPath = path.join(sslPath, "server.key");
  const certPath = path.join(sslPath, "server.crt");
  try {
    const [key, cert] = await Promise.all([
      fs.readFile(keyPath),
      fs.readFile(certPath),
    ]);
    return { key, cert };
  } catch (error) {
    console.error("[Server] SSL setup errors:", toServerError(error).message);
    console.log("[Server] Start the server with HTTP instead of HTTPS...");
    return null;
  }
}

/**
 * Starts the Hono Node server and resolves once it is listening.
 * Hono Node 서버를 시작하고 리스닝이 시작되면 완료합니다.
 *
 * @param options - Node adapter options. Node 어댑터 옵션입니다.
 * @param onCreated - Callback run before the server starts accepting
 *   connections. 서버가 연결을 받기 전에 실행되는 콜백입니다.
 * @returns The listening server. 리스닝 중인 서버입니다.
 */
function listen(
  options: Parameters<typeof serve>[0],
  onCreated?: (server: ServerType) => void,
): Promise<ServerType> {
  return new Promise((resolve, reject) => {
    let server: ServerType;
    const cleanup = () => server.off("error", onError);
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    server = serve(options, () => {
      cleanup();
      resolve(server);
    });
    server.once("error", onError);
    activeHttpServer = server;
    onCreated?.(server);
  });
}

/**
 * Initializes storage and starts the HTTP(S) listener.
 * 저장소를 초기화하고 HTTP(S) 리스너를 시작합니다.
 *
 * @param services - Long-lived services. 장기 서비스입니다.
 */
async function startServer(services: NodeServices): Promise<void> {
  try {
    const startupSettings = readStorageStartupSettings();
    try {
      await services.storage.initialize();
    } catch (error) {
      console.error(
        "[Server startup] SQL storage is unavailable; continuing in recovery mode:",
        sanitizeSensitiveText(toServerError(error).message),
      );
    }

    await runStartupStage(
      {
        scope: "Server startup",
        operation: "Step 1/3 initialize asset storage",
        heartbeatMs: startupSettings.heartbeatMs,
      },
      async () => {
        await services.assetStorage.init();
        services.storage.markAssetStorageInitialized();
        await services.reconcileLocalBackupRestoreState();
      },
    );

    await runStartupStage(
      {
        scope: "Server startup",
        operation: "Step 2/3 persist bootstrap configuration",
        heartbeatMs: startupSettings.heartbeatMs,
      },
      async () => {
        await services.storage.persistBootstrapConfiguration();
        await services.backup.loadFromConfig();
      },
    );

    const port = process.env.PORT ? Number(process.env.PORT) : 6001;
    const listenHost = resolveListenHost();
    const httpsOptions = await getHttpsOptions();
    const app = createNodeServerApp(createNodeAppOptions(services));
    const serverOptions = {
      fetch: app.fetch,
      port,
      hostname: listenHost ?? undefined,
    } as const;

    await runStartupStage(
      {
        scope: "Server startup",
        operation: `Step 3/3 listen for ${httpsOptions ? "HTTPS" : "HTTP"} requests`,
        detail: listenHost
          ? `host=${listenHost}; port=${port}`
          : `port=${port}`,
        timeoutMs: 30000,
        heartbeatMs: startupSettings.heartbeatMs,
      },
      () => {
        const onCreated = (server: ServerType) => {
          if ("requestTimeout" in server) server.requestTimeout = 0;
          attachWebSocketServer(server as http.Server, {
            auth: services.auth,
            proxy: services.proxy,
            realtime: services.realtime,
            storageRpc: services.dispatchStorageRpc,
          });
        };
        return httpsOptions
          ? listen(
              {
                ...serverOptions,
                createServer: https.createServer,
                serverOptions: httpsOptions,
              },
              onCreated,
            )
          : listen(
              { ...serverOptions, createServer: http.createServer },
              onCreated,
            );
      },
    );

    startProxyStreamJobGc(services.proxy);

    console.log(
      `[Server] ${httpsOptions ? "HTTPS" : "HTTP"} server is running.`,
    );
    console.log(
      `[Server] ${httpsOptions ? "https" : "http"}://${formatListenHost(listenHost)}:${port}/`,
    );
    if (!services.storage.isReady()) {
      console.warn(
        `[Server startup] Recovery mode is active (${services.storage.getRuntimeResponse().status}). ` +
          "Application data APIs are locked until SQL storage is ready.",
      );
    }
  } catch (error) {
    console.error(
      `[Server startup] Fatal startup failure: ` +
        `${sanitizeSensitiveText(toServerError(error).name)}: ` +
        `${sanitizeSensitiveText(toServerError(error).message)}`,
    );
    process.exit(1);
  }
}

/**
 * Stops the listener and releases storage resources.
 * 리스너를 중지하고 저장소 자원을 해제합니다.
 *
 * @param services - Long-lived services. 장기 서비스입니다.
 * @param signal - Signal that requested shutdown. 종료를 요청한 시그널입니다.
 */
async function shutdownServer(
  services: NodeServices,
  signal: NodeJS.Signals,
): Promise<void> {
  if (shutdownInProgress) {
    console.warn(
      `[Server shutdown] Received ${signal} while shutdown is already in progress.`,
    );
    return;
  }
  shutdownInProgress = true;
  console.warn(
    `[Server shutdown] Received ${signal}; stopping HTTP and storage resources.`,
  );
  const forceExitTimer = setTimeout(() => {
    console.error(
      "[Server shutdown] Graceful shutdown exceeded 10s; forcing process exit.",
    );
    process.exit(1);
  }, 10000);
  forceExitTimer.unref?.();

  try {
    const server = activeHttpServer;
    if (server?.listening) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    await services.modelJobs.close();
    await services.push.close();
    await services.close();
    clearTimeout(forceExitTimer);
    console.log(
      `[Server shutdown] Graceful shutdown after ${signal} completed.`,
    );
    process.exit(0);
  } catch (error) {
    clearTimeout(forceExitTimer);
    console.error(
      `[Server shutdown] Shutdown after ${signal} failed: ` +
        `${sanitizeSensitiveText(toServerError(error).name)}: ` +
        `${sanitizeSensitiveText(toServerError(error).message)}`,
    );
    process.exit(1);
  }
}

const services = await createNodeServices();
process.once("SIGTERM", () => void shutdownServer(services, "SIGTERM"));
process.once("SIGINT", () => void shutdownServer(services, "SIGINT"));
await startServer(services);
