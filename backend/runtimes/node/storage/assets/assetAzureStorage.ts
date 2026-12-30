import fs from "node:fs";
import * as path from "path";
import * as os from "os";
import * as stream from "stream";
import * as crypto from "crypto";
import { pipeline } from "stream/promises";
import { loadMssql } from "../../util/runtimeModules.ts";
import { z } from "zod";
import type { IResult } from "mssql";
import { rowText, toRowBuffer } from "./assetConvert.ts";
import {
  collectStringColumn,
  readRowList,
  requireSqlModule,
  toDetailEntry,
  type AzurePool,
  type MssqlModule,
} from "./assetMssqlRows.ts";
import { getContentType } from "./assetContentTypes.ts";
import {
  cacheThumbBufferLocally,
  createThumbnailBuffer,
  readLocalThumbCache,
  removeThumbCacheFiles,
} from "./assetThumbnails.ts";
import {
  drainTemporaryUpload,
  removeTemporaryRowFor,
  type AzureUploadState,
} from "./assetAzureStream.ts";
import {
  hexToKey,
  isImageKey,
  keyToHex,
  normalizeAssetHexFilename,
  normalizeThumbnailDimension,
  resolveThumbnailCachePath,
} from "./assetKeyPaths.ts";
import { asError, errorMessage } from "./assetErrorInfo.ts";
import {
  migrateLocalDirectory,
  rollbackRemoteDirectory,
  runThumbnailBackfill,
  type DirectoryMigrationResult,
  type MigrationProgressSink,
  type RollbackTransferResult,
  type ThumbnailBackfillOutcome,
  type ThumbnailBackfillResult,
  type ThumbnailProgressSink,
} from "./assetMigration.ts";
import {
  AZURE_ASSET_SCHEMA_DDL,
  AZURE_DELETE_FILE_SQL,
  AZURE_DELETE_THUMBNAILS_SQL,
  AZURE_DETAILS_SQL,
  AZURE_EXISTS_SQL,
  AZURE_IMAGE_KEYS_SQL,
  AZURE_LIST_KEYS_SQL,
  AZURE_MERGE_FILE_SQL,
  AZURE_MERGE_THUMBNAIL_SQL,
  AZURE_SELECT_CHUNK_SQL,
  AZURE_SELECT_FILE_META_SQL,
  AZURE_SELECT_FILE_SQL,
  AZURE_SELECT_THUMBNAIL_SQL,
  AZURE_STATS_SQL,
  AZURE_THUMB_KEYS_SQL,
  buildAzureSqlPoolConfig,
  parseIntegerSetting,
} from "./assetAzureSchema.ts";
import type {
  AssetDetailsReport,
  AssetRemovalResult,
  AssetStorageStats,
  AssetWriteContent,
  AssetWriteStreamHandle,
  AzureConnectionSettings,
  AzureConnectionTestInput,
  AzureConnectionTestResult,
  ThumbnailReadOptions,
} from "./assetStorageTypes.ts";
import type { AssetReadResult } from "../../serverTypes.ts";

/** Constructor input for the Azure SQL storage backend. Azure SQL 저장소 백엔드 생성자 입력. */
export interface AzureStorageConstructorInput {
  server?: string;
  database?: string;
  user?: string;
  password?: string;
  port?: number | string;
  poolMax?: number | string;
  savePath?: string;
}

/** Lookup fields for a cached Azure thumbnail. 캐시된 Azure 썸네일 조회 필드. */
interface AzureThumbnailLookup {
  key: string;
  width: number;
  height: number;
  localThumbPath: string;
}

/** Inputs required to persist a generated Azure thumbnail. 생성된 Azure 썸네일 저장에 필요한 정보. */
interface AzureThumbnailRequest {
  originalBuffer: Buffer;
  width: number;
  height: number;
  localThumbPath: string;
  key: string;
}

/** Schema for an asset file row. 자산 파일 행 스키마. */
const assetFileRowSchema = z.strictObject({
  content: z.unknown().optional(),
  content_type: z.unknown().optional(),
  size: z.unknown().optional(),
});

