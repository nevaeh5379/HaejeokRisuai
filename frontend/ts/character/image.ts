import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import { InFlightGroup } from "../storage/sql/inFlight";
import { onStorageChanged } from "../storage/sql/storageEvents.svelte";
import { forageStorage, getFileSrc } from "../core/globalApi.svelte";
import { NodeStorage } from "../storage/files/nodeStorage";
import { getMimeType } from "../media/mimeType";
import { isCapacitor, isTauri } from "../core/platform";
import { asBuffer } from "../util/util";
import {
  getImageCacheLimit,
  type ImageCacheSettings,
} from "../memory/imageCacheLimits";

const characterImageSettingsInFlight = new InFlightGroup<
  string,
  {
    hideAllImages: boolean;
    lowSpecMode: boolean;
    characterImageCacheEntries?: number;
    fullResolutionImageCacheEntries?: number;
  }
>();

onStorageChanged("setting", () => {
  characterImageSettingsInFlight.clear();
});

/**
 * Reads the character image cache and visibility settings from SQL storage,
 * coalescing concurrent requests via singleflight.
 * SQL 저장소에서 캐릭터 이미지 캐시 및 표시 설정을 조회하며, 동시 요청을
 * 단일 비행(singleflight)으로 병합함.
 *
 * @returns Current image settings. 현재 이미지 설정.
 */
async function readCharacterImageSettings(): Promise<{
  hideAllImages: boolean;
  lowSpecMode: boolean;
  characterImageCacheEntries?: number;
  fullResolutionImageCacheEntries?: number;
}> {
  return characterImageSettingsInFlight.run("char-image-settings", async () => {
    const sql = await getSqlStorage();
    const settings = await sql.setting.getMany([
      "hideAllImages",
      "lowSpecMode",
      "characterImageCacheEntries",
      "fullResolutionImageCacheEntries",
    ]);
    return {
      hideAllImages: settings.hideAllImages ?? false,
      lowSpecMode: settings.lowSpecMode ?? false,
      characterImageCacheEntries: settings.characterImageCacheEntries,
      fullResolutionImageCacheEntries: settings.fullResolutionImageCacheEntries,
    };
  });
}

// Character images can be multi-megabyte blobs. Keep Map compatibility for the
// existing UI while bounding the number of decoded/object-URL resources retained
// as users browse through many characters.
class CharacterImageCache extends Map<string, string> {
  private pinnedKeys = new Map<string, number>();
  private maxEntries = getImageCacheLimit({}, "characterImageCacheEntries", isCapacitor);
  private maxFullResolution = getImageCacheLimit(
    {},
    "fullResolutionImageCacheEntries",
    isCapacitor,
  );

  /**
   * Applies cache limit settings and trims excess entries.
   * 캐시 제한 설정을 적용하고 초과 항목을 정리함.
   *
   * @param settings - Image cache settings from SQL storage. SQL 저장소의 이미지 캐시 설정.
   */
  configure(settings: ImageCacheSettings): void {
    this.maxEntries = getImageCacheLimit(
      settings,
      "characterImageCacheEntries",
      isCapacitor,
    );
    this.maxFullResolution = getImageCacheLimit(
      settings,
      "fullResolutionImageCacheEntries",
      isCapacitor,
    );
    this.trim();
  }

  private isFullResolutionKey(key: string): boolean {
    return !key.startsWith("thumb_") && !key.startsWith("display_");
  }

  private isPinned(key: string): boolean {
    return (this.pinnedKeys.get(key) ?? 0) > 0;
  }

  pin(key: string): void {
    this.pinnedKeys.set(key, (this.pinnedKeys.get(key) ?? 0) + 1);
  }

  unpin(key: string): void {
    const count = this.pinnedKeys.get(key) ?? 0;
    if (count <= 1) this.pinnedKeys.delete(key);
    else this.pinnedKeys.set(key, count - 1);
    this.trim();
  }

