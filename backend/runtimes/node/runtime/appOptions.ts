import { once } from "node:events";
import { writeFileSync } from "node:fs";
import * as path from "node:path";
import type { Context, Hono } from "hono";
import type { NodeServerAppOptions } from "../http/app.ts";
import { createRemoteCorsMiddleware } from "../http/remoteCors.ts";
import { getRemoteAddress } from "../http/clientAddress.ts";
import { createRequestBodyLimitMiddleware } from "../http/requestBodyLimit.ts";
import { createStaticFileMiddleware } from "../http/staticFiles.ts";
import {
  isLocalBackupImportControlPath,
  isReadOnlyRequestMethod,
} from "../http/localBackupRequestRouting.ts";
import { isSecurePostgresConfigRequest } from "../http/requestSecurity.ts";
import { onBoundaryError } from "../boundaries/error.ts";
import { toServerError } from "../http/serverError.ts";
import { createStorageSyncSummary } from "../sync/storageSync.ts";
import { normalizeAuthHeader } from "../http/headerValues.ts";
import {
  StoragePayloadError,
  applyBackupConfig,
  isVendorConfigComplete,
  normalizeVendorParams,
  removeBackupConfig,
  testConnection,
} from "../storage/storageDriver.ts";
import { SQL_DATABASE_VENDORS } from "../../../../shared/protocol/storageConfig.ts";
import { keyToHex } from "../storage/assetStorage.ts";
import { registerBackupRoutes } from "../api/db/backup/routes.ts";
import type { DbConfigRouteDependencies } from "../api/dbConfig/routes.ts";
import type {
  AuthRouteDependencies,
} from "../api/auth/routes.ts";
import type { OAuthRouteDependencies } from "../api/oauth/routes.ts";
import type { UtilityRouteDependencies } from "../api/utility/routes.ts";
import type { SystemRouteDependencies } from "../api/system/routes.ts";
import type { RealtimeRouteDependencies } from "../api/realtime/routes.ts";
import type { PushRouteDependencies } from "../api/push/routes.ts";
import type { PostgresConfigRouteDependencies } from "../api/postgresConfig/routes.ts";
import type { StorageSyncRouteDependencies } from "../api/storageSync/routes.ts";
import type { AssetRouteDependencies } from "../api/asset/routes.ts";
import type { BulkRouteDependencies } from "../api/bulk/routes.ts";
import type { ProxyRouteDependencies } from "../api/proxy/routes.ts";
import type { BulkAssetStorage } from "../api/bulk/bulkWriteProtocol.ts";
import type { AssetStorageManager } from "../storage/assetStorage.ts";
import type {
  MigrationProgressSink,
  ThumbnailProgressSink,
} from "../storage/assets/assetMigration.ts";
import type { AssetConfigUpdate } from "../storage/assets/assetStorageTypes.ts";
import type { ReplacePostgresConfigParams } from "../storage/storageRuntime.ts";
import { sanitizeSensitiveText } from "../http/startupDiagnostics.ts";
import { HttpStatusError } from "./protocolError.ts";
import type { NodeServices } from "./services.ts";
import {
  asBooleanFlag,
  asText,
  asTestResult,
  asVendorList,
  generationStateInput,
  viewFinalizeGate,
  type FinalizeGateView,
} from "./appOptionsSupport.ts";

const recoveryApiPrefixes = [
  "/api/client-capabilities",
  "/api/health",
  "/api/test_auth",
  "/api/login",
  "/api/crypto",
  "/api/set_password",
  "/api/db-config",
  "/api/postgres-config",
];

/**
 * Checks whether an API path stays available while SQL storage is recovering.
 * SQL 저장소 복구 중에도 사용할 수 있는 API 경로인지 검사한다.
 *
 * @param requestPath - Request path without the query. 쿼리를 제외한 요청 경로.
 * @returns Whether the path is part of the recovery surface. 복구 표면에 속하는 경로 여부.
 */
function isRecoveryApiRequest(requestPath: string): boolean {
  return recoveryApiPrefixes.some(
    (prefix) => requestPath === prefix || requestPath.startsWith(`${prefix}/`),
  );
}

/**
 * Checks whether a request is allowed to drive an in-progress restore.
 * 진행 중인 복원을 제어할 수 있는 요청인지 검사한다.
 *
 * @param requestPath - Request path without the query. 쿼리를 제외한 요청 경로.
 * @returns Whether the request controls finalization. finalize를 제어하는 요청 여부.
 */
