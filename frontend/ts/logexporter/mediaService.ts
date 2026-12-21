import type { ImageFormat } from "./types";
import type { FFmpegClient } from "./ffmpegClient";
import { mergePngBlobsVertically } from "./pngStitch";
import { getFFmpeg } from "./ffmpegClient";

/**
 * ffmpeg.wasm media service.
 *
 * Vertical image stitching, format conversion and WebM → animated WebP
 * conversion are delegated to a real ffmpeg build, loaded on demand from CDN
 * so it never touches the initial bundle.
 *
 * The @ffmpeg/ffmpeg wrapper is replaced by ffmpegClient.ts: its worker is a
 * MODULE worker under this app's build (vite worker.format='es'), where the
 * classic UMD core cannot be importScripts'd and the ESM core fails with an
 * FS error — the "failed to import ffmpeg-core.js" failure. A classic blob
 * worker with importScripts supports every browser, so that is what runs the
 * core now.
 */

export const DEFAULT_WEBM_FPS = 10;
export const DEFAULT_WEBM_MAX_WIDTH = 500;
export const DEFAULT_WEBM_QUALITY = 80;

/** Converts a Blob into the data format ffmpeg.writeFile expects. */
async function toFFmpegData(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Copies a byte array into a fresh ArrayBuffer-backed view suitable for BlobPart.
 * BlobPart에 적합한 새 ArrayBuffer 기반 뷰로 바이트 배열을 복사합니다.
 *
 * @param data - Byte array returned by ffmpeg. ffmpeg가 반환한 바이트 배열입니다.
 * @returns ArrayBuffer-backed byte view. ArrayBuffer 기반 바이트 뷰입니다.
 */
function toBlobBytes(data: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  return copy;
}

/** Deletes an ffmpeg FS file, ignoring missing-file errors. */
async function deleteFileQuietly(
  ffmpeg: FFmpegClient,
  name: string,
): Promise<void> {
  try {
    await ffmpeg.deleteFile(name);
  } catch {
    /* ignore */
  }
}

// ─── Vertical image stitching ────────────────────────────────────────────────

function extFor(format: ImageFormat): string {
  switch (format) {
    case "png":
      return "png";
    case "jpeg":
      return "jpg";
    case "webp":
      return "webp";
  }
}

function mimeFor(format: ImageFormat): string {
  switch (format) {
    case "png":
      return "image/png";
    case "jpeg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
  }
}

function codecFor(format: ImageFormat): string {
  switch (format) {
    case "webp":
      return "libwebp";
    case "jpeg":
      return "mjpeg";
    default:
      return "png";
  }
}

/**
 * Stitches image blobs vertically into one file.
 *
 * Falls back in order when a merge strategy is unavailable:
 * 1. ffmpeg.wasm — not limited by browser canvas caps, format-faithful.
 * 2. canvas draw — bounded by browser canvas caps, format preserved.
 * 3. canvas-free streaming PNG merge — works for any total height, but the
 *    output is always PNG (so the caller adjusts the file extension).
 */
export interface MergedVertically {
  blob: Blob;
  /** Actual extension of the produced blob (may differ from the requested format). */
  ext: string;
}

export async function mergeImagesVertically(
  blobs: Blob[],
  format: ImageFormat = "png",
  onProgressUpdate?: (update: { message?: string }) => void,
): Promise<MergedVertically> {
  if (blobs.length === 0) throw new Error("No images to merge");
  if (blobs.length === 1) return { blob: blobs[0], ext: format };
  try {
    return {
      blob: await mergeBlobsWithFFmpeg(blobs, format, onProgressUpdate),
      ext: format,
    };
  } catch (e) {
    console.warn(
      "[logexporter] ffmpeg merge failed, falling back to canvas stitching:",
      e,
    );
  }
  try {
    return {
      blob: await mergeBlobsViaCanvas(blobs, format, onProgressUpdate),
      ext: format,
    };
  } catch (e) {
    console.warn(
      "[logexporter] canvas merge failed, falling back to streaming PNG stitching:",
      e,
    );
  }
  // Split capture exists to build exports taller than the canvas limit, so a
  // very tall log must still come out as one file. The streaming PNG merger
  // bypasses the canvas entirely (row-level scanline surgery, bounded memory).
  onProgressUpdate?.({
    message: `캔버스 한도를 우회한 스트리밍 병합 중 (${blobs.length}개 섹션)...`,
  });
  const stitched = await mergePngBlobsVertically(blobs);
  if (format !== "png") {
    onProgressUpdate?.({
      message: `브라우저에서 ${format.toUpperCase()} 인코딩이 불가하여 PNG로 저장됩니다`,
    });
  }

  return { blob: stitched.blob, ext: "png" };
}

/** Probes natural widths via ImageBitmap to normalize scale. */
async function probeTargetWidth(blobs: Blob[]): Promise<number> {
  let targetWidth = Infinity;
  const bitmaps: ImageBitmap[] = [];
  try {
    for (const blob of blobs) {
      const bmp = await createImageBitmap(blob);
      bitmaps.push(bmp);
      targetWidth = Math.min(targetWidth, bmp.width);
    }
  } catch {
    targetWidth = Infinity;
  } finally {
    for (const bmp of bitmaps) bmp.close();
  }
  return targetWidth;
}

async function writeInputs(
  ffmpeg: FFmpegClient,
  blobs: Blob[],
  ext: string,
): Promise<string[]> {
  const inputNames: string[] = [];
  for (let i = 0; i < blobs.length; i++) {
    const name = `in${i}.${ext}`;
    await ffmpeg.writeFile(name, await toFFmpegData(blobs[i]));
    inputNames.push(name);
  }
  return inputNames;
}

/** Builds filter_complex: scale all inputs to a common width, then vstack. */
function buildFilterComplex(
  inputNames: string[],
  targetWidth: number,
): string {
  const scaleAll = targetWidth !== Infinity;
  const parts: string[] = [];
  if (scaleAll) {
    inputNames.forEach((_, i) =>
      parts.push(`[${i}:v]scale=${targetWidth}:-1:flags=lanczos[p${i}]`),
    );
  }
  const stackInputs = inputNames
    .map((_, i) => `[${scaleAll ? "p" + i : i + ":v"}]`)
    .join("");
  parts.push(`${stackInputs}vstack=inputs=${inputNames.length}[out]`);
  return parts.join(";");
}

function buildExecArgs(
  inputNames: string[],
  format: ImageFormat,
  ext: string,
  filterComplex: string,
): string[] {
  return [
    ...inputNames.flatMap((name) => ["-i", name]),
    "-filter_complex",
    filterComplex,
    "-frames:v",
    "1",
    ...(format === "jpeg" ? ["-q:v", "2"] : []),
    ...(format === "webp" ? ["-lossless", "0", "-q:v", "95"] : []),
    "-c:v",
    codecFor(format),
    `out.${ext}`,
  ];
}

async function mergeBlobsWithFFmpeg(
  blobs: Blob[],
  format: ImageFormat = "png",
  onProgressUpdate?: (update: { message?: string }) => void,
): Promise<Blob> {
  onProgressUpdate?.({ message: "ffmpeg 로드 중..." });
  const ffmpeg = await getFFmpeg();

  const ext = extFor(format);
  const targetWidth = await probeTargetWidth(blobs);
  const inputNames = await writeInputs(ffmpeg, blobs, ext);

  try {
    const filterComplex = buildFilterComplex(inputNames, targetWidth);

    onProgressUpdate?.({ message: `${blobs.length}개 이미지 병합 중...` });
    await ffmpeg.exec(
      buildExecArgs(inputNames, format, ext, filterComplex),
    );

    const data = await ffmpeg.readFile(`out.${ext}`);
    return new Blob([toBlobBytes(data)], { type: mimeFor(format) });
  } finally {
    for (const name of inputNames) {
      await deleteFileQuietly(ffmpeg, name);
    }
    await deleteFileQuietly(ffmpeg, `out.${ext}`);
  }
}

// ─── Canvas stitching fallback ──────────────────────────────────────────

/** Conservative browser canvas caps shared by Chromium/Firefox/Safari. */
const CANVAS_MAX_DIMENSION = 16384;
const CANVAS_MAX_AREA = CANVAS_MAX_DIMENSION * CANVAS_MAX_DIMENSION;

interface CanvasSectionDims {
  dims: { w: number; h: number }[];
  targetWidth: number;
}

/**
 * Probe pass: record natural dimensions while holding only one bitmap at a
 * time, so peak memory stays at the largest section instead of the sum.
 */
async function probeSectionDims(blobs: Blob[]): Promise<CanvasSectionDims> {
  const dims: { w: number; h: number }[] = [];
  let targetWidth = Infinity;
  for (const blob of blobs) {
    const bmp = await createImageBitmap(blob);
    dims.push({ w: bmp.width, h: bmp.height });
    if (bmp.width < targetWidth) targetWidth = bmp.width;
    bmp.close();
  }
  return { dims, targetWidth };
}

/** Draw pass: decode and draw one section at a time. */
async function drawScaledSections(
  ctx: CanvasRenderingContext2D,
  blobs: Blob[],
  scaledHeights: number[],
  targetWidth: number,
): Promise<void> {
  let y = 0;
  for (let i = 0; i < blobs.length; i++) {
    const bmp = await createImageBitmap(blobs[i]);
    try {
      ctx.drawImage(bmp, 0, y, targetWidth, scaledHeights[i]);
      y += scaledHeights[i];
    } finally {
      bmp.close();
    }
  }
}

function canvasEncoderQuality(format: ImageFormat): number | undefined {
  if (format === "jpeg") return 0.95;
  if (format === "webp") return 0.9;
  return undefined;
}

/**
 * Canvas-based vertical stitch used when ffmpeg.wasm cannot load (offline
 * CDN, module-worker restrictions, memory pressure). Sections are produced
 * from the same element, so widths match in practice; mismatched widths are
 * drawn scaled to the narrowest width. Unlike the ffmpeg path it is bounded
 * by browser canvas caps — exceeding them throws an actionable error.
 */
async function mergeBlobsViaCanvas(
  blobs: Blob[],
  format: ImageFormat,
  onProgressUpdate?: (update: { message?: string }) => void,
): Promise<Blob> {
  const mime = mimeFor(format);

  const { dims, targetWidth } = await probeSectionDims(blobs);
  if (!Number.isFinite(targetWidth) || targetWidth <= 0) {
    throw new Error("Failed to decode images for canvas merge");
  }

  const scaledHeights = dims.map(({ w, h }) =>
    Math.round((h * targetWidth) / w),
  );
  const totalHeight = scaledHeights.reduce((a, b) => a + b, 0);
  if (
    totalHeight > CANVAS_MAX_DIMENSION ||
    targetWidth * totalHeight > CANVAS_MAX_AREA
  ) {
    throw new Error(
      `병합 이미지(${targetWidth}x${totalHeight})가 브라우저 캔버스 한도를 초과했습니다. 해상도를 낮추거나 분할 높이를 늘려주세요.`,
    );
  }

  onProgressUpdate?.({
    message: `[대체 캔버스 방식] ${blobs.length}개 이미지 병합 중...`,
  });
  const canvas = document.createElement("canvas");
  canvas.width = targetWidth;
  canvas.height = totalHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Failed to get 2D rendering context");
  if (format === "jpeg") {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, targetWidth, totalHeight);
  }

  await drawScaledSections(ctx, blobs, scaledHeights, targetWidth);

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, mime, canvasEncoderQuality(format)),
  );
  if (!blob) throw new Error(`Failed to encode merged image (${format})`);

  return blob;
}