/** Schema for an asset file metadata row. 자산 파일 메타데이터 행 스키마. */
const assetFileMetaRowSchema = z.strictObject({
  size: z.unknown().optional(),
  actual_size: z.unknown().optional(),
  content_type: z.unknown().optional(),
});

/** Schema for a streamed asset chunk row. 스트리밍 자산 청크 행 스키마. */
const assetChunkRowSchema = z.strictObject({
  chunk: z.unknown().optional(),
});

/** Schema for a cached thumbnail row. 캐시된 썸네일 행 스키마. */
const assetThumbnailRowSchema = z.strictObject({
  content: z.unknown().optional(),
});

/** Schema for an aggregate storage stats row. 저장소 통계 집계 행 스키마. */
const assetStatsRowSchema = z.strictObject({
  total_objects: z.unknown().optional(),
  total_size: z.unknown().optional(),
});

/** Azure SQL (Microsoft SQL Server) asset storage backend. Azure SQL(Microsoft SQL Server) 자산 저장소 백엔드. */
export class AzureSqlAssetStorage {
  /** Normalized connection settings. 정규화된 연결 설정. */
  config: AzureConnectionSettings;

  /** Local cache root for streamed thumbnails. 스트리밍 썸네일용 로컬 캐시 루트. */
  savePath: string;

  /** Local thumbnail cache directory. 로컬 썸네일 캐시 디렉터리. */
  thumbDir: string;

  /** Discriminant storage type identifier. 저장소 타입 식별자. */
  readonly type = "azuresql";

  /** Lazily loaded mssql module. 지연 로딩된 mssql 모듈. */
  sql: MssqlModule | null = null;

  /** Active connection pool. 활성 연결 풀. */
  pool: AzurePool | null = null;

  /** In-flight pool creation promise. 진행 중인 풀 생성 프로미스. */
  poolPromise: Promise<AzurePool> | null = null;

  /**
   * Creates an Azure SQL storage backend from configuration.
   * 설정으로 Azure SQL 저장소 백엔드를 생성한다.
   */
  constructor(config: AzureStorageConstructorInput, savePath: string = "") {
    this.config = {
      server: config.server || "",
      database: config.database || "",
      user: config.user || "",
      password: config.password || "",
      port: parseIntegerSetting(config.port, 1433),
      poolMax: parseIntegerSetting(config.poolMax, 10),
    };
    this.savePath =
      savePath ||
      config.savePath ||
      path.join(os.tmpdir(), "risuai-azuresql-cache");
    this.thumbDir = path.join(this.savePath, "__azuresql_thumbs");
  }

  /**
   * Tests an Azure SQL configuration against its server.
   * Azure SQL 설정을 서버에 대해 테스트한다.
   */
  static async testConnection(
    config: AzureConnectionTestInput,
  ): Promise<AzureConnectionTestResult> {
    if (
      !config.server ||
      !config.database ||
      !config.user ||
      !config.password
    ) {
      return {
        success: false,
        bucketExists: false,
        message: "Server, database, user, and password are all required.",
      };
    }

    const settings: AzureConnectionSettings = {
      server: String(config.server),
      database: String(config.database),
      user: String(config.user),
      password: String(config.password),
      port: parseIntegerSetting(config.port, 1433),
      poolMax: 1,
    };
    let pool: AzurePool | null = null;
    try {
      const sql = await loadMssql();
      pool = new sql.ConnectionPool(buildAzureSqlPoolConfig(settings));
      await pool.connect();
      await pool.request().query("SELECT 1");
      return {
        success: true,
        bucketExists: true,
        message: `Successfully connected to Azure SQL database "${settings.database}" on ${settings.server}.`,
      };
    } catch (err: unknown) {
      return {
        success: false,
        bucketExists: false,
        message: `Failed to connect to Azure SQL: ${errorMessage(err)}`,
      };
    } finally {
      if (pool) {
        try {
          await pool.close();
        } catch {
          // Pool close is best effort. 풀 종료는 최선 시도로 수행한다.
        }
      }
    }
  }

