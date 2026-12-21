import { existsSync, mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import * as path from "node:path";
import { StorageDriverRegistry } from "../../../../shared/storage/src/driverSpi.ts";
import { postgresDriver } from "../../../../drivers/postgres/driver.ts";
import type { AssetReadResult, LegacyObject } from "../serverTypes.ts";
import type {
  SqlCommit,
  SqlCommitResult,
} from "../../../../shared/protocol/src/sqlCommit.ts";
import { objectProperty } from "../../../../shared/protocol/objectProperty.ts";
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
import type { Hono, MiddlewareHandler } from "hono";
import { HttpStatusError } from "./protocolError.ts";

/** Push delivery surface the app options and lifecycle consume. 앱 옵션과 생명주기가 사용하는 푸시 전달 표면입니다. */
export interface PushService {
  notifyChatResponse(input: {
    title: string;
    body: string;
    chatId: string;
    generationId: string | null;
  }): Promise<unknown>;
  ensureVapidKeys(): Promise<{ publicKey: string }>;
  updateSubscription(body: unknown): LegacyObject;
  removeSubscription(body: unknown): LegacyObject;
  close(): Promise<void>;
}

/** Route-registration options shared by the node executors. 노드 실행기가 공유하는 라우트 등록 옵션입니다. */
export interface ExecutorRouteOptions {
  auth?: MiddlewareHandler;
  limiter?: MiddlewareHandler;
  getScope?: (request: Request) => Promise<string>;
}

/** Chat planning executor surface. 채팅 계획 실행기 표면입니다. */
export interface ChatExecutorService {
  registerRoutes(app: Hono, options?: ExecutorRouteOptions): void;
}

/** Provider executor surface. 프로바이더 실행기 표면입니다. */
export interface ProviderExecutorService {
  registerRoutes(app: Hono, options?: ExecutorRouteOptions): void;
}

/** Hypa memory executor surface. 하이파 메모리 실행기 표면입니다. */
export interface HypaMemoryExecutorService extends ChatExecutorService {
  getQueryCacheStats(scope: string): unknown;
  clearQueryCache(scope: string): unknown;
}

/** Illustration image asset contract. 삽화 이미지 자산 계약입니다. */
interface IllustrationAssets {
  read(key: string): Promise<Uint8Array>;
  write(key: string, data: Uint8Array): Promise<unknown>;
  remove(keys: string[]): Promise<unknown>;
}

/** Managed asset backend surface the illustration adapter needs. 삽화 어댑터가 필요한 관리형 자산 백엔드 표면입니다. */
interface ManagedAssetStorage {
  read(key: string): Promise<AssetReadResult>;
  write(key: string, content: Uint8Array): Promise<unknown>;
  remove(keys: string[]): Promise<unknown>;
}

/**
 * Reads one managed asset as bytes for the illustration image adapter.
 * 삽화 이미지 어댑터를 위해 관리형 자산 하나를 바이트로 읽습니다.
 *
 * @param storage - Managed asset backend. 관리형 자산 백엔드입니다.
 * @param key - Encoded asset key. 인코딩한 자산 키입니다.
 * @returns Asset bytes, or empty bytes when the asset does not exist.
 *   자산 바이트, 자산이 없으면 빈 바이트입니다.
 */
async function readIllustrationAssetBytes(
  storage: ManagedAssetStorage,
  key: string,
): Promise<Uint8Array> {
  const result = await storage.read(key);
  if (!result.exists) return new Uint8Array(0);
  if (result.buffer) return result.buffer;
  if (result.stream) {
    const chunks: Buffer[] = [];
    for await (const chunk of result.stream) {
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }
  if (result.filePath) return await readFile(result.filePath);
  throw new Error("Illustration asset has no readable content");
}

/**
 * Adapts a managed asset backend to the illustration image asset contract.
 * 관리형 자산 백엔드를 삽화 이미지 자산 계약에 맞춥니다.
 *
 * @param storage - Managed asset backend. 관리형 자산 백엔드입니다.
 * @returns Illustration asset handle. 삽화 자산 핸들입니다.
 */
function createIllustrationAssets(
  storage: ManagedAssetStorage,
): IllustrationAssets {
  return {
    read: (key) => readIllustrationAssetBytes(storage, key),
    write: (key, data) => storage.write(key, data),
    remove: (keys) => storage.remove(keys),
  };
}

/** Typed pass-through bridging legacy factories that still report `any`. 레거시 팩터리의 `any`를 잇는 타입 투영입니다. */
function asService<T>(value: T): T {
  return value;
}

/** Bridges the untyped prefetch helper into the numeric bulk setting. 타입 없는 프리페치 도우미의 수치를 잇습니다. */
function asNumber(value: number): number {
  return Number(value);
}

/** Binds one proxied storage method to its receiver. 프록시된 저장소 메서드 하나를 수신자에 바인딩합니다. */
function bindProxyMethod(target: object, value: unknown): unknown {
  if (typeof value !== "function") return value;
  const bound: unknown = Reflect.apply(Function.prototype.bind, value, [
    target,
  ]);
  return bound;
}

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
  readonly push: PushService;
  readonly modelJobs: ReturnType<typeof createModelJobManager>;
  readonly chatExecutor: ChatExecutorService;
  readonly providerExecutor: ProviderExecutorService;
  readonly hypaMemoryExecutor: HypaMemoryExecutorService;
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

/** Resolves the save directory from the environment. 환경에서 저장 디렉터리를 결정합니다. */
function resolveSavePath(): string {
  const configured = process.env.RISU_SAVE_PATH;
  return configured ? path.resolve(configured) : path.join(process.cwd(), "save");
}

/** Wires model-job events into realtime broadcast and push delivery. 모델 잡 이벤트를 실시간 브로드캐스트와 푸시 전달에 연결합니다. */
function createModelJobs(
  savePath: string,
  realtime: RealtimeEventHub,
  push: PushService,
) {
  return createModelJobManager({
    saveDir: savePath,
    logger: console,
    onEvent: (phase, job, context) => {
      realtime.broadcast("model-job", {
        phase,
        job,
        sourceClientId: normalizeClientId(context.sourceClientId),
      });
      if (phase === "terminal" && job.status === "done") {
        void push.notifyChatResponse({
          title: "RisuAI",
          body: "Response ready",
          chatId: job.chatId,
          generationId: job.generationId,
        });
      }
    },
  });
}

/** Builds the auth middlewares and rate limiters. 인증 미들웨어와 속도 제한기를 만듭니다. */
function createHttpGuards(auth: AuthService) {
  const tooMany = { error: "Too many requests. Please retry shortly." };
  return {
    requireAuth: createHonoAuthMiddleware((request) =>
      auth.evaluateRequest(request),
    ),
    requireProxyAuth: createHonoAuthMiddleware((request) =>
      auth.evaluateProxyRequest(request),
    ),
    authenticatedLimiter: rateLimiter({
      windowMs: 60 * 1000,
      max: 20000,
      message: tooMany,
    }),
    authLimiter: rateLimiter({
      windowMs: 60 * 1000,
      max: 20000,
      message: tooMany,
    }),
    loginLimiter: rateLimiter({
      windowMs: 30 * 1000,
      max: 10,
      message: { error: "Too many attempts. Please wait and try again later." },
    }),
    publicLimiter: rateLimiter({
      windowMs: 60 * 1000,
      max: 3000,
      message: tooMany,
      skip: ({ method, path: requestPath }) =>
        (method !== "GET" && method !== "HEAD") ||
        (requestPath ?? "").startsWith("/api/") ||
        (requestPath ?? "").startsWith("/proxy") ||
        (requestPath ?? "").startsWith("/v1/"),
    }),
  };
}

/** Builds the executor services and the server commit hook. 실행기 서비스와 서버 커밋 훅을 만듭니다. */
function createExecutorServices(deps: {
  storage: StorageRuntime;
  storageObserver: ReturnType<typeof createStorageMutationObserver>;
  assetStorage: AssetStorageManager;
  assetCatalog: AssetCatalogService;
  realtime: RealtimeEventHub;
}) {
  const chatExecutor = asService<ChatExecutorService>(
    createNodeChatExecutor(),
  );
  const providerExecutor = asService<ProviderExecutorService>(
    createNodeProviderExecutor(),
  );
  const hypaMemoryExecutor = asService<HypaMemoryExecutorService>(
    createHypaMemoryExecutor(),
  );
  const illustrationImages = createIllustrationImages(
    () => createIllustrationAssets(deps.assetStorage.getStorage()),
    deps.assetCatalog.upsertEntries,
    deps.assetCatalog.removeKeys,
  );
  const commitFromServer = async (
    commit: SqlCommit,
  ): Promise<SqlCommitResult> => {
    const result = await deps.storage.getStorage().commit(commit);
    deps.storageObserver.notifyCommit(commit, result.revision, null);
    return result;
  };
  const illustrationExecutor = createNodeIllustrationExecutor({
    onProgress: (target) =>
      deps.realtime.broadcast("illustration-progress", target),
    getStorage: () => createIllustrationStorageView(deps.storage.getStorage()),
    commit: commitFromServer,
    imageRuntime: illustrationImages.runtime,
    storeImage: illustrationImages.storeImage,
    removeImage: illustrationImages.removeImage,
  });
  return {
    chatExecutor,
    providerExecutor,
    hypaMemoryExecutor,
    illustrationExecutor,
    commitFromServer,
  };
}

/** Builds the protected storage RPC router and its fetch hook. 보호된 저장소 RPC 라우터와 fetch 훅을 만듭니다. */
function createStorageRpcRouting(
  storage: StorageRuntime,
  storageObserver: ReturnType<typeof createStorageMutationObserver>,
) {
  const registry = new StorageDriverRegistry();
  registry.register(postgresDriver);
  // Protect the shared server storage pool from remote client `root.close` RPCs.
  // 원격 클라이언트의 `root.close` RPC가 공유 서버 저장소 풀을 닫지 못하도록 보호합니다.
  const getRpcStorage = () => {
    const active = storage.getStorage();
    return new Proxy(active, {
      get(target, prop) {
        if (prop === "close") return async () => {};
        const value: unknown =
          typeof prop === "string"
            ? objectProperty(target, prop)
            : Object.getOwnPropertyDescriptor(target, prop)?.value;
        return bindProxyMethod(target, value);
      },
    });
  };
  const router = createStorageRouter({
    drivers: registry,
    getStorage: getRpcStorage,
    setStorage: (nextStorage) => storage.setStorage(nextStorage),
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
    const isRpcPath =
      url.pathname === "/api/v1/storage/rpc" ||
      url.pathname === "/api/v1/storage/rpc/batch";
    if (request.method !== "POST" || !isRpcPath) {
      return await router.fetch(request);
    }
    return serializeStorageRpc(() => router.fetch(request));
  };
  const dispatchStorageRpc: BackendApiRouter["dispatchRpc"] = (call) =>
    serializeStorageRpc(() => router.dispatchRpc(call));
  return { storageRpcFetch, dispatchStorageRpc };
}

/** Builds the bulk transfer settings. 벌크 전송 설정을 만듭니다. */
function createBulkSettings() {
  const maxOpenFiles = Math.max(
    1,
    Number.parseInt(process.env.RISUAI_RESTORE_MAX_OPEN_FILES || "64", 10) ||
      64,
  );
  return {
    writeContentType: "application/x-risu-bulk",
    readPrefetchConcurrency: asNumber(
      normalizePrefetchConcurrency(
        process.env.RISUAI_BULK_READ_PREFETCH_CONCURRENCY,
      ),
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
    createProtocolError: (message: string) =>
      new HttpStatusError(message, 400),
    isHexPath: isHexAssetPath,
    keyToHex,
  };
}

/** Builds the backup runtime and storage-sync cluster. 백업 런타임과 저장소 동기화 클러스터를 만듭니다. */
function createSyncCluster(deps: {
  savePath: string;
  storage: StorageRuntime;
  assetStorage: AssetStorageManager;
  realtime: RealtimeEventHub;
}) {
  const backup = createBackupRuntime(deps.savePath, deps.storage);
  const databaseMutations = createBulkRestoreMutations((event) =>
    deps.realtime.broadcast("database-change", event),
  );
  const storageObserver = createStorageMutationObserver({
    broadcast: (event) => deps.realtime.broadcast("database-change", event),
    mirrorCommit: (commit) => {
      void backup.awaitBackgroundMirror(() =>
        backup.mirrorCommitToBackup(commit),
      );
    },
  });
  const storageSync = createStorageSyncService(
    deps.savePath,
    deps.storage,
    deps.assetStorage,
    databaseMutations,
  );
  return { backup, storageObserver, storageSync };
}

/** Builds the local-backup, proxy, and CharX services. 로컬 백업·프록시·CharX 서비스를 만듭니다. */
function createBackupServices(deps: {
  savePath: string;
  storage: StorageRuntime;
  assetStorage: AssetStorageManager;
  assetCatalog: AssetCatalogService;
  auth: AuthService;
  storageSync: StorageSyncService;
  realtime: RealtimeEventHub;
}) {
  const localBackup = createLocalBackupService({
    savePath: deps.savePath,
    storageRuntime: deps.storage,
    assetStorageManager: deps.assetStorage,
    assetCatalog: deps.assetCatalog,
    finalizeGate: deps.storageSync.finalizeGate,
    realtime: deps.realtime,
  });
  const proxy = createProxyService({
    savePath: deps.savePath,
    authCodePath: deps.auth.authCodePath,
  });
  const charx = createCharxExportService(deps.assetStorage);
  return { localBackup, proxy, charx };
}

/** Builds the process lifecycle hooks. 프로세스 생명주기 훅을 만듭니다. */
function createLifecycleHooks(
  storage: StorageRuntime,
  backup: BackupRuntimeService,
) {
  return {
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

/**
 * Creates all long-lived services used by the Node server.
 * Node 서버가 사용하는 모든 장기 서비스를 만듭니다.
 *
 * @returns Service container. 서비스 컨테이너입니다.
 */
export async function createNodeServices(): Promise<NodeServices> {
  const savePath = resolveSavePath();
  if (!existsSync(savePath)) mkdirSync(savePath);

  const storage = await createStorageRuntime(savePath);
  const auth = createAuthService(savePath);
  const assetStorage = new AssetStorageManager(savePath);
  const assetCatalog = createAssetCatalogService(storage, assetStorage);
  const realtime = createRealtimeEventHub();
  const push = asService<PushService>(
    createPushNotificationManager({ saveDir: savePath, logger: console }),
  );
  const modelJobs = createModelJobs(savePath, realtime, push);
  const sync = createSyncCluster({ savePath, storage, assetStorage, realtime });
  const backups = createBackupServices({
    savePath,
    storage,
    assetStorage,
    assetCatalog,
    auth,
    storageSync: sync.storageSync,
    realtime,
  });
  const executors = createExecutorServices({
    storage,
    storageObserver: sync.storageObserver,
    assetStorage,
    assetCatalog,
    realtime,
  });
  configureVectorIndexPersistence(path.join(savePath, "__vector_indexes"));
  const rpc = createStorageRpcRouting(storage, sync.storageObserver);
  const guards = createHttpGuards(auth);
  const lifecycle = createLifecycleHooks(storage, sync.backup);
  return {
    savePath, storage, auth, assetStorage, assetCatalog, realtime, push, modelJobs,
    backup: sync.backup, storageSync: sync.storageSync,
    localBackup: backups.localBackup, proxy: backups.proxy, charx: backups.charx,
    chatExecutor: executors.chatExecutor,
    providerExecutor: executors.providerExecutor,
    hypaMemoryExecutor: executors.hypaMemoryExecutor,
    illustrationExecutor: executors.illustrationExecutor,
    requireAuth: guards.requireAuth, requireProxyAuth: guards.requireProxyAuth,
    authenticatedLimiter: guards.authenticatedLimiter,
    authLimiter: guards.authLimiter,
    loginLimiter: guards.loginLimiter, publicLimiter: guards.publicLimiter,
    storageRpcFetch: rpc.storageRpcFetch,
    dispatchStorageRpc: rpc.dispatchStorageRpc,
    bulk: createBulkSettings(),
    oauthData: { client_id: "", client_secret: "", config: null, code_verifier: "" },
    commitFromServer: executors.commitFromServer,
    reconcileLocalBackupRestoreState: lifecycle.reconcileLocalBackupRestoreState,
    close: lifecycle.close,
  };
}