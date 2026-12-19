import { existsSync, mkdirSync } from "node:fs";
import * as path from "node:path";
import { StorageDriverRegistry } from "../../../../shared/storage/src/driverSpi.ts";
import { postgresDriver } from "../../../../drivers/postgres/driver.ts";
import type { LegacyObject } from "../serverTypes.ts";
import type {
  SqlCommit,
  SqlCommitResult,
} from "../../../../shared/protocol/src/sqlCommit.ts";
import type { BackendApiRouter } from "../../../api/router.ts";
import { createStorageRouter } from "../api/storageRouter.ts";
import { createStorageMutationObserver } from "../storage/mutationObserver.ts";
import { createBulkRestoreMutations } from "../sync/bulkRestoreMutations.ts";
import {
  createStorageRuntime,
  type StorageRuntime,
} from "../storage/storageRuntime.ts";
import { AssetStorageManager, keyToHex } from "../storage/assetStorage.ts";
import {
  createAssetCatalogService,
  type AssetCatalogService,
} from "../storage/assetCatalogService.ts";
import {
  createBackupRuntime,
  type BackupRuntimeService,
} from "../storage/backupRuntime.ts";
import {
  createStorageSyncService,
  type StorageSyncService,
} from "../sync/storageSyncService.ts";
import {
  createLocalBackupService,
  type LocalBackupService,
} from "../backup/localBackupService.ts";
import {
  createCharxExportService,
  type CharxExportService,
} from "../backup/charxExportService.ts";
import {
  createProxyService,
  type ProxyService,
} from "../proxy/proxyService.ts";
import { createAuthService, type AuthService } from "../auth/authService.ts";
import {
  createRealtimeEventHub,
  normalizeClientId,
  type RealtimeEventHub,
} from "../http/realtimeEvents.ts";
import { createPushNotificationManager } from "../http/pushNotifications.ts";
import { createHonoAuthMiddleware } from "../http/honoAuth.ts";
import {
  createHonoRateLimiter,
  type HonoRateLimitOptions,
} from "../http/honoRateLimit.ts";
import { createModelJobManager } from "../executors/modelJobs.ts";
import { createNodeChatExecutor } from "../executors/chatExecutor.ts";
import { createNodeProviderExecutor } from "../executors/providerExecutor.ts";
import { createHypaMemoryExecutor } from "../executors/hypaMemoryExecutor.ts";
import {
  createIllustrationStorageView,
  createNodeIllustrationExecutor,
} from "../executors/illustrationExecutor.ts";
import { createIllustrationImages } from "../executors/illustrationImages.ts";
import {
  configureVectorIndexPersistence,
  flushVectorIndexPersistence,
} from "../util/vectorIndex.ts";
import { normalizePrefetchConcurrency } from "../util/bulkReadPrefetch.ts";
import { isHexAssetPath } from "../http/headerValues.ts";
import type { MiddlewareHandler } from "hono";