// ─── WebM → Animated WebP ────────────────────────────────────────────────────

/**
 * Converts a WebM video into a spec-compliant animated WebP image using
 * ffmpeg (`libwebp` encoder). Replaces the manual frame-extraction +
 * RIFF chunk assembly in the plugin's webmConverter.ts.
 */
export async function convertWebMToAnimatedWebp(
  videoBlob: Blob,
  options: {
    fps?: number | null;
    maxWidth?: number | null;
    quality?: number;
  } = {},
): Promise<Blob> {
  const fps = options.fps ?? DEFAULT_WEBM_FPS;
  const maxWidth = options.maxWidth ?? DEFAULT_WEBM_MAX_WIDTH;
  const quality = Math.min(
    100,
    Math.max(1, options.quality ?? DEFAULT_WEBM_QUALITY),
  );

  const ffmpeg = await getFFmpeg();
  await ffmpeg.writeFile("input.webm", await toFFmpegData(videoBlob));
  try {
    const vfParts = [`fps=${fps}`];
    if (maxWidth && maxWidth > 0) {
      vfParts.push(`scale='min(${maxWidth},iw)':-2:flags=lanczos`);
    }

    await ffmpeg.exec([
      "-i",
      "input.webm",
      "-vf",
      vfParts.join(","),
      "-c:v",
      "libwebp",
      "-lossless",
      "0",
      "-q:v",
      String(quality),
      "-loop",
      "0",
      "-an",
      "-vsync",
      "0",
      "output.webp",
    ]);
    const data = await ffmpeg.readFile("output.webp");
    return new Blob([toBlobBytes(data)], { type: "image/webp" });
  } finally {
    await deleteFileQuietly(ffmpeg, "input.webm");
    await deleteFileQuietly(ffmpeg, "output.webp");
  }
}