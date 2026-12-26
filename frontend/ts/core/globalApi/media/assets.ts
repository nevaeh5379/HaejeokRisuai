import { BaseDirectory, readFile } from "@tauri-apps/plugin-fs";
import { convertFileSrc } from "@tauri-apps/api/core";
import { appDataDir, join } from "@tauri-apps/api/path";
import { v4 as uuidv4 } from "uuid";
import { Capacitor } from "@capacitor/core";
import { Semaphore } from "../../../util/util";
import { hasher } from "../../../util/hash";
import { isCapacitor, isTauri, isNodeServer } from "../../platform";
import { NodeStorage } from "../../../storage/files/nodeStorage";
import { TauriAssetStorage } from "../../../storage/files/tauriAssetStorage";
import { generateClientThumbnail } from "../../../media/thumbnail";
import { getMimeType } from "../../../media/mimeType";
import { BoundedCache } from "../../../memory/boundedCache";
import { getImageCacheLimit } from "../../../memory/imageCacheLimits";
import { forageStorage } from "../storage";
import {
  isLiveObjectUrl,
  revokeObjectUrl,
  trackObjectUrl,
} from "./blobUrls";
import {
  encodeNativeAssetKey,
  getPreparedNativeThumbnailSrc,
  invalidateThumbnailCache,
  nativeImage,
  tauriThumbnailUrls,
  thumbnailBatchLoader,
} from "./thumbnails";

type AssetSrcOptions = {
  thumbnail?: boolean;
  display?: boolean;
  transient?: boolean;
  width?: number;
  height?: number;
};

type BrowserAssetRequest = {
  cacheKey: string;
  loc: string;
  options?: AssetSrcOptions;
  isThumb: boolean;
  isDisplay: boolean;
  isTransient: boolean;
};

const pathCache = new BoundedCache<string, string>({
  maxEntries: 1024,
});

const registeredSwCaches = new BoundedCache<string, true>({
  maxEntries: 4096,
});
const swRegistrationPromises = new Map<string, Promise<void>>();
const browserAssetWeights = new Map<string, number>();
const browserAssetUrls = new BoundedCache<string, string>({
  maxEntries: () =>
    getImageCacheLimit({}, "assetCacheEntries", isCapacitor),
  maxWeight: () =>
    getImageCacheLimit({}, "assetCacheSizeMB", isCapacitor) *
    1024 *
    1024,
  weigh: (_url, key) => browserAssetWeights.get(key) ?? 1,
  onEvict: (url, key) => {
    browserAssetWeights.delete(key);
    revokeObjectUrl(url);
  },
});

const remoteNativeAssetSemaphore = new Semaphore(4);
const remoteNativeAssetLoads = new Map<string, Promise<string>>();

let appDataDirPath = "";
let usingSw = false;

export function setUsingSw(value: boolean) {
  usingSw = value;
}

/**
 * Reads an asset by key and narrows the storage result into bytes, returning
 * null when the stored value is not a byte array.
 * 키로 에셋을 읽고 저장소 결과를 바이트로 좁혀 바이트 배열이 아니면 null을 반환함.
 */
async function getAssetBytes(
  key: string,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const value: unknown = await forageStorage.getItem(key);
  return value instanceof Uint8Array ? new Uint8Array(value) : null;
}

/**
 * Maps the thumbnail/display flags onto the node storage size selector.
 * 썸네일/디스플레이 플래그를 노드 저장소 크기 선택기에 매핑함.
 */
function resolveNativeItemSize(options?: AssetSrcOptions): "display" | "thumb" | "full" {
  if (options?.display) return "display";
  if (options?.thumbnail) return "thumb";
  return "full";
}

/**
 * Loads one remote native asset item into a tracked object URL and caches it
 * when the request is not transient.
 * 하나의 원격 네이티브 에셋 항목을 추적된 object URL로 로드하고 요청이
 * 일회성이 아닐 때 캐싱함.
 */
async function loadRemoteNativeAsset(
  storage: NodeStorage,
  loc: string,
  cacheKey: string,
  options?: AssetSrcOptions,
): Promise<string> {
  const item = await storage.getItemWithMetadata(loc, {
    thumbnail: options?.thumbnail === true,
    size: resolveNativeItemSize(options),
    width: options?.width,
    height: options?.height,
  });
  if (!item) return "";
  const blob = new Blob([new Uint8Array(item.data)], {
    type: item.contentType,
  });
  const url = URL.createObjectURL(blob);
  trackObjectUrl(url);
  if (!options?.transient) {
    browserAssetWeights.set(cacheKey, item.data.byteLength);
    browserAssetUrls.set(cacheKey, url);
  }
  return url;
}