  /**
   * Returns the loaded mssql module, throwing when missing.
   * 로드된 mssql 모듈을 반환하며, 없으면 예외를 던진다.
   */
  _sqlApi(): MssqlModule {
    return requireSqlModule(this.sql);
  }

  /**
   * Reuses or creates the shared connection pool.
   * 공유 연결 풀을 재사용하거나 생성한다.
   */
  async _getPool(): Promise<AzurePool> {
    if (this.pool && this.pool.connected) return this.pool;

    if (this.poolPromise) return this.poolPromise;

    const cfg = buildAzureSqlPoolConfig(this.config);
    this.poolPromise = (async () => {
      this.sql ??= await loadMssql();
      const sql = requireSqlModule(this.sql);
      const poolInstance = new sql.ConnectionPool(cfg);
      poolInstance.on("error", (err: Error) => {
        console.error("[AzureSqlAssetStorage] pool error:", err);
      });
      await poolInstance.connect();
      this.pool = poolInstance;
      return poolInstance;
    })();
    try {
      return await this.poolPromise;
    } finally {
      this.poolPromise = null;
    }
  }

  /**
   * Initializes the thumbnail cache and asset schema.
   * 썸네일 캐시와 자산 스키마를 초기화한다.
   */
  async init(): Promise<void> {
    if (!fs.existsSync(this.thumbDir)) {
      try {
        fs.mkdirSync(this.thumbDir, { recursive: true });
      } catch {
        // Directory creation is best effort. 디렉터리 생성은 최선 시도로 수행한다.
      }
    }

    try {
      const pool = await this._getPool();
      await pool.request().batch(AZURE_ASSET_SCHEMA_DDL);
      console.log(
        `[Storage] Initialized Azure SQL asset storage (${this.config.server}/${this.config.database})`,
      );
    } catch (err: unknown) {
      console.error(
        `[Storage] Azure SQL asset init failed: ${errorMessage(err)}`,
      );
      throw asError(err);
    }
  }

  /**
   * Closes the shared connection pool.
   * 공유 연결 풀을 닫는다.
   */
  async close(): Promise<void> {
    if (this.pool) {
      try {
        await this.pool.close();
      } catch {
        // Pool close is best effort. 풀 종료는 최선 시도로 수행한다.
      }
      this.pool = null;
    }
  }

  /**
   * Reads a hex asset from the asset_files table.
   * asset_files 테이블에서 16진수 자산을 읽는다.
   */
  async read(hexPath: string): Promise<AssetReadResult> {
    const pool = await this._getPool();
    const sql = this._sqlApi();
    const key = hexToKey(hexPath);
    const result: IResult<unknown> = await pool
      .request()
      .input("key", sql.NVarChar(512), key)
      .query(AZURE_SELECT_FILE_SQL);
    const rows = readRowList(result);
    if (!rows || rows.length === 0) return { exists: false };

    const parsed = assetFileRowSchema.safeParse(rows[0]);
    if (!parsed.success) return { exists: false };
    const buffer = toRowBuffer(parsed.data.content);
    if (!buffer) return { exists: false };
    const contentType = rowText(parsed.data.content_type);
    const size = parsed.data.size;
    return {
      exists: true,
      buffer,
      contentType: contentType ?? getContentType(key),
      contentLength: size != null ? Number(size) : buffer.length,
    };
  }

