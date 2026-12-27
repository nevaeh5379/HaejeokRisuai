import fs from "node:fs";
import * as path from "path";
import { getContentType, detectFileContentType } from "./assetContentTypes.ts";
import {
  createThumbnailBuffer,
  removeThumbnailsForHex,
} from "./assetThumbnails.ts";
import {
  hexToKey,
  isHex,
  isImageKey,
  normalizeAssetHexFilename,
  normalizeThumbnailDimension,
  resolveAssetHexPath,
  resolveThumbnailCachePath,
} from "./assetKeyPaths.ts";
import type {
  AssetDetailsReport,
  AssetRemovalResult,
  AssetStorageStats,
  AssetWriteContent,
  AssetWriteStreamHandle,
  ThumbnailReadOptions,
} from "./assetStorageTypes.ts";
import type { AssetReadResult } from "../../serverTypes.ts";

/** Local filesystem asset storage backend. 로컬 파일시스템 자산 저장소 백엔드. */
export class LocalFsStorage {
  /** Discriminant storage type identifier. 저장소 타입 식별자. */
  readonly type = "fs";

  /** Root directory holding the asset files. 자산 파일을 저장하는 루트 디렉터리. */
  savePath: string;

  /** Creates a local filesystem storage root. 로컬 파일시스템 저장소 루트를 생성한다. */
  constructor(savePath: string) {
    this.savePath = savePath;
  }

  /** Ensures the storage root directory exists. 저장소 루트 디렉터리가 존재하도록 보장한다. */
  init(): Promise<void> {
    if (!fs.existsSync(this.savePath)) {
      fs.mkdirSync(this.savePath, { recursive: true });
    }
    return Promise.resolve();
  }

  /**
   * Reads a hex asset from disk with a lazy validated read stream.
   * 지연 검증 읽기 스트림으로 디스크에서 16진수 자산을 읽는다.
   */
  async read(hexPath: string): Promise<AssetReadResult> {
    const rootPath = path.resolve(this.savePath);
    const rootPrefix = path.join(rootPath, path.sep);
    const fullPath = resolveAssetHexPath(rootPath, hexPath);
    if (!fullPath) return { exists: false };

    if (!fs.existsSync(fullPath)) return { exists: false };

    const key = hexToKey(hexPath);
    const stat = await fs.promises.stat(fullPath);
    const extensionContentType = getContentType(key);
    const contentType = isImageKey(key)
      ? await detectFileContentType(fullPath, extensionContentType, stat.size)
      : extensionContentType;
    let cachedStream: fs.ReadStream | undefined;
    return {
      exists: true,
      filePath: fullPath,
      get stream(): fs.ReadStream {
        if (!cachedStream) {
          // Validate in the lazy getter as well, immediately before opening the file.
          if (!fullPath.startsWith(rootPrefix) || fullPath === rootPath) {
            throw new Error("Asset path is outside the storage directory");
          }

          const created = fs.createReadStream(fullPath);
          created.on("error", () => {});
          cachedStream = created;
        }
        return cachedStream;
      },
      contentLength: stat.size,
      contentType,
    };
  }

  /** Opens a hex asset as a read result (same as `read` for local files). 16진수 자산을 읽기 결과로 연다(로컬 파일에서는 `read`와 동일). */
  async openReadStream(hexPath: string): Promise<AssetReadResult> {
    return this.read(hexPath);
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

    const thumbDir = path.join(this.savePath, "__thumbs");
    const thumbPath = resolveThumbnailCachePath(
      thumbDir,
      safeHexPath,
      width,
      height,
    );
    if (thumbPath !== null && fs.existsSync(thumbPath)) {
      const stat = await fs.promises.stat(thumbPath);
      return {
        exists: true,
        filePath: thumbPath,
        contentLength: stat.size,
        contentType: "image/webp",
      };
    }

    const original = await this.read(hexPath);
    if (!original.exists) return { exists: false };
    const originalPath = original.filePath;
    if (originalPath === undefined) return original;

    const generated = await this.generateLocalThumbnail(
      originalPath,
      thumbPath,
      width,
      height,
    );
    return generated ?? original;
  }

  /** Generates and caches a local WebP thumbnail on a best-effort basis. 로컬 WebP 썸네일을 최선 시도로 생성하고 캐시한다. */
  async generateLocalThumbnail(
    originalPath: string,
    thumbPath: string | null,
    width: number,
    height: number,
  ): Promise<AssetReadResult | null> {
    if (thumbPath === null) return null;
    const thumbDir = path.join(this.savePath, "__thumbs");
    try {
      const originalBuffer = await fs.promises.readFile(originalPath);
      const thumbBuffer = await createThumbnailBuffer(
        originalBuffer,
        width,
        height,
      );
      if (!thumbBuffer) return null;
      if (!fs.existsSync(thumbDir)) {
        fs.mkdirSync(thumbDir, { recursive: true });
      }

      await fs.promises.writeFile(thumbPath, thumbBuffer);
      return {
        exists: true,
        filePath: thumbPath,
        buffer: thumbBuffer,
        contentLength: thumbBuffer.length,
        contentType: "image/webp",
      };
    } catch {
      // Fall back to original if thumbnail creation fails.
      // 썸네일 생성 실패 시 원본으로 폴백한다.
      return null;
    }
  }