async function getRemoteNativeNodeAssetSrc(
  storage: NodeStorage,
  loc: string,
  cacheKey: string,
  options?: AssetSrcOptions,
): Promise<string> {
  if (!options?.transient) {
    const cached = browserAssetUrls.get(cacheKey);
    if (cached && isLiveObjectUrl(cached)) return cached;
    if (cached) browserAssetUrls.delete(cacheKey);
  }

  const existing = remoteNativeAssetLoads.get(cacheKey);
  if (existing) return await existing;

  const load = (async () => {
    await remoteNativeAssetSemaphore.acquire();
    try {
      return await loadRemoteNativeAsset(storage, loc, cacheKey, options);
    } finally {
      remoteNativeAssetSemaphore.release();
    }
  })();
  remoteNativeAssetLoads.set(cacheKey, load);
  try {
    return await load;
  } finally {
    if (remoteNativeAssetLoads.get(cacheKey) === load) {
      remoteNativeAssetLoads.delete(cacheKey);
    }
  }
}

/**
 * Computes the resize suffix for Capacitor thumbnail/display requests.
 * Capacitor 썸네일/디스플레이 요청에 대한 리사이즈 접미사를 계산함.
 */
function resolveResizeKey(
  isThumb: boolean,
  isDisplay: boolean,
  options?: AssetSrcOptions,
): string {
  const width = options?.width;
  const height = options?.height;
  const needsResize = isCapacitor && (isThumb || isDisplay);
  const hasSize = width !== undefined || height !== undefined;
  if (!needsResize || !hasSize) return "";
  return `_${width ?? 0}x${height ?? 0}`;
}

/**
 * Computes the cache variant key for a location, including the Capacitor
 * resize suffix when thumbnail or display sizing is requested.
 * 위치의 캐시 변형 키를 계산하고, 썸네일 또는 디스플레이 크기 조정이
 * 요청되면 Capacitor 리사이즈 접미사를 포함함.
 */
function resolveCacheVariantKey(
  loc: string,
  options?: AssetSrcOptions,
): string {
  const isThumb = options?.thumbnail ?? false;
  const isDisplay = options?.display ?? false;
  const resizeKey = resolveResizeKey(isThumb, isDisplay, options);
  if (isThumb) return `thumb${resizeKey}_${loc}`;
  if (isDisplay) return `display${resizeKey}_${loc}`;
  return loc;
}

/**
 * Resolves an asset location served by the Tauri app-data asset storage,
 * generating and caching thumbnails for `assets/` locations when possible.
 * Tauri 앱 데이터 에셋 저장소가 제공하는 에셋 위치를 해석하고, 가능한
 * 경우 `assets/` 위치의 썸네일을 생성해 캐싱함.
 */
async function getTauriAssetSrc(
  loc: string,
  isThumb: boolean,
): Promise<string> {
  if (!loc.startsWith("assets")) return convertFileSrc(loc);
  if (appDataDirPath === "") appDataDirPath = await appDataDir();

  const cached = isThumb ? tauriThumbnailUrls.get(loc) : pathCache.get(loc);
  if (cached) {
    return cached.startsWith("blob:") ? cached : convertFileSrc(cached);
  }

  const joined = await join(appDataDirPath, loc);
  if (isThumb) {
    try {
      const originalData = await readFile(joined);
      const thumbData = await generateClientThumbnail(originalData, 128);
      const blob = new Blob([new Uint8Array(thumbData)], {
        type: "image/webp",
      });
      const url = URL.createObjectURL(blob);
      trackObjectUrl(url);
      tauriThumbnailUrls.set(loc, url);
      return url;
    } catch {
      tauriThumbnailUrls.set(loc, joined);
      return convertFileSrc(joined);
    }
  }

  pathCache.set(loc, joined);
  return convertFileSrc(joined);
}

/**
 * Resolves an asset location served by the node (or remote native node)
 * storage backend, falling back to the batched thumbnail loader.
 * 노드(또는 원격 네이티브 노드) 저장소 백엔드가 제공하는 에셋 위치를
 * 해석하고 일괄 썸네일 로더로 대체함.
 */
async function getNodeAssetSrc(
  loc: string,
  cacheVariantKey: string,
  isThumb: boolean,
  options?: AssetSrcOptions,
): Promise<string> {
  const realStorage = forageStorage.realStorage;
  if (!(realStorage instanceof NodeStorage)) {
    throw new Error("Node asset storage is unavailable");
  }
  if (!isNodeServer && (isTauri || isCapacitor)) {
    return await getRemoteNativeNodeAssetSrc(
      realStorage,
      loc,
      cacheVariantKey,
      options,
    );
  }

  if (isThumb) return await thumbnailBatchLoader.load(loc);

  return await realStorage.getDirectUrl(loc, options);
}

