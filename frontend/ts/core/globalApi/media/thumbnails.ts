import { registerPlugin } from "@capacitor/core";
import { isCapacitor } from "../../platform";
import { BoundedCache } from "../../../memory/boundedCache";
import { getImageCacheLimit } from "../../../memory/imageCacheLimits";
import { NodeStorage } from "../../../storage/files/nodeStorage";
import { forageStorage } from "../storage";
import {
  isLiveObjectUrl,
  revokeObjectUrl,
  trackObjectUrl,
} from "./blobUrls";

export interface NativeImagePlugin {
  readThumbnail(options: {
    key: string;
    maxWidth: number;
    maxHeight: number;
  }): Promise<{ path: string; bytes: number; mimeType: string }>;
  prepareThumbnails(options: {
    keys: string[];
    maxWidth: number;
    maxHeight: number;
  }): Promise<{
    total: number;
    created: number;
    cached: number;
    missing: number;
    failed: number;
    ready: string[];
  }>;
}

export const nativeImage = isCapacitor
  ? registerPlugin<NativeImagePlugin>("NativeImage")
  : undefined;

export const tauriThumbnailUrls = new BoundedCache<string, string>({
  maxEntries: () =>
    getImageCacheLimit({}, "thumbnailCacheEntries", isCapacitor),
  onEvict: revokeObjectUrl,
});

/**
 * Gets the source URL of a file.
 *
 * @param {string} loc - The location of the file.
 * @returns {Promise<string>} - A promise that resolves to the source URL of the file.
 */
class ThumbnailBatchLoader {
  private cacheWeights = new Map<string, number>();
  private cache = new BoundedCache<string, string>({
    maxEntries: () =>
      getImageCacheLimit({}, "thumbnailCacheEntries", isCapacitor),
    maxWeight: () =>
      getImageCacheLimit({}, "thumbnailCacheSizeMB", isCapacitor) *
      1024 *
      1024,
    weigh: (_url, loc) => this.cacheWeights.get(loc) ?? 1,
    onEvict: (url, loc) => {
      this.cacheWeights.delete(loc);
      revokeObjectUrl(url);
    },
  });
  private pending = new Map<
    string,
    {
      promise: Promise<string>;
      resolve: (url: string) => void;
      reject: (err: any) => void;
    }
  >();
  private queue = new Set<string>();
  private flushScheduled = false;

  load(loc: string): Promise<string> {
    if (!loc || loc === "") return Promise.resolve("");

    // 1. Memory cache hit (instant)
    if (this.cache.has(loc)) {
      const cachedUrl = this.cache.get(loc)!;
      if (!isLiveObjectUrl(cachedUrl))
      // Blob behind this URL was revoked by eviction; reload it.
      {
        this.cache.delete(loc);
      } else return Promise.resolve(cachedUrl);
    }

    // 2. Already in-flight
    if (this.pending.has(loc)) return this.pending.get(loc)!.promise;

    // 3. Queue for batching
    let resolveFn!: (url: string) => void;
    let rejectFn!: (err: any) => void;
    const promise = new Promise<string>((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });

    this.pending.set(loc, { promise, resolve: resolveFn, reject: rejectFn });
    this.queue.add(loc);
    this.scheduleFlush();

    return promise;
  }

  preload(keys: string[]) {
    const toLoad = keys.filter(
      (k) => k && !this.cache.has(k) && !this.pending.has(k),
    );
    if (toLoad.length === 0) return;

    for (const loc of toLoad) {
      let resolveFn!: (url: string) => void;
      let rejectFn!: (err: any) => void;
      const promise = new Promise<string>((resolve, reject) => {
        resolveFn = resolve;
        rejectFn = reject;
      });
      this.pending.set(loc, { promise, resolve: resolveFn, reject: rejectFn });
      this.queue.add(loc);
    }
    this.scheduleFlush();
  }

  private scheduleFlush() {
    if (this.flushScheduled) return;
    this.flushScheduled = true;

    // Debounce window (10ms) to coalesce all components mounting in this tick
    setTimeout(() => {
      this.flush();
    }, 10);
  }