  private revokeIfUnused(value: string): void {
    if (!value.startsWith("blob:")) return;
    for (const other of super.values()) if (other === value) return;

    if (
      typeof URL !== "undefined" &&
      typeof URL.revokeObjectURL === "function"
    ) {
      URL.revokeObjectURL(value);
    }
  }

  override get(key: string): string | undefined {
    const value = super.get(key);
    if (value === undefined) return undefined;
    // Promote on access so frequently revisited avatars survive eviction.
    super.delete(key);
    super.set(key, value);
    return value;
  }

  override set(key: string, value: string): this {
    const previous = super.get(key);
    if (previous !== undefined) {
      super.delete(key);
      if (previous !== value) this.revokeIfUnused(previous);
    }
    super.set(key, value);
    this.trim();
    return this;
  }

  override delete(key: string): boolean {
    const value = super.get(key);
    if (value === undefined) return false;
    const deleted = super.delete(key);
    if (deleted) this.revokeIfUnused(value);
    return deleted;
  }

  override clear(): void {
    const urls = new Set<string>();
    for (const value of super.values()) {
      if (value.startsWith("blob:")) urls.add(value);
    }

    super.clear();
    this.pinnedKeys.clear();
    if (
      typeof URL !== "undefined" &&
      typeof URL.revokeObjectURL === "function"
    ) {
      for (const url of urls) URL.revokeObjectURL(url);
    }
  }

  private trim(): void {
    // Pinned entries are the currently rendered working set. They must not consume
    // the disposable full-resolution LRU budget, otherwise any newly loaded preview
    // can be inserted and immediately revoked while the UI is still using its URL.
    this.evictFullResolutionOverflow(this.maxFullResolution);
    this.evictToEntryLimit(this.maxEntries);
  }

  /**
   * Counts unpinned full-resolution entries eligible for eviction.
   * 추방 대상인 고정되지 않은 전 해상도 항목 수를 셈.
   */
  private countEvictableFullResolution(): number {
    let count = 0;
    for (const key of super.keys()) {
      if (this.isFullResolutionKey(key) && !this.isPinned(key)) {
        count += 1;
      }
    }
    return count;
  }

  /**
   * Evicts full-resolution entries beyond the full-resolution budget.
   * 전 해상도 예산을 초과하는 항목을 추방함.
   */
  private evictFullResolutionOverflow(maxFullResolution: number): void {
    // Evict items by iterating over keys directly to avoid O(n^2) time complexity
    // and massive garbage collection overhead that comes with spreading [...keys()] on every eviction.
    let evictable = this.countEvictableFullResolution();
    if (evictable <= maxFullResolution) return;
    for (const key of super.keys()) {
      if (!this.isFullResolutionKey(key) || this.isPinned(key)) continue;
      this.delete(key);
      evictable -= 1;
      if (evictable <= maxFullResolution) break;
    }
  }

  /**
   * Evicts unpinned entries until the total fits the entry budget.
   * 전체 항목 수가 예산에 맞을 때까지 고정되지 않은 항목을 추방함.
   */
  private evictToEntryLimit(maxEntries: number): void {
    for (const key of super.keys()) {
      if (this.size <= maxEntries) break;
      if (!this.isPinned(key)) this.delete(key);
    }
  }
}

export const fullImageBlobCache = new CharacterImageCache();
const characterImagePreloads = new Map<string, Promise<void>>();
const characterImageLoads = new Map<string, Promise<string>>();

export function pinCharacterImageCache(key: string): void {
  fullImageBlobCache.pin(key);
}

export function unpinCharacterImageCache(key: string): void {
  fullImageBlobCache.unpin(key);
}

export function releaseCharacterImageCache(prefix: string): void {
  for (const key of fullImageBlobCache.keys()) {
    if (key.startsWith(prefix)) fullImageBlobCache.delete(key);
  }
}

