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

async function getRemoteNativeNodeAssetSrc(
  storage: NodeStorage,
  loc: string,
  cacheKey: string,
  options?: {
    thumbnail?: boolean;
    display?: boolean;
    transient?: boolean;
    width?: number;
    height?: number;
  },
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
      const item = await storage.getItemWithMetadata(loc, {
        thumbnail: options?.thumbnail === true,
        size: options?.display
          ? "display"
          : options?.thumbnail
            ? "thumb"
            : "full",
        width: options?.width,
        height: options?.height,
      });
      if (!item) return "";
      const blob = new Blob([item.data as any], { type: item.contentType });
      const url = URL.createObjectURL(blob);
      trackObjectUrl(url);
      if (!options?.transient) {
        browserAssetWeights.set(cacheKey, item.data.byteLength);
        browserAssetUrls.set(cacheKey, url);
      }
      return url;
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

export async function getFileSrc(
  loc: string,
  options?: {
    thumbnail?: boolean;
    display?: boolean;
    transient?: boolean;
    width?: number;
    height?: number;
  },
) {
  if (!loc || loc === "") return "";

  const isThumb = options?.thumbnail ?? false;
  const isDisplay = options?.display ?? false;
  const isTransient = options?.transient ?? false;
  const resizeKey =
    isCapacitor &&
    (isThumb || isDisplay) &&
    (options?.width !== undefined || options?.height !== undefined)
      ? `_${options?.width ?? 0}x${options?.height ?? 0}`
      : "";
  const cacheVariantKey = isThumb
    ? `thumb${resizeKey}_${loc}`
    : isDisplay
      ? `display${resizeKey}_${loc}`
      : loc;
  if (forageStorage.realStorage instanceof TauriAssetStorage) {
    if (loc.startsWith("assets")) {
      if (appDataDirPath === "") appDataDirPath = await appDataDir();

      const cached = isThumb ? tauriThumbnailUrls.get(loc) : pathCache.get(loc);
      if (cached) {
        return cached.startsWith("blob:") ? cached : convertFileSrc(cached);
      } else {
        const joined = await join(appDataDirPath, loc);
        if (isThumb) {
          try {
            const originalData = await readFile(joined);
            const thumbData = await generateClientThumbnail(originalData, 128);
            const blob = new Blob([thumbData as any], { type: "image/webp" });
            const url = URL.createObjectURL(blob);
            trackObjectUrl(url);
            tauriThumbnailUrls.set(loc, url);
            return url;
          } catch (e) {
            tauriThumbnailUrls.set(loc, joined);
            return convertFileSrc(joined);
          }
        }

        pathCache.set(loc, joined);
        return convertFileSrc(joined);
      }
    }
    return convertFileSrc(loc);
  }
  if (isNodeServer || forageStorage.realStorage instanceof NodeStorage) {
    const nodeStorage = forageStorage.realStorage as NodeStorage;
    if (!isNodeServer && (isTauri || isCapacitor)) {
      return await getRemoteNativeNodeAssetSrc(
        nodeStorage,
        loc,
        cacheVariantKey,
        options,
      );
    }

    if (isThumb) return await thumbnailBatchLoader.load(loc);

    return await nodeStorage.getDirectUrl(loc, options);
  }
  try {
    const cacheKey = cacheVariantKey;
    if (usingSw && !options?.transient) {
      const encoded = Buffer.from(cacheKey, "utf-8").toString("hex");
      if (registeredSwCaches.get(cacheKey)) return "/sw/img/" + encoded;

      let registration = swRegistrationPromises.get(cacheKey);
      if (!registration) {
        registration = (async () => {
          const raw = (await forageStorage.getItem(
            loc,
          )) as unknown as Uint8Array;
          let f: Uint8Array | null = raw;
          let contentType = isThumb ? "image/webp" : getMimeType(loc);
          if (isThumb && raw) {
            f = await generateClientThumbnail(raw, 128);
            contentType = "image/webp";
          }

          if (f) {
            await fetch("/sw/register/" + encoded, {
              method: "POST",
              headers: {
                "content-type": contentType,
              },
              body: f as any,
            });
            registeredSwCaches.set(cacheKey, true);
          }
        })();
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
    } else {
      const cacheKey = cacheVariantKey;
      const cachedUrl = isTransient
        ? undefined
        : browserAssetUrls.get(cacheKey);
      if (cachedUrl && isLiveObjectUrl(cachedUrl)) return cachedUrl;
      if (cachedUrl)
      // Stale entry whose blob was revoked; drop it and fall through to a
      // fresh load instead of handing out a dead URL.
      {
        browserAssetUrls.delete(cacheKey);
      }

      const isNativeImageAsset =
        isCapacitor &&
        nativeImage &&
        /\.(?:png|jpe?g|webp|avif|heic|heif|bmp)$/i.test(loc);
      if (isNativeImageAsset && !isThumb && !isDisplay) {
        // Character assets are content-addressed. Serve originals from an app-owned
        // WebView route so we avoid one Capacitor bridge call per image and avoid
        // WebViewLocalServer's .bin MIME sniffing + Cache-Control: no-cache path.
        const url = `/_risu_asset_/${encodeNativeAssetKey(loc)}`;
        if (!options?.transient) {
          browserAssetWeights.set(cacheKey, 1);
          browserAssetUrls.set(cacheKey, url);
        }
        return url;
      }
      if (isNativeImageAsset && isThumb) {
        const width = options?.width ?? 128;
        const height = options?.height ?? 128;
        const preparedUrl = getPreparedNativeThumbnailSrc(loc, width, height);
        if (preparedUrl) {
          if (!options?.transient) {
            browserAssetWeights.set(cacheKey, 1);
            browserAssetUrls.set(cacheKey, preparedUrl);
          }
          return preparedUrl;
        }
      }
      if (isNativeImageAsset && nativeImage && (isThumb || isDisplay)) {
        try {
          const nativeResult = await nativeImage.readThumbnail({
            key: loc,
            maxWidth: options?.width ?? (isThumb ? 128 : 1024),
            maxHeight: options?.height ?? (isThumb ? 128 : 1536),
          });
          const url = Capacitor.convertFileSrc(nativeResult.path);
          if (!options?.transient) {
            browserAssetWeights.set(cacheKey, nativeResult.bytes);
            browserAssetUrls.set(cacheKey, url);
          }
          return url;
        } catch (error) {
          console.warn(
            "Native image downsampling failed; using WebView fallback",
            error,
          );
        }
      }

      const raw = (await forageStorage.getItem(loc)) as unknown as Uint8Array;
      if (!raw) return "";
      const data = isThumb ? await generateClientThumbnail(raw, 128) : raw;
      const mime = isThumb ? "image/webp" : getMimeType(loc);
      const url = URL.createObjectURL(new Blob([data as any], { type: mime }));
      if (!options?.transient) {
        trackObjectUrl(url);
        browserAssetWeights.set(cacheKey, data.byteLength);
        browserAssetUrls.set(cacheKey, url);
      }
      return url;
    }
  } catch (error) {
    console.error(error);
    return "";
  }
}

/**
 * Reads an image file and returns its data.
 *
 * @param {string} data - The path to the image file.
 * @returns {Promise<Uint8Array>} - A promise that resolves to the data of the image file.
 */
export async function readImage(data: string) {
  if (forageStorage.realStorage instanceof TauriAssetStorage) {
    if (data.startsWith("assets")) {
      if (appDataDirPath === "") appDataDirPath = await appDataDir();

      return await readFile(await join(appDataDirPath, data));
    }
    return await readFile(data);
  } else return (await forageStorage.getItem(data)) as unknown as Uint8Array;
}

/**
 * Saves an asset file with the given data, custom ID, and file name.
 *
 * @param {Uint8Array} data - The data of the asset file.
 * @param {string} [customId=''] - The custom ID for the asset file.
 * @param {string} [fileName=''] - The name of the asset file.
 * @returns {Promise<string>} - A promise that resolves to the path of the saved asset file.
 */
export async function saveAsset(
  data: Uint8Array,
  customId: string = "",
  fileName: string = "",
) {
  let id = "";
  if (customId !== "") id = customId;
  else {
    try {
      id = await hasher(data);
    } catch (error) {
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
 *
 * @param {string} id - The ID of the asset file to load.
 * @returns {Promise<Uint8Array>} - A promise that resolves to the data of the loaded asset file.
 */
export async function loadAsset(id: string) {
  if (forageStorage.realStorage instanceof TauriAssetStorage) {
    return await readFile(id, { baseDir: BaseDirectory.AppData });
  } else return (await forageStorage.getItem(id)) as unknown as Uint8Array;
}
