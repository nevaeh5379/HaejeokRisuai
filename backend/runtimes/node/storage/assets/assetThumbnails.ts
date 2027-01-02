import fs from "node:fs";
import * as path from "path";
import { loadSharp } from "../../util/runtimeModules.ts";
import { normalizeAssetHexFilename } from "./assetKeyPaths.ts";
import type { AssetReadResult } from "../../serverTypes.ts";

/** Standard thumbnail cache sizes removed together with an asset. 자산과 함께 제거되는 표준 썸네일 캐시 크기 목록. */
const STANDARD_THUMB_SIZES: readonly string[] = [
  "128x128",
  "256x256",
  "512x512",
  "64x64",
];

/** Renders a WebP thumbnail buffer, returning null when Sharp is unavailable. Sharp를 사용할 수 없으면 null을 반환하며 WebP 썸네일 버퍼를 렌더링한다. */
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

/** Removes every cached thumbnail file belonging to a hex asset. 16진수 자산에 속한 모든 캐시 썸네일 파일을 제거한다. */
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

/** Reads a cached local thumbnail as a read result if the file exists. 캐시 파일이 존재하면 로컬 캐시 썸네일을 읽기 결과로 반환한다. */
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

/** Writes a thumbnail buffer into the local cache directory on a best-effort basis. 썸네일 버퍼를 로컬 캐시 디렉터리에 최선 시도로 기록한다. */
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
    // Local thumbnail caching is best effort. 로컬 썸네일 캐싱은 최선 시도로 수행한다.
  }
}

/** Deletes cached thumbnail files that belong to any removed hex path. 제거된 16진수 경로에 속한 캐시 썸네일 파일들을 삭제한다. */
export async function removeThumbCacheFiles(
  thumbDir: string,
  hexPaths: readonly string[],
): Promise<void> {
  if (!fs.existsSync(thumbDir)) return;
  try {
    const thumbFiles = await fs.promises.readdir(thumbDir);
    await removeMatchingThumbFiles(thumbDir, thumbFiles, hexPaths);
  } catch {
    // Cache cleanup is best effort. 캐시 정리는 최선 시도로 수행한다.
  }
}

/**
 * Deletes cached thumbnail files matching any removed hex path.
 * 제거된 16진수 경로와 일치하는 캐시 썸네일 파일들을 삭제한다.
 *
 * Cache file names are `${filename}_${width}x${height}.webp`, so the comparison
 * includes the `_` separator to avoid deleting assets that merely share a prefix
 * and to ignore empty or malformed hex paths.
 * 캐시 파일 이름은 `${filename}_${width}x${height}.webp` 규칙을 따르므로, 비교 시 `_`
 * 구분자를 포함해 접두사만 겹치는 다른 자산을 지우지 않고 빈 문자열이나 비정상 경로는
 * 무시한다.
 */
async function removeMatchingThumbFiles(
  thumbDir: string,
  thumbFiles: string[],
  hexPaths: readonly string[],
): Promise<void> {
  for (const hexPath of hexPaths) {
    const filename = normalizeAssetHexFilename(hexPath);
    if (!filename) continue;
    const prefix = `${filename}_`;
    for (const thumbFile of thumbFiles) {
      if (thumbFile.startsWith(prefix)) {
        await fs.promises
          .rm(path.join(thumbDir, thumbFile))
          .catch(() => {});
      }
    }
  }
}