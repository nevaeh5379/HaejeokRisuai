import fs from "node:fs";
import * as path from "path";
import { loadSharp } from "../../util/runtimeModules.ts";
import { normalizeAssetHexFilename } from "./assetKeyPaths.ts";
import type { AssetReadResult } from "../../serverTypes.ts";

/** Standard thumbnail cache sizes removed together with one asset. 자산과 함께 제거되는 표준 썸네일 캐시 치수 목록입니다. */
const STANDARD_THUMB_SIZES: readonly string[] = [
  "128x128",
  "256x256",
  "512x512",
  "64x64",
];

/**
 * Renders one WebP thumbnail buffer, returning null when Sharp is unavailable.
 * Sharp를 사용할 수 없으면 null을 반환하며 WebP 썸네일 버퍼를 렌더링합니다.
 */
export async function createThumbnailBuffer(
  buffer: Buffer,
  width: number = 128,
  height: number = 128,
): Promise<Buffer | null> {
  const sharpInstance = await loadSharp().catch(() => null);
  if (!sharpInstance) return null;

  try {
    return await sharpInstance(buffer)
      .resize({
        width,
        height,
        fit: "cover",
        position: "top",
        withoutEnlargement: true,
      })
      .webp({ quality: 80 })
      .toBuffer();
  } catch {
    return null;
  }
}

/**
 * Removes every cached thumbnail file belonging to one hex asset.
 * 하나의 16진수 자산에 속한 모든 캐시 썸네일 파일을 제거합니다.
 */
export async function removeThumbnailsForHex(
  thumbDir: string,
  hexPath?: string,
): Promise<void> {
  if (!fs.existsSync(thumbDir)) return;
  const filename = normalizeAssetHexFilename(hexPath);
  if (!filename) return;
  await Promise.all(
    STANDARD_THUMB_SIZES.map((size) =>
      fs.promises
        .unlink(path.join(path.resolve(thumbDir), `${filename}_${size}.webp`))
        .catch(() => {}),
    ),
  );
}

/**
 * Reads one cached local thumbnail as a read result, if the cache file exists.
 * 캐시 파일이 존재하면 하나의 로컬 캐시 썸네일을 읽기 결과로 반환합니다.
 */
export async function readLocalThumbCache(
  thumbDir: string,
  thumbPath: string,
): Promise<AssetReadResult | null> {
  if (!fs.existsSync(thumbPath)) return null;
  try {
    const stat = await fs.promises.stat(thumbPath);
    return {
      exists: true,
      filePath: thumbPath,
      contentLength: stat.size,
      contentType: "image/webp",
    };
  } catch {
    return null;
  }
}

/**
 * Writes one thumbnail buffer into the local cache directory best-effort.
 * 썸네일 버퍼 하나를 로컬 캐시 디렉터리에 최선 방식으로 기록합니다.
 */
export async function cacheThumbBufferLocally(
  thumbDir: string,
  thumbPath: string,
  thumbBuffer: Buffer,
): Promise<void> {
  try {
    if (!fs.existsSync(thumbDir)) {
      fs.mkdirSync(thumbDir, { recursive: true });
    }
    await fs.promises.writeFile(thumbPath, thumbBuffer);
  } catch {
    // Local thumbnail caching is best effort. 로컬 썸네일 캐싱은 최선 방식입니다.
  }
}

/**
 * Deletes cached thumbnail files whose names start with any removed hex path.
 * 제거된 16진수 경로로 시작하는 이름의 캐시 썸네일 파일들을 삭제합니다.
 */
export async function removeThumbCacheFiles(
  thumbDir: string,
  hexPaths: readonly string[],
): Promise<void> {
  if (!fs.existsSync(thumbDir)) return;
  try {
    const thumbFiles = await fs.promises.readdir(thumbDir);
    await removeMatchingThumbFiles(thumbDir, thumbFiles, hexPaths);
  } catch {
    // Cache cleanup is best effort. 캐시 정리는 최선 방식입니다.
  }
}

/**
 * Deletes cached thumbnail files matching any of the removed hex paths.
 * 제거된 16진수 경로들과 일치하는 캐시 썸네일 파일들을 삭제합니다.
 */
async function removeMatchingThumbFiles(
  thumbDir: string,
  thumbFiles: string[],
  hexPaths: readonly string[],
): Promise<void> {
  for (const hexPath of hexPaths) {
    for (const thumbFile of thumbFiles) {
      if (thumbFile.startsWith(hexPath)) {
        await fs.promises
          .rm(path.join(thumbDir, thumbFile))
          .catch(() => {});
      }
    }
  }
}