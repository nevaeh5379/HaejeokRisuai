import { Hono, type Context, type MiddlewareHandler } from "hono";
import * as fsSync from "node:fs";
import { Readable } from "node:stream";
import { z } from "zod";
import { isOctetStream, normalizeAuthHeader } from "../../http/headerValues.ts";
import { ndjsonResponse } from "../../http/streamResponse.ts";
import { requestChunks } from "../../http/requestStream.ts";
import { toServerError } from "../../http/serverError.ts";
import {
  AzureSqlAssetStorage,
  S3AssetStorage,
  keyToHex,
} from "../../storage/assetStorage.ts";
import type {
  DirectoryMigrationResult,
  MigrationProgressSink,
  RollbackTransferResult,
  ThumbnailBackfillResult,
  ThumbnailProgressSink,
} from "../../storage/assets/assetMigration.ts";
import type {
  ManagedAzureConfig,
  PublicAssetConfig,
} from "../../storage/assets/assetStorageManager.ts";
import type {
  ActiveAssetConfig,
  AssetConfigUpdate,
  AssetDetailsReport,
  AssetStorageStats,
} from "../../storage/assets/assetStorageTypes.ts";
import type { CatalogedAssetDetails } from "../../storage/assetCatalogService.ts";
import type { AssetReadResult, AssetStorage } from "../../serverTypes.ts";

/** Asset details report with an optional listing source indicator. 목록 출처 표시자를 선택적으로 포함하는 자산 상세 보고서. */
export interface AssetDetailsResponse extends AssetDetailsReport {
  listSource?: string;
}

/** Maximum single-asset upload size in bytes. */
export const ASSET_WRITE_MAX_BYTES = 100 * 1024 * 1024;

export interface ReadableAssetStorage extends AssetStorage {
  readThumbnail?(
    key: string,
    options: { width?: number; height?: number },
  ): Promise<AssetReadResult>;
}

export interface AssetRouteDependencies {
  limiter: MiddlewareHandler;
  requireAuth: MiddlewareHandler;
  getPublicConfig: () => PublicAssetConfig;
  hasActiveImports: () => boolean;
  setConfig: (body: AssetConfigUpdate) => Promise<PublicAssetConfig>;
  getAzureConfig: () => ManagedAzureConfig;
  getStoredConfig: () => ActiveAssetConfig;
  getStats: () => Promise<AssetStorageStats>;
  getActiveStorageType: () => string;
  getActiveAssetDetails: () => Promise<AssetDetailsReport>;
  getAssetDetailsByTarget: (target: string) => Promise<AssetDetailsReport>;
  getCatalogedAssetDetails: () => Promise<CatalogedAssetDetails | null>;
  canUseAssetCatalog: () => boolean;
  isHexPath: (value: unknown) => boolean;
  deleteAssetKeysOperation: (
    keys: string[],
    target: string,
  ) => Promise<{ deleted: number }>;
  removeAssetPaths: (hexFilePaths: string[]) => Promise<void>;
  listAssetKeys: (prefix: string) => Promise<{
    keys: string[];
    source: string;
  }>;
  resyncAssetCatalog: () => Promise<{ count: number; source: string }>;
  isRemoteAssetStorage: () => boolean;
  migrateFromLocal: (
    onProgress: MigrationProgressSink,
  ) => Promise<DirectoryMigrationResult>;
  rollbackToLocal: (
    onProgress: MigrationProgressSink,
  ) => Promise<RollbackTransferResult>;
  generateMissingThumbnails: (
    onProgress: ThumbnailProgressSink,
  ) => Promise<ThumbnailBackfillResult>;
  resyncCatalogAfterMigration: () => Promise<void>;
  getAssetStorageForTarget: (target: string) => ReadableAssetStorage | null;
  writeAssetUpload: (
    hexFilePath: string,
    chunks: AsyncIterable<Uint8Array>,
  ) => Promise<{ received: number }>;
  cleanLocalAssets: () => Promise<{ deleted: number; freedBytes: number }>;
}

const assetConfigUpdateSchema = z.strictObject({
  storageType: z.string().optional(),
  enabled: z.boolean().optional(),
  endpoint: z.string().optional(),
  bucket: z.string().optional(),
  region: z.string().optional(),
  forcePathStyle: z.boolean().optional(),
  autoCreateBucket: z.boolean().optional(),
  accessKeyId: z.string().optional(),
  secretAccessKey: z.string().optional(),
  azureServer: z.string().optional(),
  azureDatabase: z.string().optional(),
  azureUser: z.string().optional(),
  azurePassword: z.string().optional(),
  azurePort: z.union([z.number(), z.string()]).optional(),
});