/**
 * Starts fetching and decoding a character image before a component needs it.
 * Keeping the Image instance inside the promise ensures the browser can reuse
 * the in-flight request when the same URL is applied to the chat avatar.
 */
export async function preloadCharacterImage(loc: string): Promise<void> {
  const imageSettings = await readCharacterImageSettings();
  fullImageBlobCache.configure(imageSettings);
  if (!loc || imageSettings.hideAllImages || typeof Image === "undefined") {
    return;
  }

  const existing = characterImagePreloads.get(loc);
  if (existing) return existing;

  const preload = (async () => {
    // Full-resolution card images can finish loading after the chat has
    // become interactive and then monopolize image decoding on older
    // mobile CPUs. Low-spec mode uses the same bounded thumbnail as the
    // chat message avatar, so warm that resource instead.
    const imageOptions = imageSettings.lowSpecMode
      ? { thumbnail: true }
      : undefined;
    const source = await getCharImage(loc, "plain", imageOptions);
    if (!source || source === "/none.webp") return;

    await new Promise<void>((resolve, reject) => {
      const image = new Image();
      image.decoding = "async";
      image.fetchPriority = "high";
      image.onload = () => resolve();
      image.onerror = () =>
        reject(new Error(`Failed to preload character image: ${loc}`));
      image.src = source;
    });
  })().catch(() => undefined);

  characterImagePreloads.set(loc, preload);
  void preload.finally(() => {
    if (characterImagePreloads.get(loc) === preload) {
      characterImagePreloads.delete(loc);
    }
  });
  return preload;
}

/**
 * Formats a resolved image source for the requested display type.
 * Resolve된 이미지 소스를 요청된 표시 타입에 맞게 포맷함.
 */
function formatResolvedImage(
  source: string,
  type: "plain" | "css" | "contain" | "lgcss",
): string {
  if (type === "plain") return source;
  if (type === "css") {
    return `background: url("${source}");background-size: cover;`;
  }
  if (type === "lgcss") {
    return `background: url("${source}");background-size: cover;height: 10.66rem;`;
  }
  return `background: url("${source}");background-size: contain;background-repeat: no-repeat;background-position: center;`;
}

/**
 * Returns the shared in-flight load promise for one image cache key.
 * 이미지 캐시 키별 공유 중 로딩 프로미스를 반환함.
 */
function resolveCharacterImageLoad(
  imageCacheKey: string,
  loc: string,
  options: { thumbnail?: boolean } | undefined,
): Promise<string> {
  const existing = characterImageLoads.get(imageCacheKey);
  if (existing) return existing;

  const imageLoad = getFileSrc(loc, {
    ...options,
    // Character images already live in persistent asset storage. Do not copy
    // multi-megabyte avatars into Service Worker CacheStorage again during
    // navigation; keep the decoded/object URL in the bounded memory cache.
    transient: true,
  });
  characterImageLoads.set(imageCacheKey, imageLoad);
  void imageLoad.finally(() => {
    if (characterImageLoads.get(imageCacheKey) === imageLoad) {
      characterImageLoads.delete(imageCacheKey);
    }
  });
  return imageLoad;
}

export async function getCharImage(
  loc: string,
  type: "plain" | "css" | "contain" | "lgcss",
  options?: { thumbnail?: boolean },
) {
  const imageSettings = await readCharacterImageSettings();
  fullImageBlobCache.configure(imageSettings);
  if (imageSettings.hideAllImages) {
    return type === "plain" ? "/none.webp" : "";
  }
  if (!loc) return type === "css" ? "" : null;

  const imageCacheKey = options?.thumbnail ? `thumb_${loc}` : loc;
  const cached = fullImageBlobCache.get(imageCacheKey);
  if (cached !== undefined) return formatResolvedImage(cached, type);

  const imageLoad = resolveCharacterImageLoad(imageCacheKey, loc, options);
  const fileSource = await imageLoad;
  if (fileSource) fullImageBlobCache.set(imageCacheKey, fileSource);
  return formatResolvedImage(fileSource, type);
}

