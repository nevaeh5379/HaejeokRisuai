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
configureServerLogging();

const SWALLOWED_SOCKET_ERROR_CODES = new Set([
  "EPIPE",
  "ECONNRESET",
  "ECONNABORTED",
]);

function errorCode(error: unknown): string {
  if (error instanceof Error && "code" in error) {
    return String(error.code);
  }
  return "";
}

function isSwallowedSocketError(error: unknown): boolean {
  return SWALLOWED_SOCKET_ERROR_CODES.has(errorCode(error));
}

process.on("uncaughtException", (error: NodeJS.ErrnoException) => {
  if (isSwallowedSocketError(error)) {
    console.warn(
      "[Server] Swallowed socket error:",
      error.code,
      error.message,
    );
    return;
  }
  console.error("[Server] Uncaught exception:", error);
});
process.on("unhandledRejection", (error: unknown) => {
  if (isSwallowedSocketError(error)) {
    console.warn(
      "[Server] Swallowed socket rejection:",
      errorCode(error),
      toServerError(error).message,
    );
    return;
  }
  console.error("[Server] Unhandled rejection:", error);
});

let activeHttpServer: ServerType | null = null;
let shutdownInProgress = false;

/** Loads the optional TLS key pair. */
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

/** Starts the Hono Node server and resolves once it is listening. */
function listen(
  options: Parameters<typeof serve>[0],
  onCreated?: (server: ServerType) => void,
): Promise<ServerType> {
  return new Promise((resolve, reject) => {
    const server = serve(options, () => {
      server.off("error", onError);
      resolve(server);
    });
    const onError = (error: Error) => {
      server.off("error", onError);
      reject(error);
    };
    server.once("error", onError);
    activeHttpServer = server;
    onCreated?.(server);
  });
}

async function initializeSqlStorage(services: NodeServices): Promise<void> {
  try {
    await services.storage.initialize();
  } catch (error) {
    console.error(
      "[Server startup] SQL storage is unavailable; continuing in recovery mode:",
      sanitizeSensitiveText(toServerError(error).message),
    );
  }
}

async function runStorageStartupStages(
  services: NodeServices,
  heartbeatMs: number,
): Promise<void> {
  await runStartupStage(
    {
      scope: "Server startup",
      operation: "Step 1/3 initialize asset storage",
      heartbeatMs,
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
      heartbeatMs,
    },
    async () => {
      await services.storage.persistBootstrapConfiguration();
      await services.backup.loadFromConfig();
    },
  );
}

function serverCreatedHandler(services: NodeServices) {
  return (server: ServerType) => {
    if ("requestTimeout" in server) server.requestTimeout = 0;
    attachWebSocketServer(server, {
      auth: services.auth,
      proxy: services.proxy,
      realtime: services.realtime,
      createStorageTrpcContext: services.createStorageTrpcContext,
    });
  };
}

function safeListenHost(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function safeFormattedHost(value: unknown): string {
  return typeof value === "string" && value ? value : "localhost";
}

async function closePush(push: { close(): unknown }): Promise<void> {
  await push.close();
}

async function startListener(
  services: NodeServices,
  heartbeatMs: number,
): Promise<void> {
  const port = process.env.PORT ? Number(process.env.PORT) : 6001;
  const listenHost = safeListenHost(resolveListenHost());
  const httpsOptions = await getHttpsOptions();
  const app = createNodeServerApp(createNodeAppOptions(services));
  const serverOptions = {
    fetch: app.fetch,
    port,
    hostname: listenHost ?? undefined,
  };
  await runStartupStage(
    {
      scope: "Server startup",
      operation: `Step 3/3 listen for ${httpsOptions ? "HTTPS" : "HTTP"} requests`,
      detail: listenHost
        ? `host=${listenHost}; port=${port}`
        : `port=${port}`,
      timeoutMs: 30000,
      heartbeatMs,
    },
    () => {
      const onCreated = serverCreatedHandler(services);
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
  logListening(httpsOptions, port, listenHost);
}

function logListening(
  httpsOptions: https.ServerOptions | null,
  port: number,
  listenHost: string | null,
): void {
  const scheme = httpsOptions ? "https" : "http";
  console.log(`[Server] ${scheme.toUpperCase()} server is running.`);
  console.log(
    `[Server] ${scheme}://${safeFormattedHost(formatListenHost(listenHost))}:${port}/`,
  );
}

/** Initializes storage and starts the HTTP(S) listener. */
async function startServer(services: NodeServices): Promise<void> {
  try {
    const startupSettings = readStorageStartupSettings();
    await initializeSqlStorage(services);
    await runStorageStartupStages(services, startupSettings.heartbeatMs);
    await startListener(services, startupSettings.heartbeatMs);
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

/** Stops the listener and releases storage resources. */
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
  forceExitTimer.unref();

  try {
    const server = activeHttpServer;
    if (server?.listening) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    await services.modelJobs.close();
    await closePush(services.push);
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