const deleteAssetsBodySchema = z.strictObject({
  keys: z.array(z.string()),
  target: z.string().optional(),
});

interface ReadOptions {
  filePath: string;
  isThumb: boolean;
  reqWidth: number | undefined;
  reqHeight: number | undefined;
  useThumb: boolean;
  target: string;
}

function optionalTrimmed(
  value: string | undefined,
  fallback: string | undefined,
): string | undefined {
  return value !== undefined && value !== "" ? value.trim() : fallback;
}

function defaultDimension(isDisplay: boolean, isThumb: boolean): number | undefined {
  if (isDisplay) return isThumb ? 768 : 512;
  return isThumb ? 128 : undefined;
}

function parseDimension(
  queryValue: string | undefined,
  isDisplay: boolean,
  isThumb: boolean,
): number | undefined {
  const parsed = Number.parseInt(queryValue ?? "", 10);
  return Number.isFinite(parsed) && parsed !== 0
    ? parsed
    : defaultDimension(isDisplay, isThumb);
}

function registerConfigRoutes(app: Hono, deps: AssetRouteDependencies): void {
  app.get("/s3-config", deps.limiter, deps.requireAuth, (c) =>
    c.json(deps.getPublicConfig()),
  );
  app.post("/s3-config", deps.limiter, deps.requireAuth, async (c) => {
    if (deps.hasActiveImports()) {
      return c.json(
        {
          error: "Asset storage cannot change during a local backup import",
          code: "local_backup_import_active",
        },
        409,
      );
    }
    try {
      const parsed = assetConfigUpdateSchema.safeParse(
        await c.req.json<unknown>().catch(() => undefined),
      );
      if (!parsed.success) {
        return c.json({ error: z.prettifyError(parsed.error) }, 400);
      }
      const updated = await deps.setConfig(parsed.data);
      return c.json({ success: true, config: updated });
    } catch (error) {
      return c.json({ error: toServerError(error).message }, 400);
    }
  });
  app.post("/s3-stats", deps.limiter, deps.requireAuth, async (c) =>
    c.json(await deps.getStats()),
  );
}

async function testAzureConfig(
  deps: AssetRouteDependencies,
  body: AssetConfigUpdate,
) {
  const azureConfig = deps.getAzureConfig();
  const azureMerged = {
    ...azureConfig,
    server: optionalTrimmed(
      typeof body.azureServer === "string" ? body.azureServer : undefined,
      azureConfig.server,
    ),
    database: optionalTrimmed(
      typeof body.azureDatabase === "string" ? body.azureDatabase : undefined,
      azureConfig.database,
    ),
    user: optionalTrimmed(
      typeof body.azureUser === "string" ? body.azureUser : undefined,
      azureConfig.user,
    ),
    password:
      body.azurePassword === undefined || body.azurePassword === ""
        ? azureConfig.password
        : body.azurePassword,
    port:
      body.azurePort === undefined || body.azurePort === ""
        ? azureConfig.port
        : Number.parseInt(String(body.azurePort), 10),
  };
  return await AzureSqlAssetStorage.testConnection(azureMerged);
}

async function testStoredConfig(
  deps: AssetRouteDependencies,
  body: AssetConfigUpdate,
) {
  const storedConfig = deps.getStoredConfig();
  const merged = {
    ...storedConfig,
    ...body,
    accessKeyId: optionalTrimmed(
      typeof body.accessKeyId === "string" ? body.accessKeyId : undefined,
      storedConfig.accessKeyId,
    ),
    secretAccessKey: optionalTrimmed(
      typeof body.secretAccessKey === "string"
        ? body.secretAccessKey
        : undefined,
      storedConfig.secretAccessKey,
    ),
  };
  return await S3AssetStorage.testConnection(merged);
}

function registerTestRoute(app: Hono, deps: AssetRouteDependencies): void {
  app.post("/s3-test", deps.limiter, deps.requireAuth, async (c) => {
    try {
      const parsed = assetConfigUpdateSchema.safeParse(
        await c.req.json<unknown>().catch(() => undefined),
      );
      if (!parsed.success) {
        return c.json(
          { success: false, message: z.prettifyError(parsed.error) },
          400,
        );
      }
      const body = parsed.data;
      return c.json(
        body.storageType === "azuresql"
          ? await testAzureConfig(deps, body)
          : await testStoredConfig(deps, body),
      );
    } catch (error) {
      return c.json(
        { success: false, message: toServerError(error).message },
        400,
      );
    }
  });
}