  /**
   * Streams a hex asset from the asset_files table in chunks.
   * asset_files 테이블에서 16진수 자산을 청크로 스트리밍한다.
   */
  async openReadStream(hexPath: string): Promise<AssetReadResult> {
    const pool = await this._getPool();
    const sql = this._sqlApi();
    const key = hexToKey(hexPath);
    const metaResult: IResult<unknown> = await pool
      .request()
      .input("key", sql.NVarChar(512), key)
      .query(AZURE_SELECT_FILE_META_SQL);
    const metaRows = readRowList(metaResult);
    if (!metaRows || metaRows.length === 0) {
      return { exists: false };
    }

    const parsed = assetFileMetaRowSchema.safeParse(metaRows[0]);
    if (!parsed.success) return { exists: false };
    const {
      size,
      actual_size: actualSize,
      content_type: rawContentType,
    } = parsed.data;
    const contentLength = Number(size != null ? size : actualSize || 0);
    const contentType = rowText(rawContentType);
    const chunkSize = 1024 * 1024;

    async function* readChunks(): AsyncGenerator<Buffer> {
      let offset = 1;
      while (offset <= contentLength) {
        const length = Math.min(chunkSize, contentLength - offset + 1);
        const result: IResult<unknown> = await pool
          .request()
          .input("key", sql.NVarChar(512), key)
          .input("offset", sql.BigInt, offset)
          .input("length", sql.Int, length)
          .query(AZURE_SELECT_CHUNK_SQL);
        const rows = readRowList(result);
        const first = rows && rows.length > 0 ? rows[0] : undefined;
        const parsedChunk = assetChunkRowSchema.safeParse(first);
        const value = parsedChunk.success ? parsedChunk.data.chunk : undefined;
        const chunk = value !== undefined ? toRowBuffer(value) : null;
        if (!chunk || chunk.length === 0) {
          throw new Error(
            `Azure SQL asset ended before its declared size: ${key}`,
          );
        }

        yield chunk;
        offset += chunk.length;
      }
    }

    return {
      exists: true,
      stream: readChunks(),
      contentType: contentType ?? getContentType(key),
      contentLength,
    };
  }

  /**
   * Reads a cached or freshly generated WebP thumbnail for a hex asset.
   * 16진수 자산의 캐시된 또는 새로 생성된 WebP 썸네일을 읽는다.
   */
  async readThumbnail(
    hexPath: string,
    options: ThumbnailReadOptions = {},
  ): Promise<AssetReadResult> {
    const safeHexPath = normalizeAssetHexFilename(hexPath);
    if (!safeHexPath) return { exists: false };
    const width = normalizeThumbnailDimension(options.width);
    const height = normalizeThumbnailDimension(options.height);
    const key = hexToKey(safeHexPath);
    if (!isImageKey(key)) return this.read(hexPath);

    // Check local disk cache, then the DB thumbnail table.
    // 로컬 디스크 캐시를 먼저 확인하고 DB 썸네일 테이블을 확인한다.
    const localThumbPath = resolveThumbnailCachePath(
      this.thumbDir,
      safeHexPath,
      width,
      height,
    );
    if (!localThumbPath) return { exists: false };
    const cached = await this.readCachedAzureThumbnail({
      key,
      width,
      height,
      localThumbPath,
    });
    if (cached) return cached;

    // Generate from original. 원본에서 생성한다.
    const original = await this.read(hexPath);
    if (
      !original.exists ||
      !original.buffer ||
      original.buffer.length === 0
    ) {
      return { exists: false };
    }

    const generated = await this.persistGeneratedAzureThumbnail({
      originalBuffer: original.buffer,
      width,
      height,
      localThumbPath,
      key,
    });
    return generated ?? original;
  }

  /**
   * Checks the local disk cache and then the thumbnail table.
   * 로컬 디스크 캐시 다음 썸네일 테이블을 확인한다.
   */
  async readCachedAzureThumbnail(
    request: AzureThumbnailLookup,
  ): Promise<AssetReadResult | null> {
    const localHit = await readLocalThumbCache(
      this.thumbDir,
      request.localThumbPath,
    );
    if (localHit) return localHit;

    const pool = await this._getPool();
    const sql = this._sqlApi();
    const thumbRes: IResult<unknown> = await pool
      .request()
      .input("key", sql.NVarChar(512), request.key)
      .input("w", sql.Int, request.width)
      .input("h", sql.Int, request.height)
      .query(AZURE_SELECT_THUMBNAIL_SQL);
    return this.readDbThumbnailRow(thumbRes, request.localThumbPath);
  }

