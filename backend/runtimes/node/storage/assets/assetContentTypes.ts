import fs from "node:fs";

/**
 * Maps one lower-cased file extension to its MIME content type.
 * 하나의 소문자 파일 확장자를 MIME 콘텐츠 타입에 매핑합니다.
 */
const CONTENT_TYPE_BY_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  svg: "image/svg+xml",
  avif: "image/avif",
  apng: "image/apng",
  bmp: "image/bmp",
  ico: "image/x-icon",
  tiff: "image/tiff",
  tif: "image/tiff",
  webm: "video/webm",
  mp4: "video/mp4",
  mkv: "video/x-matroska",
  mov: "video/quicktime",
  avi: "video/x-msvideo",
  m4v: "video/x-m4v",
  ogv: "video/ogg",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/opus",
  flac: "audio/flac",
  aac: "audio/aac",
  m4a: "audio/mp4",
  weba: "audio/webm",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  json: "application/json",
  txt: "text/plain",
  css: "text/css",
  bin: "application/octet-stream",
};

/**
 * Resolves the MIME content type for an asset key from its extension.
 * 자산 키의 확장자로 MIME 콘텐츠 타입을 해석합니다.
 */
export function getContentType(key: string): string {
  const ext = key.split(".").pop();
  return lookupContentType(ext) ?? "application/octet-stream";
}

/**
 * Looks up one extension in the content-type map, when present.
 * 확장자를 콘텐츠 타입 맵에서 조회하며 존재하면 반환합니다.
 */
function lookupContentType(ext: string | undefined): string | undefined {
  if (ext === undefined) return undefined;
  return CONTENT_TYPE_BY_EXTENSION[ext.toLowerCase()];
}

/** One magic-byte matcher paired with the content type it detects. 감지된 콘텐츠 타입과 짝을 이루는 매직 바이트 확인기 하나입니다. */
interface HeaderMatcher {
  matches(data: Buffer): boolean;
  contentType: string;
}

/**
 * Detects the AVIF/avis brand box inside an ISO container header.
 * ISO 컨테이너 헤더 안에서 AVIF/avis 브랜드 박스를 감지합니다.
 */
function matchesAvifBrand(data: Buffer): boolean {
  if (data.length < 12 || data.subarray(4, 8).toString("ascii") !== "ftyp") {
    return false;
  }
  const brands = data.subarray(8, Math.min(data.length, 40)).toString("ascii");
  return brands.includes("avif") || brands.includes("avis");
}

/** Ordered magic-byte matchers applied to a file header. 파일 헤더에 적용되는 순서대로 정렬된 매직 바이트 확인기 목록입니다. */
const HEADER_MATCHERS: readonly HeaderMatcher[] = [
  {
    matches: (data: Buffer): boolean =>
      data.length >= 8 &&
      data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")),
    contentType: "image/png",
  },
  {
    matches: (data: Buffer): boolean =>
      data.length >= 3 &&
      data[0] === 0xff &&
      data[1] === 0xd8 &&
      data[2] === 0xff,
    contentType: "image/jpeg",
  },
  {
    matches: (data: Buffer): boolean =>
      data.length >= 12 &&
      data.subarray(0, 4).toString("ascii") === "RIFF" &&
      data.subarray(8, 12).toString("ascii") === "WEBP",
    contentType: "image/webp",
  },
  {
    matches: (data: Buffer): boolean =>
      data.length >= 6 &&
      /^GIF8[79]a$/.test(data.subarray(0, 6).toString("ascii")),
    contentType: "image/gif",
  },
  { matches: matchesAvifBrand, contentType: "image/avif" },
  {
    matches: (data: Buffer): boolean =>
      data.length >= 2 && data.subarray(0, 2).toString("ascii") === "BM",
    contentType: "image/bmp",
  },
  {
    matches: (data: Buffer): boolean =>
      data.length >= 4 &&
      data.subarray(0, 4).equals(Buffer.from([0, 0, 1, 0])),
    contentType: "image/x-icon",
  },
  {
    matches: (data: Buffer): boolean =>
      data.length >= 4 &&
      (data.subarray(0, 4).equals(Buffer.from("49492a00", "hex")) ||
        data.subarray(0, 4).equals(Buffer.from("4d4d002a", "hex"))),
    contentType: "image/tiff",
  },
];

/**
 * Detects an image content type from a file header buffer.
 * 파일 헤더 버퍼에서 이미지 콘텐츠 타입을 감지합니다.
 */
export function detectContentTypeFromHeader(
  header?: Buffer | Uint8Array,
  fallback?: string,
): string | undefined {
  const data: Buffer = Buffer.isBuffer(header)
    ? header
    : Buffer.from(header ?? new Uint8Array());
  for (const matcher of HEADER_MATCHERS) {
    if (matcher.matches(data)) return matcher.contentType;
  }
  return fallback;
}

/**
 * Reads the first header bytes of a local file and detects its image type.
 * 로컬 파일의 앞부분 헤더 바이트를 읽어 이미지 타입을 감지합니다.
 */
export async function detectFileContentType(
  fullPath: string,
  fallback: string | undefined,
  size: number | undefined,
): Promise<string | undefined> {
  if (size === undefined || !Number.isFinite(size) || size <= 0) {
    return fallback;
  }
  const handle = await fs.promises.open(fullPath, "r");
  try {
    const header = Buffer.alloc(Math.min(64, size));
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    return detectContentTypeFromHeader(header.subarray(0, bytesRead), fallback);
  } finally {
    await handle.close();
  }
}