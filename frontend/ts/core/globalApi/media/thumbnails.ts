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
 * Batches thumbnail loads from node storage and caches resolved object URLs.
 * 노드 저장소에서 썸네일 로드를 배치 처리하고 해석된 object URL을 캐싱함.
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
      reject: (err?: Error | string) => void;
    }
  >();
  private queue = new Set<string>();
  private flushScheduled = false;

  load(loc: string): Promise<string> {
    if (!loc || loc === "") return Promise.resolve("");

    // 1. Memory cache hit (instant)
    if (this.cache.has(loc)) {
      const cachedUrl = this.cache.get(loc);
      if (cachedUrl && isLiveObjectUrl(cachedUrl)) {
        return Promise.resolve(cachedUrl);
      }
      // Blob behind this URL was revoked by eviction; reload it.
      if (cachedUrl) this.cache.delete(loc);
    }

    // 2. Already in-flight
    const inFlight = this.pending.get(loc);
    if (inFlight) return inFlight.promise;

    // 3. Queue for batching
    return this.enqueue(loc);
  }

  /**
   * Registers a deferred loader entry for the location and schedules a
   * batched flush for it.
   * 위치에 대한 지연 로더 항목을 등록하고 배치 flush를 예약함.
   */
  private enqueue(loc: string): Promise<string> {
    let resolveFn!: (url: string) => void;
    let rejectFn!: (err?: Error | string) => void;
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
      let rejectFn!: (err?: Error | string) => void;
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
      void this.flush();
    }, 10);
  }

  /**
   * Resolves a pending location with an empty URL, used when no node
   * thumbnail backend is available.
   * 노드 썸네일 백엔드를 사용할 수 없을 때 빈 URL로 대기 중인 위치를 해석함.
   */
  private resolveEmpty(loc: string): void {
    const pendingItem = this.pending.get(loc);
    this.pending.delete(loc);
    pendingItem?.resolve("");
  }

  /**
   * Resolves a pending location with the `/none.webp` placeholder and caches
   * that placeholder for future loads.
   * `/none.webp` 자리표시자로 대기 중인 위치를 해석하고 해당
   * 자리표시자를 향후 로드를 위해 캐싱함.
   */
  private resolveMissing(loc: string): void {
    const pendingItem = this.pending.get(loc);
    this.pending.delete(loc);
    this.cacheWeights.set(loc, 1);
    this.cache.set(loc, "/none.webp");
    pendingItem?.resolve("/none.webp");
  }

  /**
   * Creates a tracked object URL from thumbnail bytes and resolves the
   * pending location with it.
   * 썸네일 바이트로부터 추적된 object URL을 생성하고 대기 중인 위치를
   * 해당 URL로 해석함.
   */
  private resolveLoaded(loc: string, buf: Buffer): void {
    const blob = new Blob([new Uint8Array(buf)], { type: "image/webp" });
    const blobUrl = URL.createObjectURL(blob);
    trackObjectUrl(blobUrl);
    this.cacheWeights.set(loc, buf.byteLength);
    this.cache.set(loc, blobUrl);
    const pendingItem = this.pending.get(loc);
    this.pending.delete(loc);
    pendingItem?.resolve(blobUrl);
  }

  /**
   * Loads one chunk of a thumbnail batch from node storage and resolves each
   * location with its bytes or the missing placeholder.
   * 노드 저장소에서 썸네일 배치의 한 청크를 로드하고 각 위치를 바이트
   * 또는 누락 자리표시자로 해석함.
   */
  private async flushNodeChunk(
    nodeStorage: NodeStorage,
    keys: string[],
  ): Promise<void> {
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
      if (buf && buf.length > 0) this.resolveLoaded(loc, buf);
      else this.resolveMissing(loc);
    }
  }

  /**
   * Runs the queued thumbnail batch, in chunks of 48 keys when a node
   * storage backend is active.
   * 노드 저장소 백엔드가 활성화된 경우 48개 키 단위로 큐에 대기 중인
   * 썸네일 배치를 실행함.
   */
  private async runFlushBatch(batchKeys: string[]): Promise<void> {
    const nodeStorage = forageStorage.realStorage;
    if (!(nodeStorage instanceof NodeStorage)) {
      for (const loc of batchKeys) this.resolveEmpty(loc);
      return;
    }

    const maxBatchSize = 48;
    for (
      let offset = 0;
      offset < batchKeys.length;
      offset += maxBatchSize
    ) {
      const keys = batchKeys.slice(offset, offset + maxBatchSize);
      await this.flushNodeChunk(nodeStorage, keys);
    }
  }

  private async flush() {
    this.flushScheduled = false;
    if (this.queue.size === 0) return;

    const batchKeys = Array.from(this.queue);
    this.queue.clear();

    try {
      await this.runFlushBatch(batchKeys);
    } catch {
      for (const loc of batchKeys) this.resolveMissing(loc);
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
        img
          .decode()
          .then(done)
          .catch(() => {
            /* fall back to load event */
          });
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
  let encoded = Buffer.from(loc, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
  while (encoded.endsWith("=")) encoded = encoded.slice(0, -1);
  return encoded;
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

/**
 * Shape of the native thumbnail preparation summary returned when no
 * preparation work is possible.
 * 준비 작업이 없을 때 반환되는 네이티브 썸네일 준비 요약의 형태.
 */
type NativeThumbnailSummary = {
  total: number;
  created: number;
  cached: number;
  missing: number;
  failed: number;
  ready: string[];
};

export async function prepareNativeThumbnails(
  keys: string[],
  maxWidth = 128,
  maxHeight = 128,
): Promise<NativeThumbnailSummary> {
  if (!isCapacitor || !nativeImage || keys.length === 0) {
    const empty: NativeThumbnailSummary = {
      total: 0,
      created: 0,
      cached: 0,
      missing: 0,
      failed: 0,
      ready: [],
    };
    return empty;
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