/**
 * Registers one asset with the service worker cache through the `/sw/register`
 * endpoint, generating a thumbnail first when requested.
 * 요청 시 먼저 썸네일을 생성한 뒤 `/sw/register` 엔드포인트를 통해
 * 하나의 에셋을 서비스 워커 캐시에 등록함.
 */
async function registerSwAsset(
  cacheKey: string,
  encoded: string,
  loc: string,
  isThumb: boolean,
): Promise<void> {
  const raw = await getAssetBytes(loc);
  let bytes: Uint8Array<ArrayBuffer> | null = raw;
  let contentType = isThumb ? "image/webp" : getMimeType(loc);
  if (isThumb && raw) {
    bytes = new Uint8Array(await generateClientThumbnail(raw, 128));
    contentType = "image/webp";
  }

  if (bytes) {
    await fetch("/sw/register/" + encoded, {
      method: "POST",
      headers: {
        "content-type": contentType,
      },
      body: bytes,
    });
    registeredSwCaches.set(cacheKey, true);
  }
}

/**
 * Resolves the `/sw/img/` URL for a cache key, registering the asset with
 * the service worker on first use.
 * 최초 사용 시 에셋을 서비스 워커에 등록하고 cacheKey에 대한 `/sw/img/`
 * URL을 해석함.
 */
async function getSwAssetSrc(
  cacheKey: string,
  loc: string,
  isThumb: boolean,
): Promise<string> {
  const encoded = Buffer.from(cacheKey, "utf-8").toString("hex");
  if (registeredSwCaches.get(cacheKey)) return "/sw/img/" + encoded;

  let registration = swRegistrationPromises.get(cacheKey);
  if (!registration) {
    registration = registerSwAsset(cacheKey, encoded, loc, isThumb);
    swRegistrationPromises.set(cacheKey, registration);
  }
  try {
    await registration;
  } catch (error) {
    console.warn("Failed to register service worker asset", error);
  } finally {
    if (swRegistrationPromises.get(cacheKey) === registration) {
      swRegistrationPromises.delete(cacheKey);
    }
  }
  return "/sw/img/" + encoded;
}

/**
 * Caches a resolved asset URL with its weight unless the request is
 * transient.
 * 요청이 일회성이 아닐 때 해석된 에셋 URL과 가중치를 캐싱함.
 */
function cacheAssetUrl(req: BrowserAssetRequest, url: string, weight: number): void {
  if (req.isTransient) return;
  browserAssetWeights.set(req.cacheKey, weight);
  browserAssetUrls.set(req.cacheKey, url);
}

const NATIVE_IMAGE_EXTENSION_RE = /\.(?:png|jpe?g|webp|avif|heic|heif|bmp)$/i;

/**
 * Resolves the app-owned route URL for a non-resized native image asset.
 * 크기가 조정되지 않은 네이티브 이미지 에셋에 대한 앱 소유 경로 URL을 해석함.
 */
function getNativeOriginalAssetUrl(req: BrowserAssetRequest): string | null {
  if (req.isThumb || req.isDisplay) return null;
  // Character assets are content-addressed. Serve originals from an app-owned
  // WebView route so we avoid one Capacitor bridge call per image and avoid
  // WebViewLocalServer's .bin MIME sniffing + Cache-Control: no-cache path.
  const url = `/_risu_asset_/${encodeNativeAssetKey(req.loc)}`;
  cacheAssetUrl(req, url, 1);
  return url;
}

/**
 * Resolves the pre-prepared native thumbnail URL for a thumbnail request.
 * 썸네일 요청에 대해 미리 준비된 네이티브 썸네일 URL을 해석함.
 */
function getPreparedNativeThumbUrl(
  req: BrowserAssetRequest,
): string | null {
  if (!req.isThumb) return null;
  const width = req.options?.width ?? 128;
  const height = req.options?.height ?? 128;
  const preparedUrl = getPreparedNativeThumbnailSrc(req.loc, width, height);
  if (!preparedUrl) return null;
  cacheAssetUrl(req, preparedUrl, 1);
  return preparedUrl;
}

/**
 * Resolves the max width/height bounds for an on-the-fly native thumbnail
 * request.
 * 즉시 네이티브 썸네일 요청에 대한 최대 너비/높이 경계를 해석함.
 */
