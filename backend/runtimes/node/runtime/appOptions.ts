import { once } from "node:events";
import { writeFileSync } from "node:fs";
import * as path from "node:path";
import type { Hono } from "hono";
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
import { toServerError } from "../http/serverError.ts";
import { createStorageSyncSummary } from "../sync/storageSync.ts";
import { normalizeAuthHeader } from "../http/headerValues.ts";
import {
  StoragePayloadError,
  SUPPORTED_VENDORS,
  applyBackupConfig,
  isVendorConfigComplete,
  normalizeVendorParams,
  removeBackupConfig,
  testConnection,
} from "../storage/storageDriver.ts";
import { keyToHex } from "../storage/assetStorage.ts";
import { registerBackupRoutes } from "../api/db/backup/routes.ts";
import type { AssetStorage } from "../serverTypes.ts";
import { sanitizeSensitiveText } from "../http/startupDiagnostics.ts";
import type { NodeServices } from "./services.ts";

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
 * SQL 저장소 복구 중에도 사용할 수 있는 API 경로인지 검사합니다.
 *
 * @param requestPath - Request path without the query. 쿼리를 제외한 요청
 *   경로입니다.
 * @returns Whether the path is part of the recovery surface. 복구 표면에
 *   속하는 경로인지 여부입니다.
 */
function isRecoveryApiRequest(requestPath: string): boolean {
  return recoveryApiPrefixes.some(
    (prefix) => requestPath === prefix || requestPath.startsWith(`${prefix}/`),
  );
}

/**
 * Checks whether a request is allowed to drive an in-progress restore.
 * 진행 중인 복원을 제어할 수 있는 요청인지 검사합니다.
 *
 * @param requestPath - Request path without the query. 쿼리를 제외한 요청
 *   경로입니다.
 * @returns Whether the request controls finalization. finalize를 제어하는
 *   요청인지 여부입니다.
 */
function isFinalizeControlRequest(requestPath: string): boolean {
  return (
    /^\/api\/storage-sync\/sessions\/[^/]+\/finalize$/.test(requestPath) ||
    /^\/api\/local-backup\/database-stream\/sessions\/[^/]+\/finalize$/.test(
      requestPath,
    ) ||
    isLocalBackupImportControlPath(requestPath)
  );
}

/**
 * Builds the public request URL used for OAuth redirects.
 * OAuth 리다이렉트에 쓰는 공개 요청 URL을 만듭니다.
 *
 * @param request - Incoming Web Request. 들어오는 Web Request입니다.
 * @returns Absolute public request URL. 절대 공개 요청 URL입니다.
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

/**
 * Creates the process-wide Hono middleware registration callback.
 * 프로세스 전역 Hono 미들웨어 등록 콜백을 만듭니다.
 *
 * @param services - Long-lived services. 장기 서비스입니다.
 * @returns Middleware registration callback. 미들웨어 등록 콜백입니다.
 */
function configureMiddleware(services: NodeServices) {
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

    app.use("/api/*", async (c, next) => {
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
    });

    app.use("/api/*", async (c, next) => {
      if (
        isReadOnlyRequestMethod(c.req.method) ||
        isFinalizeControlRequest(c.req.path)
      ) {
        return next();
      }
      const leave = services.storageSync.finalizeGate.enterRequest();
      if (!leave) {
        return c.json(
          {
            error:
              "Storage sync finalize is in progress; retry after it completes.",
            code: "storage_sync_finalizing",
            finalize: services.storageSync.finalizeGate.status(),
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
        c.req.raw.signal.addEventListener("abort", releaseOnce, { once: true });
        const reader = response.body.getReader();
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
        c.res = new Response(tracked, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        });
      } catch (error) {
        leave();
        throw error;
      }
    });

    app.use("/api/test_auth", services.authLimiter);
    app.use("/api/login", services.loginLimiter);
    app.use("/api/crypto", services.authLimiter);
    app.use("/api/set_password", services.loginLimiter);
    app.use("/api/oauth_login", services.loginLimiter);
    app.use("/api/oauth_callback", services.loginLimiter);
  };
}

/**
 * Creates the Hono-native route registration callback for executors and
 * backup routes.
 * 실행기와 백업 라우트를 위한 Hono 네이티브 라우트 등록 콜백을 만듭니다.
 *
 * @param services - Long-lived services. 장기 서비스입니다.
 * @returns Route registration callback. 라우트 등록 콜백입니다.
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
        isSecurePostgresConfigRequest(request, remoteAddress),
      getPrimaryStorage: () => services.storage.getStorage(),
      getBackupStorage: () => services.backup.getStorage(),
      setBackupStorage: (storage) => services.backup.setStorage(storage),
      getBackupConfig: () => services.backup.getConfig(),
      setBackupConfig: (config) => services.backup.setConfig(config),
      runtime: services.backup.runtime,
      savePath: services.savePath,
      maskPostgresConnectionString:
        services.storage.maskPostgresConnectionString,
      supportedVendors: SUPPORTED_VENDORS,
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

/**
 * Builds the root Hono app dependencies from the service container.
 * 서비스 컨테이너에서 루트 Hono 앱 의존성을 만듭니다.
 *
 * @param services - Long-lived services. 장기 서비스입니다.
 * @returns Hono app options. Hono 앱 옵션입니다.
 */