  /**
   * Writes a hex asset buffer and refreshes its thumbnail asynchronously.
   * 16진수 자산 버퍼를 기록하고 썸네일을 비동기로 갱신한다.
   */
  async write(
    hexPath: string,
    content: AssetWriteContent,
  ): Promise<AssetRemovalResult> {
    const safeHexPath = normalizeAssetHexFilename(hexPath);
    const fullPath = resolveAssetHexPath(this.savePath, safeHexPath);
    if (!fullPath || !safeHexPath) throw new Error("Invalid asset path");
    await fs.promises.writeFile(fullPath, content);
    const key = hexToKey(safeHexPath);
    if (isImageKey(key)) {
      const thumbSource: Buffer = Buffer.isBuffer(content)
        ? content
        : Buffer.from(content);
      createThumbnailBuffer(thumbSource, 128, 128)
        .then(async (thumbBuffer) => {
          if (thumbBuffer) {
            const thumbDir = path.join(this.savePath, "__thumbs");
            if (!fs.existsSync(thumbDir)) {
              fs.mkdirSync(thumbDir, { recursive: true });
            }

            const thumbPath = resolveThumbnailCachePath(
              thumbDir,
              safeHexPath,
              128,
              128,
            );
            if (thumbPath) await fs.promises.writeFile(thumbPath, thumbBuffer);
          }
        })
        .catch(() => {});
    }

    return { success: true };
  }

  /**
   * Moves a source file into storage and regenerates its thumbnail.
   * 소스 파일을 저장소로 이동시키고 썸네일을 다시 생성한다.
   */
  async writeFromPath(
    hexPath: string,
    sourcePath: string,
  ): Promise<AssetRemovalResult> {
    const safeHexPath = normalizeAssetHexFilename(hexPath);
    const fullPath = resolveAssetHexPath(this.savePath, safeHexPath);
    if (!fullPath || !safeHexPath) throw new Error("Invalid asset path");
    try {
      await fs.promises.rename(sourcePath, fullPath);
    } catch {
      await fs.promises.copyFile(sourcePath, fullPath);
      await fs.promises.unlink(sourcePath).catch(() => {});
    }
    const thumbDir = path.join(this.savePath, "__thumbs");
    await removeThumbnailsForHex(thumbDir, safeHexPath);
    const key = hexToKey(safeHexPath);
    if (isImageKey(key)) {
      fs.promises
        .readFile(fullPath)
        .then((data) => createThumbnailBuffer(data, 128, 128))
        .then(async (thumbBuffer) => {
          if (thumbBuffer) {
            if (!fs.existsSync(thumbDir)) {
              fs.mkdirSync(thumbDir, { recursive: true });
            }

            const thumbPath = resolveThumbnailCachePath(
              thumbDir,
              safeHexPath,
              128,
              128,
            );
            if (thumbPath) await fs.promises.writeFile(thumbPath, thumbBuffer);
          }
        })
        .catch(() => {});
    }

    return { success: true };
  }

  /**
   * Opens a write stream for a hex asset and refreshes thumbnails when done.
   * 16진수 자산의 기록 스트림을 열고 완료 시 썸네일을 갱신한다.
   */
  createWriteStream(hexPath: string): AssetWriteStreamHandle {
    const safeHexPath = normalizeAssetHexFilename(hexPath);
    const fullPath = resolveAssetHexPath(this.savePath, safeHexPath);
    if (!fullPath || !safeHexPath) throw new Error("Invalid asset path");
    const fileStream = fs.createWriteStream(fullPath);
    let opened = false;
    let failure: Error | undefined;
    fileStream.once("open", () => { opened = true; });
    fileStream.on("error", (error) => { failure = error; });
    const closed = new Promise<void>((resolve) => {
      fileStream.once("close", resolve);
    });
    return {
      stream: fileStream,
      done: async () => {
        await closed;
        if (failure) throw failure;
        if (!fileStream.writableFinished) throw new Error("Asset write aborted");
        await removeThumbnailsForHex(path.join(this.savePath, "__thumbs"), safeHexPath);
        return { success: true };
      },
      abort: async () => {
        fileStream.destroy();
        await closed;
        if (opened) await fs.promises.rm(fullPath, { force: true });
      },
    };
  }

