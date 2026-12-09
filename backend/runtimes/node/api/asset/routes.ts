import { Hono, type MiddlewareHandler } from "hono";
import type { Request as BaseRequest } from "express";
import { pipeline } from "stream/promises";
import * as fsSync from "fs";
import { respondHandled } from "../../http/honoBridge.ts";
import type { HonoBridgeBindings } from "../../http/honoBridge.ts";
import {
  isOctetStream,
  normalizeAuthHeader,
} from "../../http/headerValues.ts";
import { toServerError } from "../../http/serverError.ts";
import {
  AzureSqlAssetStorage,
  S3AssetStorage,
  keyToHex,
} from "../../storage/assetStorage.ts";
import type { LegacyObject } from "../../serverTypes.ts";

/** Maximum single-asset upload size in bytes. 단일 자산 업로드의 최대 바이트
 * 크기입니다. */
export const ASSET_WRITE_MAX_BYTES = 100 * 1024 * 1024;

/**
 * Dependencies the asset routes reach through accessors. The storage
 * manager, catalog helpers, and upload streaming stay on the server side;
 * the module keeps the request flow and response framing verbatim.
 * 자산 라우트가 접근기를 통해 도달하는 의존성입니다. 저장소 매니저, 카탈로그
 * 헬퍼, 업로드 스트리밍은 서버 측에 남고, 모듈은 요청 흐름과 응답 프레이밍을
 * 그대로 유지합니다.
 */
export interface AssetRouteDependencies {
  /** Per-route rate limiter. 라우트 단위 속도 제한기입니다. */
  limiter: MiddlewareHandler;
  /** Per-route authentication middleware. 라우트 단위 인증 미들웨어입니다. */
  requireAuth: MiddlewareHandler;
  /** Public asset configuration snapshot. 공개 자산 설정 스냅샷입니다. */
  getPublicConfig: () => LegacyObject;
  /** Whether a local backup import is active. 로컬 백업 가져오기가 활성인지
   * 여부입니다. */
  hasActiveImports: () => boolean;
  /** Applies one asset configuration change. 하나의 자산 설정 변경을
   * 적용합니다. */
  setConfig: (body: LegacyObject) => Promise<LegacyObject>;
  /** Stored Azure asset configuration. 저장된 Azure 자산 설정입니다. */
  getAzureConfig: () => LegacyObject;
  /** Stored S3 asset configuration. 저장된 S3 자산 설정입니다. */
  getStoredConfig: () => LegacyObject;
  /** Active storage statistics. 활성 저장소 통계입니다. */
  getStats: () => Promise<LegacyObject>;
  /** Active storage type. 활성 저장소 유형입니다. */
  getActiveStorageType: () => string;
  /** Active storage asset details. 활성 저장소 자산 상세입니다. */
  getActiveAssetDetails: () => Promise<LegacyObject>;
  /** One target storage's asset details. 한 대상 저장소의 자산 상세입니다. */
  getAssetDetailsByTarget: (target: string) => Promise<LegacyObject>;
  /** Cataloged asset details, or null. 카탈로그된 자산 상세 또는
   * null입니다. */
  getCatalogedAssetDetails: () => Promise<LegacyObject | null>;
  /** Whether the SQL asset catalog is usable. SQL 자산 카탈로그를 사용할 수
   * 있는지 여부입니다. */
  canUseAssetCatalog: () => boolean;
  /** Whether one path looks like a hex key. 하나의 경로가 hex 키 형태로
   * 보이는지 여부입니다. */
  isHexPath: (value: unknown) => boolean;
  /** Deletes one key set from storage and the catalog. 저장소와 카탈로그에서
   * 한 키 집합을 삭제합니다. */
  deleteAssetKeysOperation: (
    keys: string[],
    target: string,
  ) => Promise<LegacyObject>;
  /** Removes hex file paths from storage and the catalog. 저장소와 카탈로그
   *에서 hex 파일 경로를 제거합니다. */
  removeAssetPaths: (hexFilePaths: string[]) => Promise<void>;
  /** Lists cataloged or stored keys for one prefix. 한 접두사에 대한 카탈로그
   * 또는 저장 키 목록입니다. */
  listAssetKeys: (prefix: string) => Promise<{
    keys: string[];
    source: string;
  }>;
  /** Resyncs the full catalog. 전체 카탈로그를 재동기화합니다. */
  resyncAssetCatalog: () => Promise<LegacyObject>;
  /** Whether remote asset storage is active. 원격 자산 저장소가 활성인지
   * 여부입니다. */
  isRemoteAssetStorage: () => boolean;
  /** Migrates local assets to remote storage. 로컬 자산을 원격 저장소로
   * 마이그레이션합니다. */
  migrateFromLocal: (
    onProgress: (progress: LegacyObject) => void,
  ) => Promise<LegacyObject>;
  /** Rolls local assets back from remote storage. 로컬 자산을 원격 저장소에서
   * 되돌립니다. */
  rollbackToLocal: (
    onProgress: (progress: LegacyObject) => void,
  ) => Promise<LegacyObject>;
  /** Generates missing thumbnails. 누락된 썸네일을 생성합니다. */
  generateMissingThumbnails: (
    onProgress: (progress: LegacyObject) => void,
  ) => Promise<LegacyObject>;
  /** Resyncs the catalog after a migration, when possible. 가능할 때
   * 마이그레이션 후 카탈로그를 재동기화합니다. */
  resyncCatalogAfterMigration: () => Promise<void>;
  /** Storage for one target, or null. 한 대상의 저장소 또는 null입니다. */
  getAssetStorageForTarget: (target: string) => LegacyObject | null;
  /** Streams one uploaded asset into storage. 업로드된 자산 하나를 저장소로
   * 스트리밍합니다. */
  writeAssetUpload: (
    hexFilePath: string,
    req: BaseRequest,
  ) => Promise<{ received: number }>;
  /** Cleans local asset leftovers. 로컬 자산 잔여물을 정리합니다. */
  cleanLocalAssets: () => Promise<LegacyObject>;
}