  /**
   * Reads a cached thumbnail row from the thumbnail table.
   * 썸네일 테이블에서 캐시된 썸네일 행을 읽는다.
   */
  async readDbThumbnailRow(
    result: IResult<unknown>,
    localThumbPath: string,
  ): Promise<AssetReadResult | null> {
    const rows = readRowList(result);
    if (!rows || rows.length === 0) return null;
    const parsed = assetThumbnailRowSchema.safeParse(rows[0]);
    const content = parsed.success ? parsed.data.content : undefined;
    const buffer = toRowBuffer(content);
    if (!buffer) return null;
    await cacheThumbBufferLocally(this.thumbDir, localThumbPath, buffer);
    return {
      exists: true,
      filePath: localThumbPath,
      buffer,
      contentType: "image/webp",
      contentLength: buffer.length,
    };
  }

  /**
   * Generates a thumbnail and persists it to the thumbnail table.
   * 썸네일을 생성하고 썸네일 테이블에 저장한다.
   */
  async persistGeneratedAzureThumbnail(
    request: AzureThumbnailRequest,
  ): Promise<AssetReadResult | null> {
    try {
      const thumbBuffer = await createThumbnailBuffer(
        request.originalBuffer,
        request.width,
        request.height,
      );
      if (!thumbBuffer || thumbBuffer.length === 0) return null;
      await cacheThumbBufferLocally(
        this.thumbDir,
        request.localThumbPath,
        thumbBuffer,
      );
      // Persist thumbnail to DB (best effort).
      // 썸네일을 DB에 저장한다(최선 시도).
      try {
        await this.mergeThumbnailRow(
          request.key,
          request.width,
          request.height,
          thumbBuffer,
        );
      } catch (err: unknown) {
        console.warn(
          `[AzureSqlAssetStorage] thumbnail persist failed for "${request.key}": ${errorMessage(err)}`,
        );
      }
      return {
        exists: true,
        filePath: request.localThumbPath,
        buffer: thumbBuffer,
        contentType: "image/webp",
        contentLength: thumbBuffer.length,
      };
    } catch (err: unknown) {
      console.warn(
        '[AzureSqlAssetStorage] thumbnail generation error for "%s":',
        request.key,
        err,
      );
      return null;
    }
  }

  /**
   * Upserts a thumbnail row into the thumbnail table.
   * 썸네일 테이블에 썸네일 행을 upsert한다.
   */
  async mergeThumbnailRow(
    key: string,
    width: number,
    height: number,
    thumbBuffer: Buffer,
  ): Promise<void> {
    const pool = await this._getPool();
    const sql = this._sqlApi();
    await pool
      .request()
      .input("key", sql.NVarChar(512), key)
      .input("w", sql.Int, width)
      .input("h", sql.Int, height)
      .input("content", sql.VarBinary(sql.MAX), thumbBuffer)
      .input("size", sql.BigInt, thumbBuffer.length)
      .query(AZURE_MERGE_THUMBNAIL_SQL);
  }

  /**
   * Upserts an asset file row into the asset_files table.
   * asset_files 테이블에 자산 파일 행을 upsert한다.
   */
  async _upsertFile(
    key: string,
    buffer: Buffer,
    contentType: string,
  ): Promise<void> {
    const pool = await this._getPool();
    const sql = this._sqlApi();
    await pool
      .request()
      .input("key", sql.NVarChar(512), key)
      .input("content", sql.VarBinary(sql.MAX), buffer)
      .input("content_type", sql.NVarChar(128), contentType)
      .input("size", sql.BigInt, buffer.length)
      .query(AZURE_MERGE_FILE_SQL);
  }

  /**
   * Writes an asset body and queues eager thumbnail generation.
   * 자산 본문을 기록하고 즉시 썸네일 생성을 대기시킨다.
   */
  async write(
    hexPath: string,
    content: AssetWriteContent,
  ): Promise<AssetRemovalResult> {
    const key = hexToKey(hexPath);
    const contentType = getContentType(key);
    const buffer: Buffer =
      Buffer.isBuffer(content) || content instanceof Uint8Array
        ? Buffer.from(content)
        : Buffer.from(content || "");
    await this._upsertFile(key, buffer, contentType);
    if (isImageKey(key)) {
      this._eagerGenerateThumbnail(hexPath, key, buffer).catch(() => {});
    }

    return { success: true };
  }