export interface CharImageOptions {
  size?: "display" | "thumb" | "full";
  thumbnail?: boolean;
  width?: number;
  height?: number;
}

const NODE_IMAGE_BATCH_SIZE = 48;

export function getCharImageBatchCacheKey(
  loc: string,
  options?: CharImageOptions,
): string {
  const resolved = options ?? { size: "display" };
  const sizeKey = resolved.size ?? (resolved.thumbnail ? "thumb" : "full");
  const dimensionKey =
    resolved.width !== undefined || resolved.height !== undefined
      ? `${sizeKey}_${resolved.width ?? 0}x${resolved.height ?? 0}`
      : sizeKey;
  return `${dimensionKey}_${loc}`;
}

export async function getAssetsBatch(
  locs: string[],
  options?: CharImageOptions,
): Promise<Map<string, string>> {
  const resolved = options ?? { size: "full" };
  const size = resolved.size ?? (resolved.thumbnail ? "thumb" : "full");
  const wantsOriginal =
    size === "full" &&
    resolved.thumbnail !== true &&
    resolved.width === undefined &&
    resolved.height === undefined;

  if (!wantsOriginal) return getCharImagesBatch(locs, resolved);

  const imageSettings = await readCharacterImageSettings();
  fullImageBlobCache.configure(imageSettings);
  const result = new Map<string, string>();
  await Promise.all(
    locs.map(async (loc) => {
      if (!loc) return;
      if (imageSettings.hideAllImages) {
        result.set(loc, "/none.webp");
        return;
      }
      if (/^(https?:|data:|blob:|\/)/i.test(loc)) {
        result.set(loc, loc);
        return;
      }
      try {
        const src = await getFileSrc(loc);
        result.set(loc, src || "/none.webp");
      } catch (error) {
        console.error("Failed to load original asset", error);
        result.set(loc, "/none.webp");
      }
    }),
  );
  return result;
}

/** Context shared by the batch image loading helpers.
 * 배치 이미지 로딩 헬퍼들이 공유하는 컨텍스트. */
interface CharImageBatchContext {
  locs: string[];
  options: CharImageOptions;
  result: Map<string, string>;
}

/** Records a missing asset as the placeholder image in cache and result.
 * 없는 에셋을 캐시와 결과에 플레이스홀더 이미지로 기록함. */
function markMissingAsset(
  context: CharImageBatchContext,
  loc: string,
): void {
  const cacheKey = getCharImageBatchCacheKey(loc, context.options);
  fullImageBlobCache.set(cacheKey, "/none.webp");
  context.result.set(loc, "/none.webp");
}

/** Splits locs into cached results and the list still needing a fetch.
 * locs를 캐시된 결과와 아직 조회가 필요한 목록으로 나눔. */
function collectUncachedLocs(context: CharImageBatchContext): string[] {
  const uncached: string[] = [];
  for (const loc of context.locs) {
    if (!loc) continue;
    const cacheKey = getCharImageBatchCacheKey(loc, context.options);
    const cached = fullImageBlobCache.get(cacheKey);
    if (cached !== undefined) context.result.set(loc, cached);
    else uncached.push(loc);
  }
  return uncached;
}

/** True when the loc is already a directly usable URL.
 * loc가 이미 직접 사용 가능한 URL이면 참. */
function isDirectImageLoc(loc: string): boolean {
  return /^(https?:|data:|blob:|\/)/i.test(loc);
}

/** Caches URL-like locs as-is and records them as resolved sources.
 * URL 형태의 loc를 그대로 캐시하고 해석된 소스로 기록함. */
function cacheDirectLocs(
  locs: string[],
  context: CharImageBatchContext,
): void {
  for (const loc of locs) {
    const cacheKey = getCharImageBatchCacheKey(loc, context.options);
    fullImageBlobCache.set(cacheKey, loc);
    context.result.set(loc, loc);
  }
}