function registerDetailsRoutes(app: Hono, deps: AssetRouteDependencies): void {
  app.get("/s3-asset-details", deps.limiter, deps.requireAuth, async (c) => {
    const target = c.req.query("target") || "active";
    const effectiveType =
      target === "active" ? deps.getActiveStorageType() : target;
    if (effectiveType === "s3") {
      if (!deps.canUseAssetCatalog()) {
        return c.json(
          {
            error: "SQL asset catalog is unavailable",
            code: "asset_catalog_unavailable",
          },
          503,
        );
      }
      const details = await deps.getCatalogedAssetDetails();
      if (details) return c.json(details);
      return c.json(
        {
          error: "SQL asset catalog is unavailable",
          code: "asset_catalog_unavailable",
        },
        503,
      );
    }
    const details: AssetDetailsResponse =
      target === "active"
        ? await deps.getActiveAssetDetails()
        : await deps.getAssetDetailsByTarget(target);
    return c.json({
      ...details,
      listSource: details.listSource || "storage",
    });
  });
}

function registerDeleteRoutes(app: Hono, deps: AssetRouteDependencies): void {
  app.post(
    "/storage-assets-delete",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const parsed = deleteAssetsBodySchema.safeParse(
        await c.req.json<unknown>().catch(() => undefined),
      );
      if (!parsed.success) {
        return c.json({ error: "keys must be an array of asset keys" }, 400);
      }
      const target = parsed.data.target ? parsed.data.target : "active";
      return c.json(
        await deps.deleteAssetKeysOperation(parsed.data.keys, target),
      );
    },
  );
  app.post("/storage-local-clean", deps.limiter, deps.requireAuth, async (c) =>
    c.json(await deps.cleanLocalAssets()),
  );
}

function remoteGuard(c: Context, deps: AssetRouteDependencies): Response | null {
  if (deps.isRemoteAssetStorage()) return null;
  return c.json(
    { error: "Remote storage (S3 or Azure SQL) is not currently active." },
    400,
  );
}

function registerMigrateRoute(app: Hono, deps: AssetRouteDependencies): void {
  app.post("/s3-migrate", deps.limiter, deps.requireAuth, (c) => {
    const guard = remoteGuard(c, deps);
    if (guard) return guard;
    return ndjsonResponse(
      async (emit) => {
        try {
          const result = await deps.migrateFromLocal((progress) => {
            void emit({ type: "progress", ...progress });
          });
          await deps.resyncCatalogAfterMigration();
          await emit({ type: "done", ...result });
        } catch (error) {
          await emit({ type: "error", error: toServerError(error).message });
        }
      },
      { headers: { "X-Accel-Buffering": "no" } },
    );
  });
}

function registerRollbackRoute(app: Hono, deps: AssetRouteDependencies): void {
  app.post("/s3-rollback", deps.limiter, deps.requireAuth, (c) => {
    const guard = remoteGuard(c, deps);
    if (guard) return guard;
    return ndjsonResponse(
      async (emit) => {
        try {
          const result = await deps.rollbackToLocal((progress) => {
            void emit({ type: "progress", ...progress });
          });
          await emit({ type: "done", ...result });
        } catch (error) {
          await emit({ type: "error", error: toServerError(error).message });
        }
      },
      { headers: { "X-Accel-Buffering": "no" } },
    );
  });
}

function registerThumbnailsRoute(app: Hono, deps: AssetRouteDependencies): void {
  app.post(
    "/s3-generate-thumbnails",
    deps.limiter,
    deps.requireAuth,
    (c) => {
      const guard = remoteGuard(c, deps);
      if (guard) return guard;
      return ndjsonResponse(
        async (emit) => {
          try {
            const result = await deps.generateMissingThumbnails((progress) => {
              void emit(progress);
            });
            await emit({ type: "done", ...result });
          } catch (error) {
            await emit({ type: "error", error: toServerError(error).message });
          }
        },
        {
          headers: {
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
          },
        },
      );
    },
  );
}

function registerMigrationRoutes(app: Hono, deps: AssetRouteDependencies): void {
  registerMigrateRoute(app, deps);
  registerRollbackRoute(app, deps);
  registerThumbnailsRoute(app, deps);
}