export function createNodeAppOptions(
  services: NodeServices,
): NodeServerAppOptions {
  const storage = services.storage;
  const auth = services.auth;
  const assetStorage = services.assetStorage;

  return {
    dbConfig: {
      limiter: services.authenticatedLimiter,
      requireAuth: services.requireAuth,
      isSecureConfigRequest: (c) =>
        isSecurePostgresConfigRequest(c.req.raw, getRemoteAddress(c)),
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
          } catch {}
        }
        return response;
      },
      replaceConfiguration: async (body) =>
        storage.replaceConfiguration(body.vendor, body.params ?? {}, {
          migrate: body.migrate === true,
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
        testConnection(body.vendor, body.params ?? {}),
      describeError: (error) =>
        sanitizeSensitiveText(toServerError(error).message),
      createFailure: (error) => storage.createFailure(toServerError(error)),
    },
    auth: {
      isAuthorized: async (request) => (await auth.evaluateRequest(request)).ok,
      getPassword: () => auth.getPassword(),
      commitPassword: (value) => auth.commitPassword(value),
      rememberPublicKey: (publicKey) => auth.rememberPublicKey(publicKey),
    },
    oauth: {
      getOAuthData: () => services.oauthData,
      getRequestUrl,
      commitAccessToken: (accessToken) => {
        writeFileSync(auth.authCodePath, accessToken, "utf-8");
      },
    },
    utility: {
      limiter: services.authenticatedLimiter,
      requireAuth: services.requireAuth,
      getIndexScope: (request) => auth.getAuthenticatedIndexScope(request),
      getQueryCacheStats: (scope) =>
        services.hypaMemoryExecutor.getQueryCacheStats(scope),
      clearQueryCache: (scope) =>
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
          body as
            | import("../http/realtimeEvents.ts").GenerationStateInput
            | null
            | undefined,
          clientId,
        ),
      cancelGeneration: (chatId, clientId) =>
        services.realtime.cancelGeneration(chatId, clientId),
      listRunningJobs: () => services.modelJobs.listJobs("running"),
      deleteJob: (jobId) => services.modelJobs.deleteJob(jobId),
      connectEvents: (request) => services.realtime.connect(request),
    },
    push: {
      limiter: services.authenticatedLimiter,
      requireAuth: services.requireAuth,
      ensureVapidKeys: () => services.push.ensureVapidKeys(),
      updateSubscription: (body) => services.push.updateSubscription(body),
      removeSubscription: (body) => services.push.removeSubscription(body),
      close: () => services.push.close(),
    },
    postgresConfig: {
      limiter: services.authenticatedLimiter,
      requireAuth: services.requireAuth,
      isManagedByEnvironment: () => storage.isManagedByEnvironment(),
      isSecureConfigRequest: (c) =>
        isSecurePostgresConfigRequest(c.req.raw, getRemoteAddress(c)),
      hasActiveLocalBackupImport: () => services.localBackup.hasActiveImports(),
      getConfigResponse: () => storage.getPostgresConfigResponse(),
      getRuntime: () => storage.getRuntimeResponse(),
      getConnectionString: () => storage.getServerConfig().connectionString,
      getPoolMax: () => storage.getServerConfig().poolMax,
      normalizePoolMax: (value) => storage.normalizePostgresPoolMax(value),
      validateConnectionString: (value) => {
        storage.validatePostgresConnectionString(value);
      },
      replaceConfiguration: (params) =>
        storage.replaceConfiguration("postgres", params),
      createFailure: (error) => storage.createFailure(toServerError(error)),
    },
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
    storageSync: {
      limiter: services.authenticatedLimiter,
      requireAuth: services.requireAuth,
      getSummary: async () =>
        createStorageSyncSummary(
          storage.getStorage(),
          assetStorage.getStorage(),
        ),
      createSession: (input) => services.storageSync.createSession(input),
      getSyncSession: (sessionId) => services.storageSync.getSession(sessionId),
      getRawSession: (sessionId) =>
        services.storageSync.getRawSession(sessionId),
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
    },
    asset: {
      limiter: services.authenticatedLimiter,
      requireAuth: services.requireAuth,
      getPublicConfig: () => assetStorage.getPublicConfig(),
      hasActiveImports: () => services.localBackup.hasActiveImports(),
      setConfig: (body) => assetStorage.setConfig(body),
      getAzureConfig: () => assetStorage.azureConfig,
      getStoredConfig: () => assetStorage.config,
      getStats: () => assetStorage.getStorage().getStats(),
      getActiveStorageType: () => assetStorage.getStorage().type,
      getActiveAssetDetails: () => assetStorage.getStorage().getAssetDetails(),
      getAssetDetailsByTarget: (target) => assetStorage.getAssetDetails(target),
      getCatalogedAssetDetails: () =>
        services.assetCatalog.getCatalogedDetails(),
      canUseAssetCatalog: () => services.assetCatalog.canUse(),
      isHexPath: (value) => services.bulk.isHexPath(value),
      deleteAssetKeysOperation: async (keys, target) => {
        const result =
          target === "active"
            ? await (async () => {
                await assetStorage
                  .getStorage()
                  .remove(keys.map((key) => keyToHex(key)));
                return { deleted: keys.length };
              })()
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
      },
      removeAssetPaths: async (hexFilePaths) => {
        await assetStorage.getStorage().remove(hexFilePaths);
        await services.assetCatalog.removeKeys(
          services.assetCatalog.deriveDeleteKeys(
            hexFilePaths.map((filePath) =>
              Buffer.from(normalizeAuthHeader(filePath), "hex").toString(
                "utf8",
              ),
            ),
          ),
        );
      },
      listAssetKeys: async (prefix) => {
        const active = assetStorage.getStorage();
        return prefix === "assets/" && active.type === "s3"
          ? await services.assetCatalog.resolveKeys(active, prefix)
          : { keys: await active.list(prefix), source: "storage" };
      },
      resyncAssetCatalog: () => services.assetCatalog.resyncFull(),
      isRemoteAssetStorage: () => {
        const type = assetStorage.getStorage().type;
        return type === "s3" || type === "azuresql";
      },
      migrateFromLocal: (onProgress) =>
        assetStorage
          .getStorage()
          .migrateFromLocal(services.savePath, onProgress),
      rollbackToLocal: (onProgress) =>
        assetStorage
          .getStorage()
          .rollbackToLocal(services.savePath, onProgress),
      generateMissingThumbnails: (onProgress) =>
        assetStorage.getStorage().generateMissingThumbnails(onProgress),
      resyncCatalogAfterMigration: async () => {
        const active = assetStorage.getStorage();
        if (active.type === "s3" && services.assetCatalog.canUse()) {
          await services.assetCatalog.resyncFull().catch((error) => {
            console.warn(
              "[asset-catalog] Post-migration catalog resync failed:",
              toServerError(error).message,
            );
          });
        }
      },
      getAssetStorageForTarget: (target) =>
        target && target !== "active"
          ? assetStorage.getStorageByType(target)
          : assetStorage.getStorage(),
      writeAssetUpload: async (hexFilePath, chunks) => {
        const writer = assetStorage.getStorage().createWriteStream(hexFilePath);
        try {
          let received = 0;
          for await (const chunk of chunks) {
            received += chunk.length;
            if (received > 100 * 1024 * 1024) {
              const error = new Error(
                "Asset exceeds the 100 MB upload limit",
              ) as Error & { statusCode: number };
              error.statusCode = 413;
              throw error;
            }
            if (!writer.stream.write(chunk)) {
              await once(writer.stream, "drain");
            }
          }
          writer.stream.end();
          await writer.done();
          await services.assetCatalog.upsertKey(
            Buffer.from(normalizeAuthHeader(hexFilePath), "hex").toString(
              "utf8",
            ),
            received,
          );
          return { received };
        } catch (error) {
          await writer.abort().catch(() => {});
          throw error;
        }
      },
      cleanLocalAssets: () => assetStorage.cleanLocalAssets(),
    },
    bulk: {
      limiter: services.authenticatedLimiter,
      requireAuth: services.requireAuth,
      getStorage: () => assetStorage.getStorage(),
      resolveCatalogedAssetKeys: (storageHandle, prefix) =>
        services.assetCatalog.resolveKeys(
          storageHandle as AssetStorage,
          prefix,
        ),
      isHexPath: services.bulk.isHexPath,
      upsertAssetCatalogEntries: (entries) =>
        services.assetCatalog.upsertEntries(entries),
      writeContentType: services.bulk.writeContentType,
      readPrefetchConcurrency: services.bulk.readPrefetchConcurrency,
      maxNameBytes: services.bulk.maxNameBytes,
      maxChunkBytes: services.bulk.maxChunkBytes,
      maxFiles: services.bulk.maxFiles,
      maxOpenFiles: services.bulk.maxOpenFiles,
      s3BulkUploadConcurrency: services.bulk.s3BulkUploadConcurrency,
      createProtocolError: services.bulk.createProtocolError,
    },
    proxy: {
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
    },
    storage: {
      limiter: services.authenticatedLimiter,
      requireAuth: services.requireAuth,
      fetch: services.storageRpcFetch,
    },
    configureMiddleware: configureMiddleware(services),
    configureRoutes: configureRoutes(services),
  };
}