/** Computes the default width for a bulk thumbnail request.
 * 대량 썸네일 요청의 기본 너비를 계산함. */
function bulkRequestWidth(options: CharImageOptions): number | undefined {
  if (options.width !== undefined) return options.width;
  if (options.size === "display") return 512;
  if (options.size === "thumb" || options.thumbnail) return 128;
  return undefined;
}

/** Computes the default height for a bulk thumbnail request.
 * 대량 썸네일 요청의 기본 높이를 계산함. */
function bulkRequestHeight(options: CharImageOptions): number | undefined {
  if (options.height !== undefined) return options.height;
  if (options.size === "display") return 768;
  if (options.size === "thumb" || options.thumbnail) return 128;
  return undefined;
}

/** Chooses the MIME type for a bulk-loaded image buffer.
 * 대량 로딩된 이미지 버퍼의 MIME 타입을 선택함. */
function bulkImageMime(options: CharImageOptions, loc: string): string {
  if (options.size === "display" || options.size === "thumb") {
    return "image/webp";
  }
  if (options.thumbnail) return "image/webp";
  return getMimeType(loc);
}

/** Loads one NodeStorage bulk batch, recording misses on failure.
 * NodeStorage 대량 청크 하나를 로딩하며 실패 시 누락을 기록함. */
async function loadNodeStorageImageBatch(
  nodeStorage: NodeStorage,
  batch: string[],
  context: CharImageBatchContext,
): Promise<void> {
  const options = context.options;
  const bulkOpts = {
    size: options.size,
    thumbnail: options.thumbnail,
    width: bulkRequestWidth(options),
    height: bulkRequestHeight(options),
  };
  try {
    const itemsMap = await nodeStorage.getItems(batch, undefined, bulkOpts);
    for (const loc of batch) {
      const buf = itemsMap.get(loc);
      const cacheKey = getCharImageBatchCacheKey(loc, options);
      if (buf && buf.length > 0) {
        const blob = new Blob([asBuffer(buf)], { type: bulkImageMime(options, loc) });
        const blobUrl = URL.createObjectURL(blob);
        fullImageBlobCache.set(cacheKey, blobUrl);
        context.result.set(loc, blobUrl);
      } else {
        markMissingAsset(context, loc);
      }
    }
  } catch (error) {
    console.error("Failed to load character image batch", error);
    for (const loc of batch) markMissingAsset(context, loc);
  }
}

/** Loads uncached locs through the NodeStorage bulk endpoint.
 * 캐시되지 않은 loc를 NodeStorage 대량 엔드포인트로 로딩함. */
async function loadViaNodeStorageBulk(
  nodeStorage: NodeStorage,
  uncachedLocs: string[],
  context: CharImageBatchContext,
): Promise<void> {
  const directLocs = uncachedLocs.filter((loc) => isDirectImageLoc(loc));
  const assetLocs = uncachedLocs.filter(
    (loc) => !directLocs.includes(loc),
  );

  for (
    let offset = 0;
    offset < assetLocs.length;
    offset += NODE_IMAGE_BATCH_SIZE
  ) {
    const batch = assetLocs.slice(offset, offset + NODE_IMAGE_BATCH_SIZE);
    await loadNodeStorageImageBatch(nodeStorage, batch, context);
  }

  cacheDirectLocs(directLocs, context);
}

/** Builds the getFileSrc options for one fallback batch image.
 * 폴백 배치 이미지 하나의 getFileSrc 옵션을 생성함. */
function fallbackImageSrcOptions(options: CharImageOptions) {
  return {
    thumbnail: options.thumbnail === true || options.size === "thumb",
    ...(options.size === "display" ? { display: true } : {}),
    ...(options.width !== undefined ? { width: options.width } : {}),
    ...(options.height !== undefined ? { height: options.height } : {}),
    transient: true,
  };
}