function thumbnailRequested(c: Context): boolean {
  return (
    c.req.query("thumb") === "1" ||
    c.req.query("thumb") === "true" ||
    c.req.header("x-thumbnail") === "true"
  );
}

function displayRequested(c: Context): boolean {
  return c.req.query("size") === "display";
}

function readOptions(c: Context): ReadOptions {
  const filePath =
    c.req.header("file-path") ||
    c.req.query("path") ||
    c.req.query("file-path") ||
    c.req.query("filePath") ||
    "";
  const isThumb = thumbnailRequested(c);
  const isDisplay = displayRequested(c);
  const reqWidth = parseDimension(c.req.query("width"), isDisplay, isThumb);
  const reqHeight = parseDimension(c.req.query("height"), isDisplay, isThumb);
  return {
    filePath,
    isThumb,
    reqWidth,
    reqHeight,
    useThumb: isThumb || isDisplay || Boolean(reqWidth && reqHeight),
    target:
      c.req.query("target") || c.req.header("x-storage-target") || "active",
  };
}

async function readAssetResult(
  storage: ReadableAssetStorage,
  options: ReadOptions,
): Promise<AssetReadResult> {
  if (
    options.useThumb &&
    typeof storage.readThumbnail === "function"
  ) {
    return storage.readThumbnail(options.filePath, {
      width: options.reqWidth,
      height: options.reqHeight,
    });
  }
  return storage.read(options.filePath);
}

function webByteStream(source: AsyncIterable<Uint8Array>): ReadableStream<Uint8Array> {
  const iterator = source[Symbol.asyncIterator]();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await iterator.next();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    async cancel(reason) {
      await iterator.return?.(reason);
    },
  });
}

function responseFromBufferOrStream(
  result: AssetReadResult,
  headers: Headers,
): Response | null {
  if (result.buffer) {
    return new Response(new Uint8Array(result.buffer), { headers });
  }
  if (result.stream) {
    return new Response(webByteStream(Readable.from(result.stream)), {
      headers,
    });
  }
  if (result.filePath) {
    return new Response(
      webByteStream(fsSync.createReadStream(result.filePath)),
      { headers },
    );
  }
  return null;
}

function responseForResult(
  result: AssetReadResult,
  options: ReadOptions,
  rangeHeader: string | null,
): Response | null {
  if (!result.exists) return null;
  const headers = new Headers({
    "Content-Type": result.contentType || "application/octet-stream",
    "Accept-Ranges": "bytes",
    "Cache-Control": options.isThumb
      ? "public, max-age=31536000, immutable"
      : "public, max-age=86400",
  });
  const totalLength =
    result.contentLength || (result.buffer ? result.buffer.length : 0);
  const ranged = rangeResponse({
    result,
    options,
    headers,
    rangeHeader,
    totalLength,
  });
  if (ranged) return ranged;
  if (result.contentLength) {
    headers.set("Content-Length", String(result.contentLength));
  }
  return responseFromBufferOrStream(result, headers);
}

interface RangeContext {
  result: AssetReadResult;
  options: ReadOptions;
  headers: Headers;
  rangeHeader: string | null;
  totalLength: number;
}

function rangeResponse(context: RangeContext): Response | null {
  const { result, options, headers, rangeHeader, totalLength } = context;
  if (!rangeHeader || totalLength <= 0 || options.isThumb) return null;
  const parts = rangeHeader.replace(/bytes=/, "").split("-");
  const start = Number.parseInt(parts[0], 10);
  const end = parts[1] ? Number.parseInt(parts[1], 10) : totalLength - 1;
  if (!Number.isFinite(start) || start >= totalLength) return null;
  const chunkEnd = Math.min(end, totalLength - 1);
  const chunkSize = chunkEnd - start + 1;
  headers.set(
    "Content-Range",
    `bytes ${start}-${chunkEnd}/${totalLength}`,
  );
  headers.set("Content-Length", String(chunkSize));
  if (result.filePath) {
    return new Response(
      webByteStream(
        fsSync.createReadStream(result.filePath, { start, end: chunkEnd }),
      ),
      { status: 206, headers },
    );
  }
  if (result.buffer) {
    return new Response(
      new Uint8Array(result.buffer.subarray(start, chunkEnd + 1)),
      { status: 206, headers },
    );
  }
  return null;
}