  private async flush() {
    this.flushScheduled = false;
    if (this.queue.size === 0) return;

    const batchKeys = Array.from(this.queue);
    this.queue.clear();

    try {
      if (forageStorage.realStorage instanceof NodeStorage) {
        const nodeStorage = forageStorage.realStorage as NodeStorage;
        const maxBatchSize = 48;
        for (
          let offset = 0;
          offset < batchKeys.length;
          offset += maxBatchSize
        ) {
          const keys = batchKeys.slice(offset, offset + maxBatchSize);
          let results = new Map<string, Buffer>();
          try {
            results = await nodeStorage.getItems(keys, undefined, {
              thumbnail: true,
            });
          } catch (error) {
            console.error("Failed to load thumbnail batch", error);
          }

          for (const loc of keys) {
            const buf = results.get(loc);
            const pendingItem = this.pending.get(loc);
            if (buf && buf.length > 0) {
              const blob = new Blob([buf as any], { type: "image/webp" });
              const blobUrl = URL.createObjectURL(blob);
              trackObjectUrl(blobUrl);
              this.cacheWeights.set(loc, buf.byteLength);
              this.cache.set(loc, blobUrl);
              pendingItem?.resolve(blobUrl);
            } else {
              this.cacheWeights.set(loc, 1);
              this.cache.set(loc, "/none.webp");
              pendingItem?.resolve("/none.webp");
            }
            this.pending.delete(loc);
          }
        }
      } else {
        for (const loc of batchKeys) {
          const pendingItem = this.pending.get(loc);
          this.pending.delete(loc);
          pendingItem?.resolve("");
        }
      }
    } catch (err) {
      for (const loc of batchKeys) {
        const pendingItem = this.pending.get(loc);
        this.pending.delete(loc);
        this.cacheWeights.set(loc, 1);
        this.cache.set(loc, "/none.webp");
        pendingItem?.resolve("/none.webp");
      }
    }
  }

  invalidate(loc?: string) {
    if (loc) {
      this.cache.delete(loc);
      this.pending.delete(loc);
      this.queue.delete(loc);
    } else {
      this.cache.clear();
      this.cacheWeights.clear();
      this.pending.clear();
      this.queue.clear();
    }
  }
}

export const thumbnailBatchLoader = new ThumbnailBatchLoader();

export function preloadThumbnails(keys: string[]) {
  thumbnailBatchLoader.preload(keys);
}

/**
 * Pre-decode thumbnails so scrolling paints already-decoded bitmaps instead
 * of triggering decode work mid-scroll. Resolves every batch-loaded blob URL
 * through `img.decode()` on the main thread scheduler, spaced with
 * requestAnimationFrame-ish yielding to avoid blocking the UI.
 */
export async function preloadThumbnailsDecoded(keys: string[]) {
  for (const key of keys) {
    const url = await thumbnailBatchLoader.load(key).catch(() => "");
    if (!url || url === "/none.webp" || !url.startsWith("blob:")) continue;
    try {
      await new Promise<void>((resolve, reject) => {
        const img = new Image();
        img.decoding = "async";
        img.src = url;
        const done = () => resolve();
        img.onload = done;
        img.onerror = () => reject(new Error("decode warm failed"));
        // decode() keeps the decoded bitmap in the image cache without
        // attaching the element to the DOM.
        const decoded = (
          img as HTMLImageElement & {
            decode?: () => Promise<void>;
          }
        ).decode?.();
        if (decoded) {
          decoded.then(done).catch(() => {
            /* fall back to load event */
          });
        }
      });
      // Yield between decodes so we never monopolize the main thread.
      await new Promise((resolve) => setTimeout(resolve, 0));
    } catch {
      // Best-effort warmup; ignore individual failures.
    }
  }
}

const preparedNativeThumbnailKeys = new BoundedCache<string, true>({
  maxEntries: 32768,
});

function nativeThumbnailCacheKey(loc: string, width: number, height: number) {
  return `${width}x${height}:${loc}`;
}

export function encodeNativeAssetKey(loc: string) {
  return Buffer.from(loc, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function getPreparedNativeThumbnailSrc(
  loc: string,
  width = 128,
  height = 128,
): string | undefined {
  if (
    !isCapacitor ||
    !preparedNativeThumbnailKeys.get(
      nativeThumbnailCacheKey(loc, width, height),
    )
  ) {
    return undefined;
  }

  return `/_risu_thumb_/${width}x${height}/${encodeNativeAssetKey(loc)}`;
}

export async function prepareNativeThumbnails(
  keys: string[],
  maxWidth = 128,
  maxHeight = 128,
) {
  if (!isCapacitor || !nativeImage || keys.length === 0) {
    return {
      total: 0,
      created: 0,
      cached: 0,
      missing: 0,
      failed: 0,
      ready: [] as string[],
    };
  }

  const result = await nativeImage.prepareThumbnails({
    keys,
    maxWidth,
    maxHeight,
  });
  for (const loc of result.ready) {
    preparedNativeThumbnailKeys.set(
      nativeThumbnailCacheKey(loc, maxWidth, maxHeight),
      true,
    );
  }

  return result;
}

export function invalidateThumbnailCache(loc?: string) {
  thumbnailBatchLoader.invalidate(loc);
}
