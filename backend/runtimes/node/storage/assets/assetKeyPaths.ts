import * as path from "path";

/**
 * File extensions treated as image assets for thumbnail generation.
 * 썸네일 생성 시 이미지 자산으로 간주하는 파일 확장자 목록입니다.
 */
const IMAGE_EXTENSIONS: readonly string[] = [
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "avif",
  "apng",
  "bmp",
  "svg",
  "ico",
  "tiff",
  "tif",
];

/**
 * Reports whether a storage name is a non-empty even-length hex string.
 * 저장소 이름이 비어 있지 않은 짝수 길이의 16진수 문자열인지 보고합니다.
 */
export function isHex(str?: string | null): boolean {
  if (typeof str !== "string" || str.length === 0 || str.length % 2 !== 0) {
    return false;
  }

  return /^[0-9a-fA-F]+$/.test(str);
}

/**
 * Decodes one hex storage name into its UTF-8 asset key.
 * 하나의 16진수 저장소 이름을 UTF-8 자산 키로 디코딩합니다.
 */
export function hexToKey(hex: string): string {
  return Buffer.from(hex, "hex").toString("utf-8");
}

/**
 * Encodes one UTF-8 asset key into its hex storage name.
 * 하나의 UTF-8 자산 키를 16진수 저장소 이름으로 인코딩합니다.
 */
export function keyToHex(key: string): string {
  return Buffer.from(key, "utf-8").toString("hex");
}

/**
 * Validates that a hex path is a bare hex file name without directories.
 * 16진수 경로가 디렉터리가 없는 순수 16진수 파일 이름인지 검증합니다.
 */
export function normalizeAssetHexFilename(value?: string | null): string | null {
  if (typeof value !== "string" || !isHex(value)) return null;
  const filename: string = path.basename(value);
  return filename === value ? filename : null;
}

/**
 * Resolves a hex file name safely inside the given storage root directory.
 * 16진수 파일 이름을 지정된 저장소 루트 디렉터리 안에서 안전하게 해석합니다.
 */
export function resolveAssetHexPath(
  rootDir: string,
  hexPath?: string | null,
): string | null {
  const filename = normalizeAssetHexFilename(hexPath);
  if (!filename) return null;
  return path.join(path.resolve(rootDir), filename);
}

/**
 * Normalizes one thumbnail dimension into a safe integer within bounds.
 * 하나의 썸네일 치수를 경계 내의 안전한 정수로 정규화합니다.
 */
export function normalizeThumbnailDimension(
  value?: unknown,
  fallback: number = 128,
): number {
  const parsed: number = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, 4096);
}

/**
 * Builds the cached thumbnail file path for one hex asset and size.
 * 하나의 16진수 자산과 치수에 대한 캐시 썸네일 파일 경로를 만듭니다.
 */
export function resolveThumbnailCachePath(
  thumbDir: string,
  hexPath?: string | null,
  width?: unknown,
  height?: unknown,
): string | null {
  const filename = normalizeAssetHexFilename(hexPath);
  if (!filename) return null;
  const safeWidth = normalizeThumbnailDimension(width);
  const safeHeight = normalizeThumbnailDimension(height);
  return path.join(
    path.resolve(thumbDir),
    `${filename}_${safeWidth}x${safeHeight}.webp`,
  );
}

/**
 * Reports whether an asset key points to an image file extension.
 * 자산 키가 이미지 파일 확장자를 가리키는지 보고합니다.
 */
export function isImageKey(key: string): boolean {
  const ext = key.split(".").pop();
  if (ext === undefined) return false;
  return IMAGE_EXTENSIONS.includes(ext.toLowerCase());
}