  /**
   * Best-effort eagerly generates and persists a thumbnail.
   * 최선 시도로 썸네일을 즉시 생성하고 저장한다.
   */
  async _eagerGenerateThumbnail(
    hexPath: string,
    key: string,
    buffer: Buffer,
    size: { width?: number; height?: number } = {},
  ): Promise<void> {
    const width = size.width ?? 128;
    const height = size.height ?? 128;
    try {
      const thumbBuffer = await createThumbnailBuffer(buffer, width, height);
      if (!thumbBuffer || thumbBuffer.length === 0) return;
      const localThumbPath = resolveThumbnailCachePath(
        this.thumbDir,
        hexPath,
        width,
        height,
      );
      if (!localThumbPath) return;
      await cacheThumbBufferLocally(this.thumbDir, localThumbPath, thumbBuffer);
      await this.mergeThumbnailRow(key, width, height, thumbBuffer);
    } catch {
      // Eager thumbnail generation is best effort.
      // 즉시 썸네일 생성은 최선 시도로 수행한다.
    }
  }

  /**
   * Streams a local file into storage through the write stream.
   * 로컬 파일을 기록 스트림을 통해 저장소로 스트리밍한다.
   */
  async writeFromPath(
    hexPath: string,
    sourcePath: string,
  ): Promise<AssetRemovalResult> {
    const writer = this.createWriteStream(hexPath);
    try {
      await pipeline(fs.createReadStream(sourcePath), writer.stream);
      await writer.done();
      await fs.promises.unlink(sourcePath).catch(() => {});
      return { success: true };
    } catch (err: unknown) {
      await writer.abort().catch(() => {});
      throw asError(err);
    }
  }

  /**
   * Opens a chunked upload stream staged under a temporary key.
   * 임시 키로 단계별 저장되는 청크 업로드 스트림을 연다.
   */
  createWriteStream(hexPath: string): AssetWriteStreamHandle {
    const key = hexToKey(hexPath);
    const contentType = getContentType(key);
    const temporaryKey = `__risu_stream/${crypto.randomUUID()}`;
    const chunkSize = 1024 * 1024;
    const passThrough = new stream.PassThrough({
      highWaterMark: chunkSize,
    });
    const uploadState: AzureUploadState = { aborted: false, initialized: false };

    const removeTemporaryRow = async (): Promise<void> => {
      if (!uploadState.initialized) return;
      const pool = await this._getPool();
      const sql = this._sqlApi();
      await removeTemporaryRowFor(pool, sql, temporaryKey);
    };

    const donePromise = (async () => {
      const pool = await this._getPool();
      const sql = this._sqlApi();
      await drainTemporaryUpload(pool, sql, {
        passThrough,
        state: uploadState,
        temporaryKey,
        key,
        contentType,
        chunkSize,
      });
      return { success: true };
    })().catch(async (err: unknown) => {
      await removeTemporaryRow().catch(() => {});
      throw asError(err);
    });

    return {
      stream: passThrough,
      done: () => donePromise,
      abort: async () => {
        uploadState.aborted = true;
        passThrough.destroy(new Error("Azure SQL asset upload aborted"));
        await donePromise.catch(() => {});
        await removeTemporaryRow().catch(() => {});
      },
    };
  }