/**
 * Writes one NDJSON error line and ends the response, mirroring the express
 * streaming routes' post-header error path.
 * express 스트리밍 라우트의 헤더-이후 에러 경로를 미러링하며 NDJSON 에러
 * 줄 하나를 쓰고 응답을 종료합니다.
 */
function endStreamWithError(
  nodeRes: {
    headersSent: boolean;
    write: (chunk: string) => void;
    end: () => void;
  },
  message: string,
): void {
  nodeRes.write(JSON.stringify({ type: "error", error: message }) + "\n");
  nodeRes.end();
}

/**
 * Builds the asset storage routes (configuration, tests, stats, catalog,
 * migration, and raw asset read/write) with the node server's storage
 * manager bound to them. NDJSON migration streams and raw asset bodies are
 * written to the bridged Node request/response directly.
 * 노드 서버의 저장소 매니저를 연결해 자산 저장소 라우트(설정, 테스트,
 * 통계, 카탈로그, 마이그레이션, 원본 자산 읽기/쓰기)를 만듭니다. NDJSON
 * 마이그레이션 스트림과 원본 자산 본문은 브리지된 원본 Node
 * 요청/응답에 직접 기록됩니다.
 *
 * @param deps - Middleware and storage accessors. 미들웨어와 저장소
 *   접근기입니다.
 * @returns The route app to mount under `/api`. `/api` 아래에 마운트할 라우트
 *   앱입니다.
 */
