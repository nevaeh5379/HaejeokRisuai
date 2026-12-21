export type ImageType =
  "JPEG" | "PNG" | "GIF" | "BMP" | "AVIF" | "WEBP" | "Unknown";

/**
 * Checks whether the byte array starts with the JPEG magic bytes.
 * 바이트 배열이 JPEG 매직 바이트로 시작하는지 확인합니다.
 */
function isJpeg(arr: Uint8Array): boolean {
  return (
    arr[0] === 0xff &&
    arr[1] === 0xd8 &&
    arr[arr.length - 2] === 0xff &&
    arr[arr.length - 1] === 0xd9
  );
}

/**
 * Checks whether the byte array starts with the PNG magic bytes.
 * 바이트 배열이 PNG 매직 바이트로 시작하는지 확인합니다.
 */
function isPng(arr: Uint8Array): boolean {
  return (
    arr[0] === 0x89 &&
    arr[1] === 0x50 &&
    arr[2] === 0x4e &&
    arr[3] === 0x47 &&
    arr[4] === 0x0d &&
    arr[5] === 0x0a &&
    arr[6] === 0x1a &&
    arr[7] === 0x0a
  );
}

/**
 * Checks whether the byte array starts with the GIF magic bytes.
 * 바이트 배열이 GIF 매직 바이트로 시작하는지 확인합니다.
 */
function isGif(arr: Uint8Array): boolean {
  return (
    arr[0] === 0x47 &&
    arr[1] === 0x49 &&
    arr[2] === 0x46 &&
    arr[3] === 0x38 &&
    (arr[4] === 0x37 || arr[4] === 0x39) &&
    arr[5] === 0x61
  );
}

/**
 * Checks whether the byte array starts with the BMP magic bytes.
 * 바이트 배열이 BMP 매직 바이트로 시작하는지 확인합니다.
 */
function isBmp(arr: Uint8Array): boolean {
  return arr[0] === 0x42 && arr[1] === 0x4d;
}

/**
 * Checks whether the byte array carries the AVIF "ftypavif" brand.
 * 바이트 배열에 AVIF "ftypavif" 브랜드가 있는지 확인합니다.
 */
function isAvif(arr: Uint8Array): boolean {
  return (
    arr[4] === 0x66 &&
    arr[5] === 0x74 &&
    arr[6] === 0x79 &&
    arr[7] === 0x70 &&
    arr[8] === 0x61 &&
    arr[9] === 0x76 &&
    arr[10] === 0x69 &&
    arr[11] === 0x66
  );
}

/**
 * Checks whether the byte array carries the WEBP "RIFF....WEBP" signature.
 * 바이트 배열에 WEBP "RIFF....WEBP" 시그니처가 있는지 확인합니다.
 */
function isWebp(arr: Uint8Array): boolean {
  return (
    arr[0] === 0x52 &&
    arr[1] === 0x49 &&
    arr[2] === 0x46 &&
    arr[3] === 0x52 &&
    arr[8] === 0x57 &&
    arr[9] === 0x45 &&
    arr[10] === 0x42 &&
    arr[11] === 0x50
  );
}

export function getImageType(arr: Uint8Array): ImageType {
  if (isJpeg(arr)) return "JPEG";
  if (isPng(arr)) return "PNG";
  if (isGif(arr)) return "GIF";
  if (isBmp(arr)) return "BMP";
  if (isAvif(arr)) return "AVIF";
  if (isWebp(arr)) return "WEBP";
  return "Unknown";
}