/** Everything the HTTP app and process lifecycle need. HTTP 앱과 프로세스 생명주기에 필요한 모든 것입니다. */
export interface NodeServices {
  readonly savePath: string;
  readonly storage: StorageRuntime;
  readonly auth: AuthService;
  readonly assetStorage: AssetStorageManager;
  readonly assetCatalog: AssetCatalogService;
  readonly backup: BackupRuntimeService;
  readonly storageSync: StorageSyncService;
  readonly localBackup: LocalBackupService;
  readonly proxy: ProxyService;
  readonly charx: CharxExportService;
  readonly realtime: RealtimeEventHub;
  readonly push: ReturnType<typeof createPushNotificationManager>;
  readonly modelJobs: ReturnType<typeof createModelJobManager>;
  readonly chatExecutor: ReturnType<typeof createNodeChatExecutor>;
  readonly providerExecutor: ReturnType<typeof createNodeProviderExecutor>;
  readonly hypaMemoryExecutor: ReturnType<typeof createHypaMemoryExecutor>;
  readonly illustrationExecutor: ReturnType<
    typeof createNodeIllustrationExecutor
  >;
  readonly requireAuth: MiddlewareHandler;
  readonly requireProxyAuth: MiddlewareHandler;
  readonly authenticatedLimiter: MiddlewareHandler;
  readonly authLimiter: MiddlewareHandler;
  readonly loginLimiter: MiddlewareHandler;
  readonly publicLimiter: MiddlewareHandler;
  readonly storageRpcFetch: (request: Request) => Promise<Response>;
  readonly dispatchStorageRpc: BackendApiRouter["dispatchRpc"];
  readonly bulk: {
    writeContentType: string;
    readPrefetchConcurrency: number;
    maxNameBytes: number;
    maxChunkBytes: number;
    maxFiles: number;
    maxOpenFiles: number;
    s3BulkUploadConcurrency: number;
    createProtocolError: (message: string) => Error;
    isHexPath: (value: unknown) => boolean;
    keyToHex: (value: string) => string;
  };
  readonly oauthData: {
    client_id: string;
    client_secret: string;
    config: import("openid-client").Configuration | null;
    code_verifier: string;
  };
  commitFromServer(commit: SqlCommit): Promise<SqlCommitResult>;
  reconcileLocalBackupRestoreState(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Builds one Hono rate limiter from the shared options shape.
 * 공유 옵션 형태로 Hono 속도 제한기 하나를 만듭니다.
 *
 * @param options - Rate-limit window and response options. 속도 제한 창과
 *   응답 옵션입니다.
 * @returns Hono middleware. Hono 미들웨어입니다.
 */
function rateLimiter(options: HonoRateLimitOptions): MiddlewareHandler {
  return createHonoRateLimiter(options);
}

/**
 * Creates all long-lived services used by the Node server.
 * Node 서버가 사용하는 모든 장기 서비스를 만듭니다.
 *
 * @returns Service container. 서비스 컨테이너입니다.
 */
export async function createNodeServices(): Promise<NodeServices> {
  const savePath = process.env.RISU_SAVE_PATH
    ? path.resolve(process.env.RISU_SAVE_PATH)
    : path.join(process.cwd(), "save");
  if (!existsSync(savePath)) mkdirSync(savePath);

  const storage = await createStorageRuntime(savePath);
  const auth = createAuthService(savePath);
  const assetStorage = new AssetStorageManager(savePath);
  const assetCatalog = createAssetCatalogService(storage, assetStorage);
  const realtime = createRealtimeEventHub();
  const push = createPushNotificationManager({
    saveDir: savePath,
    logger: console,
  });
  const modelJobs = createModelJobManager({
    saveDir: savePath,
    logger: console,
    onEvent: (phase, job: LegacyObject, context) => {
      realtime.broadcast("model-job", {
        phase,
        job,
        sourceClientId: normalizeClientId(context?.sourceClientId),
      });
      if (phase === "terminal" && job?.status === "done") {
        void push.notifyChatResponse({
          title: "RisuAI",
          body: "Response ready",
          chatId: job.chatId,
          generationId: job.generationId,
        });
      }
    },
  });

  const backup = createBackupRuntime(savePath, storage);
  const databaseMutations = createBulkRestoreMutations((event) =>
    realtime.broadcast("database-change", event),
  );
  const storageObserver = createStorageMutationObserver({
    broadcast: (event) => realtime.broadcast("database-change", event),
    mirrorCommit: (commit) => {
      void backup.awaitBackgroundMirror(() =>
        backup.mirrorCommitToBackup(commit),
      );
    },
  });
  const storageSync = createStorageSyncService(
    savePath,
    storage,
    assetStorage,
    databaseMutations,
  );
  const localBackup = createLocalBackupService({
    savePath,
    storageRuntime: storage,
    assetStorageManager: assetStorage,
    assetCatalog,
    finalizeGate: storageSync.finalizeGate,
    realtime,
  });
  const proxy = createProxyService({
    savePath,
    authCodePath: auth.authCodePath,
  });
  const charx = createCharxExportService(assetStorage);

  const chatExecutor = createNodeChatExecutor();
  const providerExecutor = createNodeProviderExecutor();
  const hypaMemoryExecutor = createHypaMemoryExecutor();
  const illustrationImages = createIllustrationImages(
    () => assetStorage.getStorage(),
    assetCatalog.upsertEntries,
    assetCatalog.removeKeys,
  );
  const commitFromServer = async (
    commit: SqlCommit,
  ): Promise<SqlCommitResult> => {
    const result = await storage.getStorage().commit(commit);
    storageObserver.notifyCommit(commit, result.revision, null);
    return result;
  };
  const illustrationExecutor = createNodeIllustrationExecutor({
    onProgress: (target) => realtime.broadcast("illustration-progress", target),
    getStorage: () => createIllustrationStorageView(storage.getStorage()),
    commit: commitFromServer,
    imageRuntime: illustrationImages.runtime,
    storeImage: illustrationImages.storeImage,
    removeImage: illustrationImages.removeImage,
  });

  configureVectorIndexPersistence(path.join(savePath, "__vector_indexes"));

  const storageRpcRegistry = new StorageDriverRegistry();
  storageRpcRegistry.register(postgresDriver);
  // Protect the shared server storage pool from remote client `root.close` RPCs.
  // 원격 클라이언트의 `root.close` RPC가 공유 서버 저장소 풀을 닫지 못하도록 보호합니다.
  const getRpcStorage = () => {
    const active = storage.getStorage();
    return new Proxy(active, {
      get(target, prop, receiver) {
        if (prop === "close") return async () => {};
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };
  const storageRpcRouter = createStorageRouter({
    drivers: storageRpcRegistry,
    getStorage: getRpcStorage,
    setStorage: async (nextStorage) => storage.setStorage(nextStorage),
    onStorageRpc: (invocation) => storageObserver.onStorageRpc(invocation),
  });

  let largeJsonTail: Promise<void> = Promise.resolve();
  const serializeStorageRpc = async <T>(fn: () => Promise<T>): Promise<T> => {
    const previous = largeJsonTail;
    let release: () => void = () => {};
    largeJsonTail = new Promise((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  };
  const storageRpcFetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (
      request.method !== "POST" ||
      (url.pathname !== "/api/v1/storage/rpc" &&
        url.pathname !== "/api/v1/storage/rpc/batch")
    ) {
      return await storageRpcRouter.fetch(request);
    }
    return serializeStorageRpc(() => storageRpcRouter.fetch(request));
  };
  const dispatchStorageRpc: BackendApiRouter["dispatchRpc"] = (call) =>
    serializeStorageRpc(() => storageRpcRouter.dispatchRpc(call));

  const requireAuth = createHonoAuthMiddleware((request) =>
    auth.evaluateRequest(request),
  );
  const requireProxyAuth = createHonoAuthMiddleware((request) =>
    auth.evaluateProxyRequest(request),
  );
  const authenticatedLimiter = rateLimiter({
    windowMs: 60 * 1000,
    max: 20000,
    message: { error: "Too many requests. Please retry shortly." },
  });
  const authLimiter = rateLimiter({
    windowMs: 60 * 1000,
    max: 20000,
    message: { error: "Too many requests. Please retry shortly." },
  });
  const loginLimiter = rateLimiter({
    windowMs: 30 * 1000,
    max: 10,
    message: { error: "Too many attempts. Please wait and try again later." },
  });
  const publicLimiter = rateLimiter({
    windowMs: 60 * 1000,
    max: 3000,
    message: { error: "Too many requests. Please retry shortly." },
    skip: ({ method, path: requestPath }) =>
      (method !== "GET" && method !== "HEAD") ||
      (requestPath ?? "").startsWith("/api/") ||
      (requestPath ?? "").startsWith("/proxy") ||
      (requestPath ?? "").startsWith("/v1/"),
  });

  const maxOpenFiles = Math.max(
    1,
    Number.parseInt(process.env.RISUAI_RESTORE_MAX_OPEN_FILES || "64", 10) ||
      64,
  );
  const bulk = {
    writeContentType: "application/x-risu-bulk",
    readPrefetchConcurrency: normalizePrefetchConcurrency(
      process.env.RISUAI_BULK_READ_PREFETCH_CONCURRENCY,
    ),
    maxNameBytes: 64 * 1024,
    maxChunkBytes: 8 * 1024 * 1024,
    maxFiles: 10000,
    maxOpenFiles,
    s3BulkUploadConcurrency: Math.min(
      maxOpenFiles,
      Math.max(
        1,
        Number.parseInt(
          process.env.RISUAI_S3_BULK_UPLOAD_CONCURRENCY || "12",
          10,
        ) || 12,
      ),
    ),
    createProtocolError: (message: string) => {
      const error = new Error(message) as Error & { statusCode: number };
      error.statusCode = 400;
      return error;
    },
    isHexPath: isHexAssetPath,
    keyToHex,
  };

  const oauthData: NodeServices["oauthData"] = {
    client_id: "",
    client_secret: "",
    config: null,
    code_verifier: "",
  };

  return {
    savePath,
    storage,
    auth,
    assetStorage,
    assetCatalog,
    backup,
    storageSync,
    localBackup,
    proxy,
    charx,
    realtime,
    push,
    modelJobs,
    chatExecutor,
    providerExecutor,
    hypaMemoryExecutor,
    illustrationExecutor,
    requireAuth,
    requireProxyAuth,
    authenticatedLimiter,
    authLimiter,
    loginLimiter,
    publicLimiter,
    storageRpcFetch,
    dispatchStorageRpc,
    bulk,
    oauthData,
    commitFromServer,
    reconcileLocalBackupRestoreState: async () => {
      if (storage.isAssetStorageInitialized() && storage.isReady()) {
        await storage.getStorage().restore.abort();
      }
    },
    close: async () => {
      await flushVectorIndexPersistence();
      await backup.close();
      const storageHandle = storage.getStorage();
      if (typeof storageHandle.close === "function") {
        await storageHandle.close();
      }
    },
  };
}