function resolveThumbnailBounds(req: BrowserAssetRequest): {
  maxWidth: number;
  maxHeight: number;
} {
  const isThumb = req.isThumb;
  const maxWidth = req.options?.width ?? (isThumb ? 128 : 1024);
  const maxHeight = req.options?.height ?? (isThumb ? 128 : 1536);
  return { maxWidth, maxHeight };
}

/**
 * Reads an on-the-fly native thumbnail through the Capacitor plugin, falling
 * back to the WebView path when downsampling fails.
 * Capacitor 플러그인을 통해 즉시 네이티브 썸네일을 읽고, 다운샘플링
 * 실패 시 WebView 경로로 대체함.
 */
async function readNativeThumbnailUrl(
  req: BrowserAssetRequest,
): Promise<string | null> {
  if (!req.isThumb && !req.isDisplay) return null;
  if (!nativeImage) return null;
  try {
    const bounds = resolveThumbnailBounds(req);
    const nativeResult = await nativeImage.readThumbnail({
      key: req.loc,
      maxWidth: bounds.maxWidth,
      maxHeight: bounds.maxHeight,
    });
    const url = Capacitor.convertFileSrc(nativeResult.path);
    cacheAssetUrl(req, url, nativeResult.bytes);
    return url;
  } catch (error) {
    console.warn(
      "Native image downsampling failed; using WebView fallback",
      error,
    );
  }
  return null;
}

/**
 * Resolves a native image asset URL through the Capacitor native image
 * plugin routes (original, prepared thumbnail, or on-the-fly thumbnail),
 * returning null when no native route applies.
 * Capacitor 네이티브 이미지 플러그인 경로(원본, 준비된 썸네일, 또는
 * 즉시 썸네일)를 통해 네이티브 이미지 에셋 URL을 해석하고, 적용되는
 * 네이티브 경로가 없으면 null을 반환함.
 */
async function getNativeImageAssetSrc(
  req: BrowserAssetRequest,
): Promise<string | null> {
  const isNativeImageAsset =
    isCapacitor &&
    nativeImage &&
    NATIVE_IMAGE_EXTENSION_RE.test(req.loc);
  if (!isNativeImageAsset) return null;

  const originalUrl = getNativeOriginalAssetUrl(req);
  if (originalUrl) return originalUrl;

  const preparedUrl = getPreparedNativeThumbUrl(req);
  if (preparedUrl) return preparedUrl;

  return await readNativeThumbnailUrl(req);
}

/**
 * Prepares the final bytes and MIME type for a browser-served image asset,
 * downsampling thumbnail and display requests to bounded WebP images.
 * 브라우저 제공 이미지 에셋의 최종 바이트와 MIME 타입을 준비하며,
 * 썸네일 및 디스플레이 요청은 크기가 제한된 WebP 이미지로 축소함.
 *
 * @param req - Browser asset request descriptor. 브라우저 에셋 요청 정보.
 * @param raw - Original asset bytes. 원본 에셋 바이트.
 * @returns Encoded bytes and MIME type. 인코딩된 바이트와 MIME 타입.
 */
async function prepareBrowserAssetPayload(
  req: BrowserAssetRequest,
  raw: Uint8Array,
): Promise<{ data: Uint8Array; mime: string }> {
  if (!req.isThumb && !req.isDisplay) {
    return { data: raw, mime: getMimeType(req.loc) };
  }
  const maxDimension = req.isThumb
    ? 128
    : Math.max(req.options?.width ?? 512, req.options?.height ?? 512);
  const data = new Uint8Array(await generateClientThumbnail(raw, maxDimension));
  return { data, mime: "image/webp" };
}

/**
 * Resolves a browser-served asset URL: reusing live cached URLs, trying the
 * native image routes, and finally building a blob URL from the stored bytes.
 * 브라우저 제공 에셋 URL 해석: 살아 있는 캐시 URL 재사용, 네이티브 이미지
 * 경로 시도, 마지막에 저장된 바이트로부터 blob URL 생성.
 */
async function getBrowserAssetSrc(req: BrowserAssetRequest): Promise<string> {
  const cachedUrl = req.isTransient
    ? undefined
    : browserAssetUrls.get(req.cacheKey);
  if (cachedUrl && isLiveObjectUrl(cachedUrl)) return cachedUrl;
  // Stale entry whose blob was revoked; drop it and fall through to a
  // fresh load instead of handing out a dead URL.
  if (cachedUrl) browserAssetUrls.delete(req.cacheKey);

  const nativeUrl = await getNativeImageAssetSrc(req);
  if (nativeUrl) return nativeUrl;

  const raw = await getAssetBytes(req.loc);
  if (!raw) return "";
  const { data, mime } = await prepareBrowserAssetPayload(req, raw);
  const url = URL.createObjectURL(new Blob([data], { type: mime }));
  if (!req.isTransient) {
    trackObjectUrl(url);
    browserAssetWeights.set(req.cacheKey, data.byteLength);
    browserAssetUrls.set(req.cacheKey, url);
  }
  return url;
}

