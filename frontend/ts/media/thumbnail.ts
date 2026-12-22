import { Buffer } from "buffer";

/**
 * Creates a top-anchored cover-crop drawer for the given maximum size.
 * 주어진 최대 치수에 대해 상단 정렬 커버 크롭 드로어를 생성함.
 *
 * @param maxSize - Maximum thumbnail dimension. 최대 썸네일 치수.
 * @returns Drawer function. 드로어 함수.
 */
function createTopCoverDrawer(maxSize: number) {
  // Cover-crop anchored to the top: scale so the shorter side fills maxSize,
  // center horizontally, align to the top.
  return (
    ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    source: CanvasImageSource,
    srcW: number,
    srcH: number,
  ): void => {
    const scale = Math.max(maxSize / srcW, maxSize / srcH);
    const scaledW = Math.round(srcW * scale);
    const scaledH = Math.round(srcH * scale);
    const dx = Math.round((maxSize - scaledW) / 2);
    const dy = 0;
    ctx.drawImage(source, 0, 0, srcW, srcH, dx, dy, scaledW, scaledH);
  };
}

/**
 * Encodes a bitmap through an OffscreenCanvas into WebP bytes.
 * OffscreenCanvas를 통해 비트맵을 WebP 바이트로 인코딩함.
 *
 * @param bitmap - Decoded image bitmap. 디코딩된 이미지 비트맵.
 * @param maxSize - Maximum thumbnail dimension. 최대 썸네일 치수.
 * @param fallback - Original bytes returned when drawing fails. 그리기 실패 시 반환되는 원본 바이트.
 * @returns Encoded WebP bytes, or the fallback. 인코딩된 WebP 바이트 또는 대체값.
 */
async function offscreenBitmapToBytes(
  bitmap: ImageBitmap,
  maxSize: number,
  fallback: Uint8Array,
): Promise<Uint8Array> {
  const canvas = new OffscreenCanvas(maxSize, maxSize);
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    bitmap.close();
    return fallback;
  }
  const drawCoverTop = createTopCoverDrawer(maxSize);
  drawCoverTop(ctx, bitmap, bitmap.width, bitmap.height);
  bitmap.close();
  const outBlob = await canvas.convertToBlob({
    type: "image/webp",
    quality: 0.8,
  });
  return new Uint8Array(await outBlob.arrayBuffer());
}

/**
 * Encodes a bitmap through a DOM canvas element into WebP bytes.
 * DOM 캔버스 요소를 통해 비트맵을 WebP 바이트로 인코딩함.
 *
 * @param bitmap - Decoded image bitmap. 디코딩된 이미지 비트맵.
 * @param maxSize - Maximum thumbnail dimension. 최대 썸네일 치수.
 * @param fallback - Original bytes returned when drawing fails. 그리기 실패 시 반환되는 원본 바이트.
 * @returns Encoded WebP bytes, or the fallback. 인코딩된 WebP 바이트 또는 대체값.
 */
function domBitmapToBytes(
  bitmap: ImageBitmap,
  maxSize: number,
  fallback: Uint8Array,
): Uint8Array {
  const canvas = document.createElement("canvas");
  canvas.width = maxSize;
  canvas.height = maxSize;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    bitmap.close();
    return fallback;
  }
  const drawCoverTop = createTopCoverDrawer(maxSize);
  drawCoverTop(ctx, bitmap, bitmap.width, bitmap.height);
  bitmap.close();
  const dataUrl = canvas.toDataURL("image/webp", 0.8);
  const b64 = dataUrl.split(",")[1];
  return Buffer.from(b64, "base64");
}

/**
 * Decodes the blob with an `<img>` element and rasterizes it on a DOM canvas.
 * blob을 `<img>` 요소로 디코딩하여 DOM 캔버스에서 래스터화함.
 *
 * @param blob - Source image blob. 소스 이미지 blob.
 * @param fallback - Original bytes returned when decoding fails. 디코딩 실패 시 반환되는 원본 바이트.
 * @param maxSize - Maximum thumbnail dimension. 최대 썸네일 치수.
 * @returns WebP bytes, or the fallback. WebP 바이트 또는 대체값.
 */
function thumbnailViaDomImage(
  blob: Blob,
  fallback: Uint8Array,
  maxSize: number,
): Promise<Uint8Array> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const canvas = document.createElement("canvas");
      canvas.width = maxSize;
      canvas.height = maxSize;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        const drawCoverTop = createTopCoverDrawer(maxSize);
        drawCoverTop(ctx, img, img.width, img.height);
        const dataUrl = canvas.toDataURL("image/webp", 0.8);
        const b64 = dataUrl.split(",")[1];
        resolve(Buffer.from(b64, "base64"));
      } else resolve(fallback);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(fallback);
    };
    img.src = url;
  });
}

/**
 * Generates a downscaled thumbnail (default max 128px) in WebP format on the client side.
 * Uses `createImageBitmap` when available for hardware-accelerated decode and resize off the main thread.
 * 클라이언트에서 WebP 형식의 축소 썸네일(기본 최대 128px)을 생성함.
 * 가능하면 `createImageBitmap`으로 메인 스레드 외부에서 디코드 및 리사이즈를 수행함.
 *
 * @param imageData - Raw binary data of the original image. 원본 이미지의 원시 바이너리 데이터.
 * @param maxSize - Maximum width/height for the thumbnail (default: 128). 썸네일 최대 너비/높이(기본값: 128).
 * @returns Downscaled image buffer as `Uint8Array`. 축소된 `Uint8Array` 이미지 버퍼.
 */
export async function generateClientThumbnail(
  imageData: Uint8Array,
  maxSize: number = 128,
): Promise<Uint8Array> {
  if (typeof window === "undefined") return imageData;

  try {
    const blob = new Blob([new Uint8Array(imageData)]);

    if ("createImageBitmap" in window) {
      const bitmap = await createImageBitmap(blob);
      if (typeof OffscreenCanvas !== "undefined") {
        return await offscreenBitmapToBytes(bitmap, maxSize, imageData);
      }
      return domBitmapToBytes(bitmap, maxSize, imageData);
    }

    return await thumbnailViaDomImage(blob, imageData, maxSize);
  } catch (e) {
    console.warn(
      "[Thumbnail] Client thumbnail generation fallback to original:",
      e,
    );
    return imageData;
  }
}