  /**
   * Removes assets and their thumbnails from the database and cache.
   * 데이터베이스와 캐시에서 자산과 썸네일을 제거한다.
   */
  async remove(hexPaths: string | string[]): Promise<AssetRemovalResult> {
    const paths = Array.isArray(hexPaths) ? hexPaths : [hexPaths];
    if (paths.length === 0) return { success: true };

    // Clean local thumbnail cache
    await removeThumbCacheFiles(this.thumbDir, paths);

    const keys = paths.map((p) => hexToKey(p));
    const pool = await this._getPool();
    const sql = this._sqlApi();

    // Build an in-clause with parameters (avoid plain-string interpolation).
    // MSSQL doesn't support arrays natively; we emit one param per key.
    if (keys.length === 1) {
      await pool
        .request()
        .input("key", sql.NVarChar(512), keys[0])
        .query(AZURE_DELETE_FILE_SQL);
      await pool
        .request()
        .input("key", sql.NVarChar(512), keys[0])
        .query(AZURE_DELETE_THUMBNAILS_SQL);
    } else {
      const placeholders = keys.map((_key, i) => `@k${i}`).join(",");
      const req1 = pool.request();
      const req2 = pool.request();
      keys.forEach((k, i) => {
        req1.input(`k${i}`, sql.NVarChar(512), k);
        req2.input(`k${i}`, sql.NVarChar(512), k);
      });
      await req1.query(
        `DELETE FROM asset_files WHERE asset_key IN (${placeholders})`,
      );
      await req2.query(
        `DELETE FROM asset_thumbnails WHERE asset_key IN (${placeholders})`,
      );
    }
    return { success: true };
  }

  /**
   * Lists every stored asset key, honoring an optional prefix.
   * 선택적 접두사에 맞는 저장된 자산 키를 나열한다.
   */
  async list(prefix: string = ""): Promise<string[]> {
    const pool = await this._getPool();
    const result: IResult<unknown> = await pool
      .request()
      .query(AZURE_LIST_KEYS_SQL);
    const keys = collectStringColumn(result, "asset_key");
    return prefix ? keys.filter((key) => key.startsWith(prefix)) : keys;
  }

  /**
   * Reports whether a hex asset key exists in the table.
   * 16진수 자산 키가 테이블에 존재하는지 반환한다.
   */
  async exists(hexPath: string): Promise<boolean> {
    const key = hexToKey(hexPath);
    const pool = await this._getPool();
    const sql = this._sqlApi();
    const result: IResult<unknown> = await pool
      .request()
      .input("key", sql.NVarChar(512), key)
      .query(AZURE_EXISTS_SQL);
    const rows = readRowList(result);
    return Boolean(rows && rows.length > 0);
  }

  /**
   * Aggregates object count and total bytes from the asset table.
   * 자산 테이블에서 객체 수와 전체 바이트를 집계한다.
   */
  async getStats(): Promise<AssetStorageStats> {
    const pool = await this._getPool();
    const result: IResult<unknown> = await pool
      .request()
      .query(AZURE_STATS_SQL);
    const rows = readRowList(result);
    const parsed = assetStatsRowSchema.safeParse(
      rows && rows.length > 0 ? rows[0] : undefined,
    );
    const totalObjects = parsed.success ? parsed.data.total_objects : undefined;
    const totalSize = parsed.success ? parsed.data.total_size : undefined;
    return {
      storageType: "azuresql",
      bucketName: this.config.database,
      endpoint: this.config.server,
      totalObjects: Number(totalObjects) || 0,
      totalSizeBytes: Number(totalSize) || 0,
    };
  }

  /**
   * Lists every stored asset with size and modification details.
   * 모든 저장 자산의 크기와 수정 상세를 나열한다.
   */
  async getAssetDetails(): Promise<AssetDetailsReport> {
    const pool = await this._getPool();
    const result: IResult<unknown> = await pool
      .request()
      .query(AZURE_DETAILS_SQL);
    const rows = readRowList(result);
    const assets: AssetDetailsReport["assets"] = [];
    if (rows) {
      for (const row of rows) {
        const entry = toDetailEntry(row);
        if (entry) assets.push(entry);
      }
    }
    let totalSizeBytes = 0;
    for (const asset of assets) totalSizeBytes += asset.size;
    return {
      storageType: "azuresql",
      bucketName: this.config.database,
      endpoint: this.config.server,
      totalObjects: assets.length,
      totalSizeBytes,
      assets,
    };
  }