  /**
   * Removes one or more hex assets together with their cached thumbnails.
   * 하나 이상의 16진수 자산과 캐시된 썸네일을 함께 제거한다.
   */
  async remove(hexPaths: string | string[]): Promise<AssetRemovalResult> {
    const paths = Array.isArray(hexPaths) ? hexPaths : [hexPaths];
    const thumbDir = path.join(this.savePath, "__thumbs");
    for (const hexPath of paths) {
      const safeHexPath = normalizeAssetHexFilename(hexPath);
      const fullPath = resolveAssetHexPath(this.savePath, safeHexPath);
      if (!fullPath || !safeHexPath) continue;
      try {
        if (fs.existsSync(fullPath)) await fs.promises.rm(fullPath);
      } catch {
        // Ignore removal errors if file is absent.
        // 파일이 없는 경우 제거 오류를 무시한다.
      }
      await removeThumbnailsForHex(thumbDir, safeHexPath);
    }
    return { success: true };
  }

  /** Lists decoded asset keys under the storage root, honoring a prefix. 저장소 루트 아래의 자산 키를 접두사 필터와 함께 나열한다. */
  async list(prefix: string = ""): Promise<string[]> {
    if (!fs.existsSync(this.savePath)) return [];

    const entries = await fs.promises.readdir(this.savePath);
    const result: string[] = [];
    for (const entry of entries) {
      if (entry.startsWith("__")) continue;

      if (isHex(entry)) {
        const key = hexToKey(entry);
        if (!prefix || key.startsWith(prefix)) result.push(key);
      }
    }
    return result;
  }

  /** Reports whether a joined asset path exists on disk. 결합된 자산 경로가 디스크에 존재하는지 반환한다. */
  exists(hexPath: string): Promise<boolean> {
    return Promise.resolve(
      fs.existsSync(path.join(this.savePath, hexPath)),
    );
  }

  /** Aggregates object count and total bytes of the storage root. 저장소 루트의 객체 수와 전체 바이트를 집계한다. */
  async getStats(): Promise<AssetStorageStats> {
    if (!fs.existsSync(this.savePath)) {
      return { totalObjects: 0, totalSizeBytes: 0 };
    }

    const entries = await fs.promises.readdir(this.savePath);
    let totalObjects = 0;
    let totalSizeBytes = 0;
    for (const entry of entries) {
      if (entry.startsWith("__")) continue;
      try {
        const stat = await fs.promises.stat(
          path.join(this.savePath, entry),
        );
        if (stat.isFile()) {
          totalObjects++;
          totalSizeBytes += stat.size;
        }
      } catch {
        // Ignore stat errors. stat 오류를 무시한다.
      }
    }
    return {
      storageType: "fs",
      totalObjects,
      totalSizeBytes,
    };
  }

  /** Lists every stored asset with size and modification time details. 모든 저장 자산의 크기와 수정 시간 상세를 나열한다. */
  async getAssetDetails(): Promise<AssetDetailsReport> {
    if (!fs.existsSync(this.savePath)) {
      return {
        storageType: "fs",
        totalObjects: 0,
        totalSizeBytes: 0,
        assets: [],
      };
    }

    const entries = await fs.promises.readdir(this.savePath);
    const assets: AssetDetailsReport["assets"] = [];
    let totalSizeBytes = 0;
    for (const entry of entries) {
      if (entry.startsWith("__") || !isHex(entry)) continue;
      try {
        const fullPath = path.join(this.savePath, entry);
        const stat = await fs.promises.stat(fullPath);
        if (stat.isFile()) {
          const key = hexToKey(entry);
          assets.push({
            key,
            size: stat.size,
            mtime: stat.mtimeMs,
          });
          totalSizeBytes += stat.size;
        }
      } catch {
        // Ignore stat error. stat 오류를 무시한다.
      }
    }
    return {
      storageType: "fs",
      totalObjects: assets.length,
      totalSizeBytes,
      assets,
    };
  }

  /** Deletes every local asset file and reports freed bytes. 모든 로컬 자산 파일을 삭제하고 해제된 바이트를 반환한다. */
  async cleanLocalAssets(): Promise<{ deleted: number; freedBytes: number }> {
    if (!fs.existsSync(this.savePath)) return { deleted: 0, freedBytes: 0 };

    const entries = await fs.promises.readdir(this.savePath);
    let deleted = 0;
    let freedBytes = 0;
    for (const entry of entries) {
      if (entry.startsWith("__") || !isHex(entry)) continue;
      try {
        const fullPath = path.join(this.savePath, entry);
        const stat = await fs.promises.stat(fullPath);
        if (stat.isFile()) {
          await fs.promises.unlink(fullPath);
          deleted++;
          freedBytes += stat.size;
        }
      } catch {
        // Ignore unlink error. unlink 오류를 무시한다.
      }
    }
    return { deleted, freedBytes };
  }
}