export function createAssetRoutes(deps: AssetRouteDependencies) {
  const app = new Hono<{ Bindings: HonoBridgeBindings }>();

  app.get(
    "/s3-config",
    deps.limiter,
    deps.requireAuth,
    async (c) => c.json(deps.getPublicConfig()),
  );

  app.post(
    "/s3-config",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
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
        const body = (await c.req
          .json()
          .catch(() => undefined)) as LegacyObject | undefined;
        const updated = await deps.setConfig(body || {});
        return c.json({ success: true, config: updated });
      } catch (error) {
        return c.json({ error: toServerError(error).message }, 400);
      }
    },
  );

  app.post(
    "/s3-test",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      try {
        const body = ((await c.req
          .json()
          .catch(() => undefined)) as LegacyObject | undefined) || {};
        // Azure SQL asset storage test path: when storageType === 'azuresql',
        // delegate to AzureSqlAssetStorage.testConnection using the merged
        // Azure config (server/database/user/password). S3 credentials are
        // not relevant here, so we keep the two code paths separate.
        // Azure SQL 자산 저장소 테스트 경로: storageType이 'azuresql'이면
        // 병합된 Azure 설정(server/database/user/password)으로
        // AzureSqlAssetStorage.testConnection에 위임한다. S3 자격 증명은
        // 여기에서 관련 없으므로 두 코드 경로를 분리해 유지한다.
        if (body.storageType === "azuresql") {
          // The client sends Azure fields with the `azure*` prefix
          // (azureServer/azureDatabase/azureUser/azurePassword); map them to
          // the plain server/database/user/password keys that
          // AzureSqlAssetStorage.testConnection expects.
          // 클라이언트는 Azure 필드를 `azure*` 접두사
          // (azureServer/azureDatabase/azureUser/azurePassword)로 보내므로,
          // AzureSqlAssetStorage.testConnection이 기대하는 평범한
          // server/database/user/password 키로 매핑한다.
          const azureConfig = deps.getAzureConfig();
          const azureMerged = {
            ...azureConfig,
            server:
              body.azureServer !== undefined && body.azureServer !== ""
                ? body.azureServer.trim()
                : azureConfig.server,
            database:
              body.azureDatabase !== undefined && body.azureDatabase !== ""
                ? body.azureDatabase.trim()
                : azureConfig.database,
            user:
              body.azureUser !== undefined && body.azureUser !== ""
                ? body.azureUser.trim()
                : azureConfig.user,
            password:
              body.azurePassword !== undefined && body.azurePassword !== ""
                ? body.azurePassword
                : azureConfig.password,
            port:
              body.azurePort !== undefined && body.azurePort !== ""
                ? parseInt(body.azurePort, 10)
                : azureConfig.port,
          };
          return c.json(await AzureSqlAssetStorage.testConnection(azureMerged));
        }
        const storedConfig = deps.getStoredConfig();
        const merged = {
          ...storedConfig,
          ...body,
          accessKeyId:
            body.accessKeyId !== undefined && body.accessKeyId !== ""
              ? body.accessKeyId.trim()
              : storedConfig.accessKeyId,
          secretAccessKey:
            body.secretAccessKey !== undefined && body.secretAccessKey !== ""
              ? body.secretAccessKey.trim()
              : storedConfig.secretAccessKey,
        };
        return c.json(await S3AssetStorage.testConnection(merged));
      } catch (error) {
        return c.json(
          { success: false, message: toServerError(error).message },
          400,
        );
      }
    },
  );

  app.get(
    "/s3-stats",
    deps.limiter,
    deps.requireAuth,
    async (c) => c.json(await deps.getStats()),
  );

  app.get(
    "/s3-asset-details",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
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
      const details =
        target === "active"
          ? await deps.getActiveAssetDetails()
          : await deps.getAssetDetailsByTarget(target);
      return c.json({
        ...details,
        listSource: details.listSource || "storage",
      });
    },
  );

  app.post(
    "/storage-assets-delete",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const body = (await c.req
        .json()
        .catch(() => undefined)) as LegacyObject | undefined;
      const { keys, target = "active" } = body || {};
      if (!Array.isArray(keys)) {
        return c.json({ error: "keys must be an array of asset keys" }, 400);
      }
      return c.json(await deps.deleteAssetKeysOperation(keys, target));
    },
  );

  app.post(
    "/storage-local-clean",
    deps.limiter,
    deps.requireAuth,
    async (c) => c.json(await deps.cleanLocalAssets()),
  );

  // The migration routes stream NDJSON progress lines straight to the Node
  // response, mirroring the express res.write flow.
  // 마이그레이션 라우트들은 NDJSON 진행 줄을 원본 Node 응답에 직접
  // 스트리밍하며, express의 res.write 흐름을 미러링한다.
  app.post(
    "/s3-migrate",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const nodeRes = c.env.nodeResponse;
      try {
        if (!deps.isRemoteAssetStorage()) {
          return c.json(
            {
              error:
                "Remote storage (S3 or Azure SQL) is not currently active.",
            },
            400,
          );
        }
        nodeRes.setHeader("Content-Type", "application/x-ndjson");
        nodeRes.setHeader("Transfer-Encoding", "chunked");
        const result = await deps.migrateFromLocal((progress) => {
          nodeRes.write(
            JSON.stringify({ type: "progress", ...progress }) + "\n",
          );
        });
        await deps.resyncCatalogAfterMigration();
        nodeRes.write(JSON.stringify({ type: "done", ...result }) + "\n");
        nodeRes.end();
        return respondHandled(c);
      } catch (error) {
        if (!nodeRes.headersSent) {
          return c.json({ error: toServerError(error).message }, 500);
        }
        endStreamWithError(nodeRes, toServerError(error).message);
        return respondHandled(c);
      }
    },
  );

  app.post(
    "/s3-rollback",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const nodeRes = c.env.nodeResponse;
      try {
        if (!deps.isRemoteAssetStorage()) {
          return c.json(
            {
              error:
                "Remote storage (S3 or Azure SQL) is not currently active.",
            },
            400,
          );
        }
        nodeRes.setHeader("Content-Type", "application/x-ndjson");
        nodeRes.setHeader("Transfer-Encoding", "chunked");
        const result = await deps.rollbackToLocal((progress) => {
          nodeRes.write(
            JSON.stringify({ type: "progress", ...progress }) + "\n",
          );
        });
        nodeRes.write(JSON.stringify({ type: "done", ...result }) + "\n");
        nodeRes.end();
        return respondHandled(c);
      } catch (error) {
        if (!nodeRes.headersSent) {
          return c.json({ error: toServerError(error).message }, 500);
        }
        endStreamWithError(nodeRes, toServerError(error).message);
        return respondHandled(c);
      }
    },
  );

  app.post(
    "/s3-generate-thumbnails",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const nodeRes = c.env.nodeResponse;
      if (!deps.isRemoteAssetStorage()) {
        return c.json(
          {
            error:
              "Remote storage (S3 or Azure SQL) is not currently active",
          },
          400,
        );
      }
      nodeRes.setHeader("Content-Type", "application/x-ndjson");
      nodeRes.setHeader("Cache-Control", "no-cache");
      nodeRes.setHeader("Connection", "keep-alive");
      try {
        const result = await deps.generateMissingThumbnails((progress) => {
          nodeRes.write(JSON.stringify(progress) + "\n");
        });
        nodeRes.write(JSON.stringify({ type: "done", ...result }) + "\n");
        nodeRes.end();
        return respondHandled(c);
      } catch (error) {
        if (!nodeRes.headersSent) {
          return c.json({ error: toServerError(error).message }, 500);
        }
        endStreamWithError(nodeRes, toServerError(error).message);
        return respondHandled(c);
      }
    },
  );

  // The raw asset read mirrors the express handler: headers, range slicing,
  // and stream piping all happen on the bridged Node response.
  // 원본 자산 읽기는 express 핸들러를 미러링한다: 헤더, 범위 슬라이싱,
  // 스트림 파이프 모두 브리지된 원본 Node 응답에서 일어난다.
  app.get(
    "/read",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const nodeReq = c.env.nodeRequest;
      const nodeRes = c.env.nodeResponse;
      // The express routes passed the raw header/query values through;
      // repeated headers are unrealistic here, so the union is narrowed.
      // express 라우트들은 원본 헤더/쿼리 값을 그대로 통과시켰고, 반복된
      // 헤더는 여기에서 비현실적이므로 유니언을 좁힌다.
      let filePath = (
        nodeReq.headers["file-path"] ||
        nodeReq.query.path ||
        nodeReq.query["file-path"] ||
        nodeReq.query.filePath
      ) as string;
      const isThumb =
        nodeReq.query.thumb === "1" ||
        nodeReq.query.thumb === "true" ||
        nodeReq.headers["x-thumbnail"] === "true";
      const isDisplay = nodeReq.query.size === "display";
      const reqWidth =
        parseInt(String(nodeReq.query.width)) ||
        (isDisplay ? 512 : isThumb ? 128 : undefined);
      const reqHeight =
        parseInt(String(nodeReq.query.height)) ||
        (isDisplay ? 768 : isThumb ? 128 : undefined);
      const useThumb = isThumb || isDisplay || Boolean(reqWidth && reqHeight);
      const thumbOptions = useThumb
        ? { width: reqWidth, height: reqHeight }
        : undefined;
      const target = (
        nodeReq.query.target ||
        nodeReq.headers["x-storage-target"] ||
        "active"
      ) as string;
      if (!filePath) {
        return c.json({ error: "File path required" }, 400);
      }
      if (!deps.isHexPath(filePath)) filePath = keyToHex(filePath);

      try {
        const storage = deps.getAssetStorageForTarget(target);
        if (!storage) {
          return c.json(
            { error: `Unknown or unavailable storage target: ${target}` },
            400,
          );
        }

        const result =
          useThumb && typeof storage.readThumbnail === "function"
            ? await storage.readThumbnail(filePath, thumbOptions)
            : await storage.read(filePath);
        if (!result.exists) {
          nodeRes.send();
        } else {
          const contentType = result.contentType || "application/octet-stream";
          const totalLength =
            result.contentLength || (result.buffer ? result.buffer.length : 0);
          const rangeHeader = nodeReq.headers.range;

          nodeRes.setHeader("Content-Type", contentType);
          nodeRes.setHeader("Accept-Ranges", "bytes");
          nodeRes.setHeader(
            "Cache-Control",
            isThumb
              ? "public, max-age=31536000, immutable"
              : "public, max-age=86400",
          );

          if (rangeHeader && totalLength > 0 && !isThumb) {
            const parts = rangeHeader.replace(/bytes=/, "").split("-");
            const start = parseInt(parts[0], 10);
            const end = parts[1] ? parseInt(parts[1], 10) : totalLength - 1;

            if (!isNaN(start) && start < totalLength) {
              const chunkEnd = Math.min(end, totalLength - 1);
              const chunkSize = chunkEnd - start + 1;

              nodeRes.status(206);
              nodeRes.setHeader(
                "Content-Range",
                `bytes ${start}-${chunkEnd}/${totalLength}`,
              );
              nodeRes.setHeader("Content-Length", chunkSize);

              if (result.filePath) {
                fsSync
                  .createReadStream(result.filePath, { start, end: chunkEnd })
                  .pipe(nodeRes);
                return respondHandled(c);
              } else if (result.buffer) {
                nodeRes.send(result.buffer.subarray(start, chunkEnd + 1));
                return respondHandled(c);
              }
            }
          }

          if (result.contentLength) {
            nodeRes.setHeader("Content-Length", result.contentLength);
          }

          if (result.buffer) nodeRes.send(result.buffer);
          else if (result.stream) await pipeline(result.stream, nodeRes);
          else if (result.filePath) {
            await pipeline(
              fsSync.createReadStream(result.filePath),
              nodeRes,
            );
          } else nodeRes.send();
        }
        return respondHandled(c);
      } catch (error) {
        if (nodeRes.headersSent) {
          nodeRes.destroy(toServerError(error));
          return respondHandled(c);
        }
        throw error;
      }
    },
  );

  app.get(
    "/remove",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const filePaths =
        normalizeAuthHeader(c.env.nodeRequest.headers["file-path"]).split("$") ||
        [];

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
    },
  );

  app.get(
    "/list",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const prefix =
        typeof c.req.query("prefix") === "string"
          ? c.req.query("prefix")!.slice(0, 1024)
          : "";
      const resolved = await deps.listAssetKeys(prefix);
      const listed = resolved.keys;
      // Keep filtering here as a compatibility guard for custom storage
      // implementations that have not added prefix-aware listing yet.
      // 접두사 인식 목록화를 아직 추가하지 않은 커스텀 저장소 구현을 위한
      // 호환 가드로서 여기서 필터링을 유지한다.
      const content = prefix
        ? listed.filter(
          (key: string) => typeof key === "string" && key.startsWith(prefix),
        )
        : listed;
      return c.json({
        success: true,
        content,
        source: resolved.source,
      });
    },
  );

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

  app.post(
    "/write",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      const nodeReq = c.env.nodeRequest;
      const filePath = nodeReq.headers["file-path"];
      if (!filePath) {
        return c.json({ error: "File path required" }, 400);
      }
      if (!deps.isHexPath(filePath)) {
        return c.json({ error: "Invaild Path" }, 400);
      }
      if (!isOctetStream(nodeReq.headers["content-type"])) {
        return c.json(
          { error: "Content-Type must be application/octet-stream" },
          415,
        );
      }

      const declaredLength = Number.parseInt(
        nodeReq.headers["content-length"] || "",
        10,
      );
      if (Number.isFinite(declaredLength) && declaredLength > ASSET_WRITE_MAX_BYTES) {
        return c.json(
          { error: "Asset exceeds the 100 MB upload limit" },
          413,
        );
      }

      try {
        await deps.writeAssetUpload(normalizeAuthHeader(filePath), nodeReq);
        return c.json({ success: true });
      } catch (error) {
        if (
          (error as { statusCode?: number }).statusCode === 413 ||
          toServerError(error).statusCode === 413
        ) {
          return c.json(
            { error: toServerError(error).message },
            413,
          );
        }
        throw error;
      }
    },
  );

  return app;
}

export type AssetRoutes = ReturnType<typeof createAssetRoutes>;