function isFinalizeControlRequest(requestPath: string): boolean {
  return (
    /^\/api\/storage-sync\/sessions\/[^/]+\/finalize$/.test(requestPath) ||
    /^\/api\/local-backup\/database-stream\/sessions\/[^/]+\/finalize$/.test(
      requestPath,
    ) ||
    asBooleanFlag(isLocalBackupImportControlPath(requestPath))
  );
}

/**
 * Builds the public request URL used for OAuth redirects.
 * OAuth 리다이렉트에 쓰는 공개 요청 URL을 생성한다.
 *
 * @param request - Incoming Web Request. 들어오는 Web Request.
 * @returns Absolute public request URL. 절대 공개 요청 URL.
 */
function getRequestUrl(request: Request): URL {
  const url = new URL(request.url);
  const host = request.headers.get("host");
  if (!host) throw new Error("Request host is required for OAuth2");
  const forwarded = process.env.TRUST_PROXY
    ? request.headers.get("x-forwarded-proto")
    : null;
  const protocol =
    forwarded?.split(",")[0]?.trim() || url.protocol.replace(/:$/, "");
  return new URL(url.pathname + url.search, `${protocol}://${host}`);
}

/** Wraps one response body so the finalize gate releases on completion. 완료될 때까지 finalize 게이트를 유지하도록 응답 본문을 감싼다. */
function trackResponseBody(
  response: Response,
  body: ReadableStream<Uint8Array>,
  releaseOnce: () => void,
): Response {
  const reader = body.getReader();
  const tracked = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          releaseOnce();
          return;
        }
        controller.enqueue(value);
      } catch (error) {
        controller.error(error);
        releaseOnce();
      }
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason);
      } finally {
        releaseOnce();
      }
    },
  });
  return new Response(tracked, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

/** Builds the middleware that rejects API calls while storage is down. 저장소 장애 중 API 호출을 거절하는 미들웨어를 생성한다. */
function createStorageReadyMiddleware(services: NodeServices) {
  return async (c: Context, next: () => Promise<void>) => {
    if (services.storage.isReady() || isRecoveryApiRequest(c.req.path)) {
      return next();
    }
    return c.json(
      {
        error:
          "SQL storage is unavailable; restore the configured database connection before using application APIs.",
        code: "storage_unavailable",
        runtime: services.storage.getRuntimeResponse(),
      },
      503,
    );
  };
}

/** Builds the middleware that serializes writes around the finalize gate. finalize 게이트 주변에서 쓰기를 직렬화하는 미들웨어를 생성한다. */
function createFinalizeGateMiddleware(
  services: NodeServices,
  gate: FinalizeGateView,
) {
  return async (c: Context, next: () => Promise<void>) => {
    if (
      isReadOnlyRequestMethod(c.req.method) ||
      isFinalizeControlRequest(c.req.path)
    ) {
      return next();
    }
    const leave = gate.enterRequest();
    if (!leave) {
      return c.json(
        {
          error:
            "Storage sync finalize is in progress; retry after it completes.",
          code: "storage_sync_finalizing",
          finalize: gate.status(),
        },
        423,
      );
    }
    try {
      await next();
      const response = c.res;
      if (!response.body) {
        leave();
        return;
      }
      let released = false;
      const releaseOnce = () => {
        if (released) return;
        released = true;
        leave();
      };
      c.req.raw.signal.addEventListener("abort", releaseOnce, {
        once: true,
      });
      c.res = trackResponseBody(response, response.body, releaseOnce);
    } catch (error) {
      leave();
      throw error;
    }
  };
}

/** Registers the per-route auth limiters. 라우트별 인증 속도 제한기를 등록한다. */
function registerAuthRouteLimiters(
  app: Hono,
  services: NodeServices,
): void {
  app.use("/api/test_auth", services.authLimiter);
  app.use("/api/login", services.loginLimiter);
  app.use("/api/crypto", services.authLimiter);
  app.use("/api/set_password", services.loginLimiter);
  app.use("/api/oauth_login", services.loginLimiter);
  app.use("/api/oauth_callback", services.loginLimiter);
}

/**
 * Creates the process-wide Hono middleware registration callback.
 * 프로세스 전역 Hono 미들웨어 등록 콜백을 생성한다.
 *
 * @param services - Long-lived services. 장기 서비스.
 * @returns Middleware registration callback. 미들웨어 등록 콜백.
 */
function configureMiddleware(services: NodeServices) {
  const gate = viewFinalizeGate(services.storageSync.finalizeGate);
  return (app: Hono): void => {
    const cors = createRemoteCorsMiddleware();
    app.use("*", async (c, next) => {
      c.header("Cross-Origin-Embedder-Policy", "require-corp");
      c.header("Cross-Origin-Opener-Policy", "same-origin");
      await next();
    });
    app.use("/api", cors);
    app.use("/api/*", cors);
    app.use("*", createRequestBodyLimitMiddleware());
    app.use("*", services.publicLimiter);
    app.use("*", createStaticFileMiddleware(path.join(process.cwd(), "dist")));
    app.use("/api/*", createStorageReadyMiddleware(services));
    app.use("/api/*", createFinalizeGateMiddleware(services, gate));
    registerAuthRouteLimiters(app, services);
  };
}

/**
 * Creates the Hono-native route registration callback for executors and
 * backup routes.
 * 실행기와 백업 라우트를 위한 Hono 네이티브 라우트 등록 콜백을 생성한다.
 *
 * @param services - Long-lived services. 장기 서비스.
 * @returns Route registration callback. 라우트 등록 콜백.
 */
function configureRoutes(services: NodeServices) {
  return (app: Hono): void => {
    services.modelJobs.registerRoutes(app, {
      auth: services.requireProxyAuth,
      limiter: services.authenticatedLimiter,
    });
    services.chatExecutor.registerRoutes(app, {
      auth: services.requireAuth,
      limiter: services.authenticatedLimiter,
    });
    services.providerExecutor.registerRoutes(app, {
      auth: services.requireAuth,
      limiter: services.authenticatedLimiter,
    });
    services.hypaMemoryExecutor.registerRoutes(app, {
      auth: services.requireAuth,
      limiter: services.authenticatedLimiter,
      getScope: (request: Request) =>
        services.auth.getAuthenticatedIndexScope(request),
    });
    services.illustrationExecutor.registerRoutes(app, {
      auth: services.requireAuth,
      limiter: services.authenticatedLimiter,
    });

    registerBackupRoutes(app, {
      limiter: services.authenticatedLimiter,
      requireAuth: services.requireAuth,
      isSecureConfigRequest: (request, remoteAddress) =>
        asBooleanFlag(
          isSecurePostgresConfigRequest(request, remoteAddress),
        ),
      getPrimaryStorage: () => services.storage.getStorage(),
      getBackupStorage: () => services.backup.getStorage(),
      setBackupStorage: (storage) => services.backup.setStorage(storage),
      getBackupConfig: () => services.backup.getConfig(),
      setBackupConfig: (config) => services.backup.setConfig(config),
      runtime: services.backup.runtime,
      savePath: services.savePath,
      maskPostgresConnectionString:
        services.storage.maskPostgresConnectionString,
      supportedVendors: asVendorList(SQL_DATABASE_VENDORS),
      testConnection,
      normalizeVendorParams,
      isVendorConfigComplete,
      applyBackupConfig,
      activateBackupStorage: (storage) =>
        services.backup.activateBackupStorage(storage),
      syncBackupSnapshotTimer: () => services.backup.syncBackupSnapshotTimer(),
      enqueueBackupWrite: (task, label) =>
        services.backup.enqueueBackupWrite(task, label),
      mirrorFullBackupToBackup: (onProgress) =>
        services.backup.mirrorFullBackupToBackup(onProgress),
      restoreBackupToMainDatabase: (onProgress) =>
        services.backup.restoreBackupToMainDatabase(onProgress),
      deactivateBackupStorage: () => services.backup.deactivateBackupStorage(),
      removeBackupConfig,
      StoragePayloadError,
    });
  };
}

/** Builds the db-config route section. db-config 라우트 섹션을 생성한다. */
function buildDbConfigSection(
  services: NodeServices,
  storage: NodeServices["storage"],
): DbConfigRouteDependencies {
  return {
    limiter: services.authenticatedLimiter,
    requireAuth: services.requireAuth,
    isSecureConfigRequest: (c: Context) =>
      asBooleanFlag(
        isSecurePostgresConfigRequest(c.req.raw, getRemoteAddress(c)),
      ),
    isManagedByEnvironment: () => storage.isManagedByEnvironment(),
    isStorageConfigured: () => storage.getStorage().isEnabled(),
    hasActiveLocalBackupImport: () => services.localBackup.hasActiveImports(),
    getRuntime: () => storage.getRuntimeResponse(),
    getConfig: async () => {
      const response = storage.getDbConfigResponse();
      if (storage.getStorage().isEnabled()) {
        try {
          const state = await storage.getStorage().getState();
          response.revision = state.revision;
          response.initialized = state.initialized;
        } catch {
          /* storage metadata unavailable */
        }
      }
      return response;
    },
    replaceConfiguration: async (body) =>
      storage.replaceConfiguration(body.vendor, body.params, {
        migrate: body.migrate,
      }),
    retryConnection: async () => {
      await storage.initialize(
        storage.getStorage(),
        storage.getVendor(),
        `retry ${storage.getVendor()} storage connection`,
      );
      await services.reconcileLocalBackupRestoreState();
    },
    testConnection: async (body) =>
      asTestResult(await testConnection(body.vendor, body.params)),
    describeError: (error) =>
      asText(sanitizeSensitiveText(toServerError(error).message)),
    createFailure: (error) => storage.createFailure(toServerError(error)),
  };
}

/** Builds the auth and oauth route sections. 인증 및 OAuth 라우트 섹션을 생성한다. */
function buildAuthSections(
  services: NodeServices,
  auth: NodeServices["auth"],
): {
  auth: AuthRouteDependencies;
  oauth: OAuthRouteDependencies;
} {
  return {
    auth: {
      isAuthorized: async (request: Request) =>
        (await auth.evaluateRequest(request)).ok,
      getPassword: () => auth.getPassword(),
      commitPassword: (value) => auth.commitPassword(value),
      rememberPublicKey: (publicKey) => auth.rememberPublicKey(publicKey),
    },
    oauth: {
      getOAuthData: () => services.oauthData,
      getRequestUrl,
      commitAccessToken: (accessToken: string) => {
        writeFileSync(auth.authCodePath, accessToken, "utf-8");
      },
    },
  };
}

/** Builds the utility, system, realtime, and push route sections. 유틸리티·시스템·실시간·푸시 라우트 섹션을 생성한다. */
function buildSimpleSections(
  services: NodeServices,
  storage: NodeServices["storage"],
  auth: NodeServices["auth"],
): {
  utility: UtilityRouteDependencies;
  system: SystemRouteDependencies;
  realtime: RealtimeRouteDependencies;
  push: PushRouteDependencies;
} {
  return {
    utility: {
      limiter: services.authenticatedLimiter,
      requireAuth: services.requireAuth,
      getIndexScope: (request: Request) =>
        auth.getAuthenticatedIndexScope(request),
      getQueryCacheStats: (scope: string) =>
        services.hypaMemoryExecutor.getQueryCacheStats(scope),
      clearQueryCache: (scope: string) =>
        services.hypaMemoryExecutor.clearQueryCache(scope),
    },
    system: {
      getRuntime: () => storage.getRuntimeResponse(),
      getVendor: () => storage.getVendor(),
    },
    realtime: {
      limiter: services.authenticatedLimiter,
      requireAuth: services.requireAuth,
      updateGenerationState: (body, clientId) =>
        services.realtime.updateGenerationState(
          generationStateInput(body),
          clientId,
        ),
      cancelGeneration: (chatId: string, clientId?: string) =>
        services.realtime.cancelGeneration(chatId, clientId),
      listRunningJobs: () => services.modelJobs.listJobs("running"),
      deleteJob: (jobId: string) => services.modelJobs.deleteJob(jobId),
      connectEvents: (request: Request) => services.realtime.connect(request),
    },
    push: {
      limiter: services.authenticatedLimiter,
      requireAuth: services.requireAuth,
      ensureVapidKeys: () => services.push.ensureVapidKeys(),
      updateSubscription: (body) =>
        services.push.updateSubscription(body),
      removeSubscription: (body) =>
        services.push.removeSubscription(body),
      close: () => services.push.close(),
    },
  };
}

/** Builds the postgres-config route section. postgres-config 라우트 섹션을 생성한다. */
function buildPostgresConfigSection(
  services: NodeServices,
  storage: NodeServices["storage"],
): PostgresConfigRouteDependencies {
  return {
    limiter: services.authenticatedLimiter,
    requireAuth: services.requireAuth,
    isManagedByEnvironment: () => storage.isManagedByEnvironment(),
    isSecureConfigRequest: (c: Context) =>
      asBooleanFlag(
        isSecurePostgresConfigRequest(c.req.raw, getRemoteAddress(c)),
      ),
    hasActiveLocalBackupImport: () => services.localBackup.hasActiveImports(),
    getConfigResponse: () => storage.getPostgresConfigResponse(),
    getRuntime: () => storage.getRuntimeResponse(),
    getConnectionString: () => storage.getServerConfig().connectionString,
    getPoolMax: () => storage.getServerConfig().poolMax,
    normalizePoolMax: (value) =>
      storage.normalizePostgresPoolMax(value),
    validateConnectionString: (value) => {
      storage.validatePostgresConnectionString(value);
    },
    replaceConfiguration: (params: ReplacePostgresConfigParams) =>
      storage.replaceConfiguration("postgres", params),
    createFailure: (error) => storage.createFailure(toServerError(error)),
  };
}

/** Builds the storage-sync route section. 저장소 동기화 라우트 섹션을 생성한다. */
function buildStorageSyncSection(
  services: NodeServices,
  storage: NodeServices["storage"],
  assetStorage: AssetStorageManager,
): StorageSyncRouteDependencies {
  return {
    limiter: services.authenticatedLimiter,
    requireAuth: services.requireAuth,
    getSummary: () =>
      createStorageSyncSummary(
        storage.getStorage(),
        assetStorage.getStorage(),
      ),
    createSession: (input) => services.storageSync.createSession(input),
    getSyncSession: (sessionId) =>
      services.storageSync.getSession(sessionId),
    getRawSession: (sessionId) => services.storageSync.getRawSession(sessionId),
    cancelSession: (sessionId) =>
      services.storageSync.cancelSession(sessionId),
    planAssets: (session, assets) =>
      services.storageSync.planAssets(session, assets),
    getAssetPlan: (session) => services.storageSync.getAssetPlan(session),
    writeAssetChunk: (session, assetId, offset, body) =>
      services.storageSync.writeAssetChunk(session, assetId, offset, body),
    planSql: (session, body) => services.storageSync.planSql(session, body),
    getSqlPlan: (session) => services.storageSync.getSqlPlan(session),
    writeSqlChunk: (session, offset, body) =>
      services.storageSync.writeSqlChunk(session, offset, body),
    validateSql: (session) => services.storageSync.validateSql(session),
    preflightFinalize: (session) =>
      services.storageSync.preflightFinalize(session),
    finalizeSync: (session) => services.storageSync.finalizeSync(session),
    chunkSizeBytes: services.storageSync.chunkSizeBytes,
  };
}

/** Encodes one logical asset name to its hex storage key. 논리 자산 이름을 16진수 저장소 키로 인코딩한다. */
function hexAssetKey(key: string): string {
  return keyToHex(key);
}

/** Removes active-storage assets for one delete operation. 삭제 작업의 활성 저장소 자산을 제거한다. */
async function removeActiveAssets(
  assetStorage: AssetStorageManager,
  keys: string[],
) {
  await assetStorage.getStorage().remove(keys.map((key) => hexAssetKey(key)));
  return { deleted: keys.length };
}

/** Streams one asset upload through the active storage writer. 활성 저장소 기록기를 통해 자산 업로드를 스트리밍한다. */
async function writeAssetUpload(
  services: NodeServices,
  assetStorage: AssetStorageManager,
  hexFilePath: string,
  chunks: AsyncIterable<Uint8Array>,
): Promise<{ received: number }> {
  const writer = assetStorage.createWriteStream(hexFilePath);
  try {
    let received = 0;
    for await (const chunk of chunks) {
      received += chunk.length;
      if (received > 100 * 1024 * 1024) {
        throw new HttpStatusError(
          "Asset exceeds the 100 MB upload limit",
          413,
        );
      }
      if (!writer.stream.write(chunk)) {
        await once(writer.stream, "drain");
      }
    }
    writer.stream.end();
    await writer.done();
    await services.assetCatalog.upsertKey(
      Buffer.from(normalizeAuthHeader(hexFilePath), "hex").toString("utf8"),
      received,
    );
    return { received };
  } catch (error) {
    await writer.abort().catch(() => {});
    throw error;
  }
}

/** Removes asset keys from storage and the catalog. 저장소와 카탈로그에서 자산 키를 제거한다. */
async function deleteAssetKeys(
  services: NodeServices,
  assetStorage: AssetStorageManager,
  keys: string[],
  target: string,
) {
  const result =
    target === "active"
      ? await removeActiveAssets(assetStorage, keys)
      : await assetStorage.deleteAssetKeys(keys, target);
  if (
    target === "s3" ||
    (target === "active" && assetStorage.getStorage().type === "s3")
  ) {
    await services.assetCatalog.removeKeys(
      services.assetCatalog.deriveDeleteKeys(keys),
    );
  }
  return result;
}

/** Builds the asset mutation operations. 자산 변경 작업을 생성한다. */
function buildAssetOperations(
  services: NodeServices,
  assetStorage: AssetStorageManager,
) {
  const requireRemoteStorage = () => {
    const active = assetStorage.getStorage();
    if (active.type === "fs") {
      throw new Error("Remote storage (S3 or Azure SQL) is not active");
    }
    return active;
  };
  return {
    deleteAssetKeysOperation: (keys: string[], target: string) =>
      deleteAssetKeys(services, assetStorage, keys, target),
    removeAssetPaths: async (hexFilePaths: string[]) => {
      await assetStorage.getStorage().remove(hexFilePaths);
      await services.assetCatalog.removeKeys(
        services.assetCatalog.deriveDeleteKeys(
          hexFilePaths.map((filePath) =>
            Buffer.from(normalizeAuthHeader(filePath), "hex").toString("utf8"),
          ),
        ),
      );
    },
    listAssetKeys: async (prefix: string) => {
      const active = assetStorage.getStorage();
      return prefix === "assets/" && active.type === "s3"
        ? await services.assetCatalog.resolveKeys(active, prefix)
        : { keys: await active.list(prefix), source: "storage" };
    },
    migrateFromLocal: (onProgress: MigrationProgressSink) =>
      requireRemoteStorage().migrateFromLocal(services.savePath, onProgress),
    rollbackToLocal: (onProgress: MigrationProgressSink) =>
      requireRemoteStorage().rollbackToLocal(services.savePath, onProgress),
    generateMissingThumbnails: (onProgress: ThumbnailProgressSink) =>
      assetStorage.generateMissingThumbnails(onProgress),
    resyncCatalogAfterMigration: async () => {
      const active = assetStorage.getStorage();
      if (active.type === "s3" && services.assetCatalog.canUse()) {
        await services.assetCatalog.resyncFull().catch(
          onBoundaryError((error) => {
            console.warn(
              "[asset-catalog] Post-migration catalog resync failed:",
              error.message,
            );
          }),
        );
      }
    },
    getAssetStorageForTarget: (target: string) =>
      target && target !== "active"
        ? assetStorage.getStorageByType(target)
        : assetStorage.getStorage(),
    writeAssetUpload: (
      hexFilePath: string,
      chunks: AsyncIterable<Uint8Array>,
    ) => writeAssetUpload(services, assetStorage, hexFilePath, chunks),
    cleanLocalAssets: () => assetStorage.cleanLocalAssets(),
  };
}

/** Builds the asset route section. 자산 라우트 섹션을 생성한다. */
function buildAssetSection(
  services: NodeServices,
  assetStorage: AssetStorageManager,
): AssetRouteDependencies {
  return {
    limiter: services.authenticatedLimiter,
    requireAuth: services.requireAuth,
    getPublicConfig: () => assetStorage.getPublicConfig(),
    hasActiveImports: () => services.localBackup.hasActiveImports(),
    setConfig: (body: AssetConfigUpdate) => assetStorage.setConfig(body),
    getAzureConfig: () => assetStorage.azureConfig,
    getStoredConfig: () => assetStorage.config,
    getStats: () => assetStorage.getStorage().getStats(),
    getActiveStorageType: () => assetStorage.getStorage().type,
    getActiveAssetDetails: () => assetStorage.getStorage().getAssetDetails(),
    getAssetDetailsByTarget: (target: string) =>
      assetStorage.getAssetDetails(target),
    getCatalogedAssetDetails: () =>
      services.assetCatalog.getCatalogedDetails(),
    canUseAssetCatalog: () => services.assetCatalog.canUse(),
    isHexPath: (value) => services.bulk.isHexPath(value),
    resyncAssetCatalog: () => services.assetCatalog.resyncFull(),
    isRemoteAssetStorage: () => {
      const type = assetStorage.getStorage().type;
      return type === "s3" || type === "azuresql";
    },
    ...buildAssetOperations(services, assetStorage),
  };
}

/** Builds the bulk route section. 벌크 라우트 섹션을 생성한다. */
function buildBulkSection(
  services: NodeServices,
  assetStorage: AssetStorageManager,
): BulkRouteDependencies {
  return {
    limiter: services.authenticatedLimiter,
    requireAuth: services.requireAuth,
    getStorage: () => assetStorage.getStorage(),
    resolveCatalogedAssetKeys: (
      storageHandle: BulkAssetStorage,
      prefix: string,
    ) => services.assetCatalog.resolveKeys(storageHandle, prefix),
    isHexPath: services.bulk.isHexPath,
    upsertAssetCatalogEntries: (
      entries: import("../serverTypes.ts").AssetEntry[],
    ) => services.assetCatalog.upsertEntries(entries),
    writeContentType: services.bulk.writeContentType,
    readPrefetchConcurrency: services.bulk.readPrefetchConcurrency,
    maxNameBytes: services.bulk.maxNameBytes,
    maxChunkBytes: services.bulk.maxChunkBytes,
    maxFiles: services.bulk.maxFiles,
    maxOpenFiles: services.bulk.maxOpenFiles,
    s3BulkUploadConcurrency: services.bulk.s3BulkUploadConcurrency,
    createProtocolError: services.bulk.createProtocolError,
  };
}

/** Builds the proxy route section. 프록시 라우트 섹션을 생성한다. */
function buildProxySection(services: NodeServices): ProxyRouteDependencies {
  return {
    limiter: services.authenticatedLimiter,
    requireAuth: services.requireProxyAuth,
    authorizeRequest: (request) => services.auth.evaluateRequest(request),
    reverseProxy: (request, clientIp) =>
      services.proxy.handleReverseProxy(request, clientIp),
    hubProxy: (request) => services.proxy.handleHubProxy(request),
    sanitizeTargetUrl: (url) => services.proxy.sanitizeTargetUrl(url),
    normalizeForwardHeaders: (input) =>
      services.proxy.normalizeForwardHeaders(input),
    normalizeHeartbeatSec: (value) =>
      services.proxy.normalizeHeartbeatSec(value),
    createStreamJob: (input) => services.proxy.createStreamJob(input),
    runStreamJob: (job, input) => services.proxy.runStreamJob(job, input),
    abortStreamJob: (jobId) => services.proxy.abortStreamJob(jobId),
    getStreamJob: (jobId) => services.proxy.getStreamJob(jobId),
    getStreamJobCount: () => services.proxy.getStreamJobCount(),
    maxBodyBase64Bytes: services.proxy.maxBodyBase64Bytes,
    maxActiveJobs: services.proxy.maxActiveJobs,
  };
}

/**
 * Builds the root Hono app dependencies from the service container.
 * 서비스 컨테이너에서 루트 Hono 앱 의존성을 생성한다.
 *
 * @param services - Long-lived services. 장기 서비스.
 * @returns Hono app options. Hono 앱 옵션.
 */
export function createNodeAppOptions(
  services: NodeServices,
): NodeServerAppOptions {
  const storage = services.storage;
  const auth = services.auth;
  const assetStorage = services.assetStorage;
  const simple = buildSimpleSections(services, storage, auth);
  const authSections = buildAuthSections(services, auth);
  return {
    dbConfig: buildDbConfigSection(services, storage),
    auth: authSections.auth,
    oauth: authSections.oauth,
    utility: simple.utility,
    system: simple.system,
    realtime: simple.realtime,
    push: simple.push,
    postgresConfig: buildPostgresConfigSection(services, storage),
    charxExport: {
      limiter: services.authenticatedLimiter,
      requireAuth: services.requireAuth,
      service: services.charx,
    },
    localBackup: {
      limiter: services.authenticatedLimiter,
      requireAuth: services.requireAuth,
      ...services.localBackup,
    },
    storageSync: buildStorageSyncSection(services, storage, assetStorage),
    asset: buildAssetSection(services, assetStorage),
    bulk: buildBulkSection(services, assetStorage),
    proxy: buildProxySection(services),
    storage: {
      limiter: services.authenticatedLimiter,
      requireAuth: services.requireAuth,
      fetch: services.storageRpcFetch,
    },
    configureMiddleware: configureMiddleware(services),
    configureRoutes: configureRoutes(services),
  };
}