/** Chooses the fallback worker count for the given load scenario.
 * 주어진 로딩 시나리오에 대한 폴백 워커 수를 선택함. */
function computeFallbackWorkerCount(
  remoteNative: boolean,
  usesNativeTransform: boolean,
  locCount: number,
): number {
  if (remoteNative) return Math.min(4, locCount);
  if (usesNativeTransform) return Math.min(3, locCount);
  return locCount;
}

/** Worker-pool fallback that loads each image through getFileSrc.
 * getFileSrc로 각 이미지를 로딩하는 워커 풀 폴백. */
async function loadViaGetFileSrc(
  uncachedLocs: string[],
  context: CharImageBatchContext,
  remoteNative: boolean,
): Promise<void> {
  const options = context.options;
  let cursor = 0;
  const usesNativeTransform =
    isCapacitor &&
    (options.thumbnail === true ||
      options.size === "thumb" ||
      options.size === "display");
  const workerCount = computeFallbackWorkerCount(
    remoteNative,
    usesNativeTransform,
    uncachedLocs.length,
  );

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < uncachedLocs.length) {
        const loc = uncachedLocs[cursor];
        cursor += 1;
        try {
          const src = await getFileSrc(loc, fallbackImageSrcOptions(options));
          const cacheKey = getCharImageBatchCacheKey(loc, options);
          if (src) {
            fullImageBlobCache.set(cacheKey, src);
            context.result.set(loc, src);
          }
        } catch (err) {
          console.error(err);
        }
      }
    }),
  );
}

/** Runs the NodeStorage bulk path, returning true when it handled the locs.
 * NodeStorage 대량 경로를 실행하고 처리하면 참을 반환함. */
async function tryNodeStorageBulkPath(
  uncachedLocs: string[],
  context: CharImageBatchContext,
  remoteNative: boolean,
): Promise<boolean> {
  // Browser/Node-hosted NodeStorage can use the streaming bulk endpoint. Native
  // remote profiles intentionally avoid it: Tauri/Capacitor HTTP transports do
  // not share the WebView's streaming/CORS semantics, so getFileSrc() fetches
  // bounded native HTTP responses and returns Blob URLs instead.
  if (
    !(forageStorage.realStorage instanceof NodeStorage) ||
    remoteNative
  ) {
    return false;
  }

  try {
    await loadViaNodeStorageBulk(
      forageStorage.realStorage,
      uncachedLocs,
      context,
    );
  } catch (error) {
    console.error("Failed to batch load character images", error);
    for (const loc of uncachedLocs) markMissingAsset(context, loc);
  }
  return true;
}

export async function getCharImagesBatch(
  locs: string[],
  options?: CharImageOptions,
): Promise<Map<string, string>> {
  const resolved = options ?? { size: "display" };
  const result = new Map<string, string>();
  if (locs.length === 0) return result;
  const imageSettings = await readCharacterImageSettings();
  fullImageBlobCache.configure(imageSettings);
  const context: CharImageBatchContext = { locs, options: resolved, result };
  if (imageSettings.hideAllImages) {
    for (const loc of locs) result.set(loc, "/none.webp");
    return result;
  }

  const uncachedLocs = collectUncachedLocs(context);
  if (uncachedLocs.length === 0) return result;

  const remoteNativeNodeStorage =
    forageStorage.realStorage instanceof NodeStorage &&
    (isTauri || isCapacitor);
  const handledByNodeStorage = await tryNodeStorageBulkPath(
    uncachedLocs,
    context,
    remoteNativeNodeStorage,
  );
  if (!handledByNodeStorage) {
    // Full-resolution Android assets now resolve to an app-owned WebView URL without
    // native decode work or a per-image Capacitor bridge call. Only transformed
    // thumbnail/display requests need bounded native workers.
    await loadViaGetFileSrc(uncachedLocs, context, remoteNativeNodeStorage);
  }

  return result;
}