  /**
   * Upserts a migrated local file into the asset table.
   * 마이그레이션된 로컬 파일을 자산 테이블에 upsert한다.
   */
  async upsertMigratedFile(savePath: string, hexName: string): Promise<void> {
    const key = hexToKey(hexName);
    const contentType = getContentType(key);
    const data = await fs.promises.readFile(path.join(savePath, hexName));
    await this._upsertFile(key, data, contentType);
  }

  /**
   * Migrates a local directory of hex files into the asset table.
   * 16진수 파일의 로컬 디렉터리를 자산 테이블로 마이그레이션한다.
   */
  async migrateFromLocal(
    savePath: string,
    onProgress?: MigrationProgressSink,
  ): Promise<DirectoryMigrationResult> {
    return migrateLocalDirectory({
      savePath,
      onProgress,
      listExistingKeys: () => this.list(),
      uploadFile: (hexName: string) =>
        this.upsertMigratedFile(savePath, hexName),
    });
  }

  /**
   * Downloads a migrated key back into the local directory.
   * 마이그레이션된 키를 로컬 디렉터리로 다시 다운로드한다.
   */
  async downloadMigratedKey(savePath: string, key: string): Promise<boolean> {
    const hexName = keyToHex(key);
    const result = await this.read(hexName);
    if (result.exists && result.buffer) {
      await fs.promises.writeFile(
        path.join(savePath, hexName),
        result.buffer,
      );
      return true;
    }
    return false;
  }

  /**
   * Rolls the stored asset listing back into a local directory.
   * 저장된 자산 목록을 로컬 디렉터리로 롤백한다.
   */
  async rollbackToLocal(
    savePath: string,
    onProgress?: MigrationProgressSink,
  ): Promise<RollbackTransferResult> {
    return rollbackRemoteDirectory({
      savePath,
      onProgress,
      listKeys: () => this.list(),
      downloadKey: (key: string) => this.downloadMigratedKey(savePath, key),
    });
  }

  /**
   * Builds a backfill thumbnail for a key and reports its outcome.
   * 키에 대한 백필 썸네일을 생성하고 결과를 반환한다.
   */
  async azureBackfillThumbnail(
    key: string,
    hexPath: string,
  ): Promise<ThumbnailBackfillOutcome> {
    const original = await this.read(hexPath);
    if (
      !original.exists ||
      !original.buffer ||
      original.buffer.length === 0
    ) {
      return "original-missing";
    }
    const thumbBuffer = await createThumbnailBuffer(original.buffer, 128, 128);
    if (!thumbBuffer || thumbBuffer.length === 0) return "generation-failed";
    await this._eagerGenerateThumbnail(hexPath, key, thumbBuffer, {
      width: 128,
      height: 128,
    }).catch(() => {});
    const localThumbPath = path.join(
      this.thumbDir,
      `${hexPath}_128x128.webp`,
    );
    await cacheThumbBufferLocally(this.thumbDir, localThumbPath, thumbBuffer);
    return "created";
  }

  /**
   * Generates and persists missing thumbnails across the asset table.
   * 자산 테이블 전체에서 누락된 썸네일을 생성하고 저장한다.
   */
  async generateMissingThumbnails(
    onProgress?: ThumbnailProgressSink,
  ): Promise<ThumbnailBackfillResult> {
    const pool = await this._getPool();
    const imageKeys = collectStringColumn(
      await pool.request().query(AZURE_IMAGE_KEYS_SQL),
      "asset_key",
    );
    const existingThumbs = new Set(
      collectStringColumn(
        await pool.request().query(AZURE_THUMB_KEYS_SQL),
        "asset_key",
      ),
    );
    return runThumbnailBackfill({
      imageKeys,
      onProgress,
      hasExistingThumbnail: (key: string) => existingThumbs.has(key),
      attemptThumbnail: (key: string, hexPath: string) =>
        this.azureBackfillThumbnail(key, hexPath),
    });
  }
}