async function handleRead(
  deps: AssetRouteDependencies,
  c: Context,
): Promise<Response> {
  const options = readOptions(c);
  if (!options.filePath) return c.json({ error: "File path required" }, 400);
  if (!deps.isHexPath(options.filePath)) {
    options.filePath = String(keyToHex(options.filePath));
  }
  const storage = deps.getAssetStorageForTarget(options.target);
  if (!storage) {
    return c.json(
      { error: `Unknown or unavailable storage target: ${options.target}` },
      400,
    );
  }
  const result = await readAssetResult(storage, options);
  return (
    responseForResult(
      result,
      options,
      c.req.header("range") ?? null,
    ) ?? c.body(null, 200)
  );
}

function registerReadRoute(app: Hono, deps: AssetRouteDependencies): void {
  app.get("/read", deps.limiter, deps.requireAuth, (c) => handleRead(deps, c));
}

function registerManagementRoutes(app: Hono, deps: AssetRouteDependencies): void {
  app.get("/remove", deps.limiter, deps.requireAuth, async (c) => {
    const filePaths = normalizeAuthHeader(c.req.header("file-path")).split("$");
    for (const filePath of filePaths) {
      if (!filePath) {
        return c.json({ error: "File path required" }, 400);
      }
      if (!deps.isHexPath(filePath)) {
        return c.json({ error: "Invaild Path" }, 400);
      }
    }
    await deps.removeAssetPaths(filePaths);
    return c.json({ success: true });
  });

  app.get("/list", deps.limiter, deps.requireAuth, async (c) => {
    const queryPrefix = c.req.query("prefix");
    const prefix = typeof queryPrefix === "string" ? queryPrefix.slice(0, 1024) : "";
    const resolved = await deps.listAssetKeys(prefix);
    const content = prefix
      ? resolved.keys.filter(
          (key) => typeof key === "string" && key.startsWith(prefix),
        )
      : resolved.keys;
    return c.json({ success: true, content, source: resolved.source });
  });

  app.post(
    "/asset-catalog/resync",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      if (deps.getActiveStorageType() !== "s3") {
        return c.json(
          { error: "S3 storage is not active", code: "s3_not_active" },
          400,
        );
      }
      if (!deps.canUseAssetCatalog()) {
        return c.json(
          {
            error: "SQL asset catalog is unavailable",
            code: "asset_catalog_unavailable",
          },
          400,
        );
      }
      const result = await deps.resyncAssetCatalog();
      return c.json({
        success: true,
        count: result.count,
        source: result.source,
      });
    },
  );
}

async function writeAsset(
  deps: AssetRouteDependencies,
  c: Context,
): Promise<Response> {
  const filePath = c.req.header("file-path");
  if (!filePath) return c.json({ error: "File path required" }, 400);
  if (!deps.isHexPath(filePath)) return c.json({ error: "Invaild Path" }, 400);
  if (!isOctetStream(c.req.header("content-type"))) {
    return c.json(
      { error: "Content-Type must be application/octet-stream" },
      415,
    );
  }
  const declaredLength = Number.parseInt(
    c.req.header("content-length") || "",
    10,
  );
  if (
    Number.isFinite(declaredLength) &&
    declaredLength > ASSET_WRITE_MAX_BYTES
  ) {
    return c.json({ error: "Asset exceeds the 100 MB upload limit" }, 413);
  }
  try {
    await deps.writeAssetUpload(
      normalizeAuthHeader(filePath),
      requestChunks(c.req.raw),
    );
    return c.json({ success: true });
  } catch (error) {
    const failure = toServerError(error);
    if (failure.statusCode === 413) {
      return c.json({ error: failure.message }, 413);
    }
    throw error;
  }
}

function registerWriteRoute(app: Hono, deps: AssetRouteDependencies): void {
  app.post("/write", deps.limiter, deps.requireAuth, (c) => writeAsset(deps, c));
}

/** Builds the asset storage routes. 자산 저장소 라우트를 만듭니다. */
export function createAssetRoutes(deps: AssetRouteDependencies) {
  const app = new Hono();
  registerConfigRoutes(app, deps);
  registerTestRoute(app, deps);
  registerDetailsRoutes(app, deps);
  registerDeleteRoutes(app, deps);
  registerMigrationRoutes(app, deps);
  registerReadRoute(app, deps);
  registerManagementRoutes(app, deps);
  registerWriteRoute(app, deps);
  return app;
}

export type AssetRoutes = ReturnType<typeof createAssetRoutes>;