type AssetSrcDispatch = {
  loc: string;
  options?: AssetSrcOptions;
  isThumb: boolean;
  isDisplay: boolean;
  cacheVariantKey: string;
};

/**
 * Dispatches an asset request to the storage-specific resolver and guards
 * the browser/SW section with the shared error fallback.
 * 에셋 요청을 저장소별 해석기에 디스패치하고 브라우저/SW 섹션을 공용
 * 오류 대체값으로 보호함.
 */
async function dispatchAssetSrc(req: AssetSrcDispatch): Promise<string> {
  const realStorage = forageStorage.realStorage;
  if (realStorage instanceof TauriAssetStorage) {
    return await getTauriAssetSrc(req.loc, req.isThumb);
  }
  if (isNodeServer || realStorage instanceof NodeStorage) {
    return await getNodeAssetSrc(
      req.loc,
      req.cacheVariantKey,
      req.isThumb,
      req.options,
    );
  }

  if (usingSw && !req.options?.transient) {
    return await getSwAssetSrc(req.cacheVariantKey, req.loc, req.isThumb);
  }

  try {
    return await getBrowserAssetSrc({
      cacheKey: req.cacheVariantKey,
      loc: req.loc,
      options: req.options,
      isThumb: req.isThumb,
      isDisplay: req.isDisplay,
      isTransient: req.options?.transient ?? false,
    });
  } catch (error) {
    console.error(error);
    return "";
  }
}

export async function getFileSrc(
  loc: string,
  options?: AssetSrcOptions,
): Promise<string> {
  if (!loc) return "";

  return await dispatchAssetSrc({
    loc,
    options,
    isThumb: options?.thumbnail ?? false,
    isDisplay: options?.display ?? false,
    cacheVariantKey: resolveCacheVariantKey(loc, options),
  });
}

/**
 * Reads an image file and returns its data.
 * 이미지 파일을 읽어 바이트 데이터를 반환함.
 *
 * @param data - Path to the image file. 이미지 파일 경로.
 * @returns Image file bytes. 이미지 파일 바이트 데이터.
 */
export async function readImage(data: string) {
  if (forageStorage.realStorage instanceof TauriAssetStorage) {
    if (data.startsWith("assets")) {
      if (appDataDirPath === "") appDataDirPath = await appDataDir();

      return await readFile(await join(appDataDirPath, data));
    }
    return await readFile(data);
  }
  const bytes = await getAssetBytes(data);
  return bytes ?? new Uint8Array();
}

/**
 * Saves an asset file with the given data, custom ID, and file name.
 * 주어진 데이터, 사용자 ID, 파일 이름으로 에셋 파일을 저장함.
 *
 * @param data - Asset file bytes. 에셋 파일 바이트 데이터.
 * @param customId - Optional custom ID for the asset file. 에셋 파일의 선택적 사용자 ID.
 * @param fileName - Optional name of the asset file. 에셋 파일의 선택적 이름.
 * @returns Saved asset path. 저장된 에셋 경로.
 */
export async function saveAsset(
  data: Uint8Array,
  customId: string = "",
  fileName: string = "",
) {
  let id: string;
  if (customId !== "") id = customId;
  else {
    try {
      id = await hasher(data);
    } catch {
      id = uuidv4();
    }
  }

  let fileExtension: string = "png";
  const nameSource = fileName || customId;
  if (nameSource && nameSource.includes(".")) {
    const ext = nameSource.split("?")[0].split(".").pop();
    if (ext) fileExtension = ext;
  }
  const form = `assets/${id}.${fileExtension}`;
  const replacer = await forageStorage.setItem(form, data);
  invalidateThumbnailCache(form);
  if (replacer) {
    invalidateThumbnailCache(replacer);
    return replacer;
  }
  return form;
}

/**
 * Loads an asset file with the given ID.
 * 주어진 ID의 에셋 파일을 로드함.
 *
 * @param id - ID of the asset file to load. 로드할 에셋 파일 ID.
 * @returns Loaded asset bytes. 로드된 에셋 바이트 데이터.
 */
export async function loadAsset(id: string) {
  if (forageStorage.realStorage instanceof TauriAssetStorage) {
    return await readFile(id, { baseDir: BaseDirectory.AppData });
  }
  const bytes = await getAssetBytes(id);
  return bytes ?? new Uint8Array();
}
