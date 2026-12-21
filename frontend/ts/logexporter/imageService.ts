import { mount, unmount } from "svelte";
import { toBlob } from "html-to-image";
import type { Options as HtmlToImageOptions } from "html-to-image/lib/types";
import type {
  ColorPalette,
  ImageFormat,
  ImageResolution,
  LogExportData,
  LogExporterSettings,
} from "./types";
import { mergeImagesVertically } from "./mediaService";
import { downloadBlob } from "./fileService";
import { applyStyleProperties } from "./messageRenderer";
import LogContainer from "src/lib/LogExporter/LogContainer.svelte";
import type { LogRenderProps } from "./types";

/**
 * Image export pipeline for the Log Exporter.
 *
 * Renders the themed log offscreen, captures it with html-to-image, splits
 * oversized output into vertical sections and stitches them back together
 * with ffmpeg.wasm (replacing the plugin's hand-rolled binary mergers).
 */

const BROWSER_MAX_HEIGHT = 16384;
const DEFAULT_BACKGROUND_COLOR = "#1a1b26";
const DEFAULT_PREVIEW_WIDTH = 900;
const MEDIA_WAIT_TIMEOUT_MS = 5000;
const DOWNLOAD_PREPARATION_DELAY_MS = 50;

export interface ExportProgressCallbacks {
  onProgressStart?: (message: string, total: number) => void;
  onProgressUpdate?: (update: { current?: number; message?: string }) => void;
  onProgressEnd?: () => void;
}

type ProgressUpdate = (update: { message?: string }) => void;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function sanitizeFilename(name: string): string {
  return name.replace(/[/?%*:|"<>]/g, "-");
}

/** Reads the HTML full-scale factor (--log-scale) applied to an offscreen container. */
function getTransformScale(element: HTMLElement): number {
  const raw = element.style.getPropertyValue("--log-scale").trim();
  const value = raw ? Number(raw) : 1;
  return value > 0 ? value : 1;
}

/** Waits until every <img>/<video> inside the element finished loading. */
async function waitForMedia(
  element: HTMLElement,
  timeoutMs = MEDIA_WAIT_TIMEOUT_MS,
): Promise<void> {
  const images = Array.from(element.querySelectorAll("img"));
  const videos = Array.from(element.querySelectorAll("video"));
  const promises: Promise<void>[] = [
    ...images.map((img) => {
      if (img.complete) return Promise.resolve();
      return new Promise<void>((resolve) => {
        img.onload = () => resolve();
        img.onerror = () => resolve();
      });
    }),
    ...videos.map((video) => {
      if (video.readyState >= 2) return Promise.resolve();
      return new Promise<void>((resolve) => {
        video.onloadeddata = () => resolve();
        video.onerror = () => resolve();
      });
    }),
  ];
  if (promises.length === 0) return;
  await Promise.race([Promise.all(promises), delay(timeoutMs)]);
}

// ─── Placeholder & error helpers ────────────────────────────────────────────

/**
 * Neutral placeholder shown for images that fail to load during capture.
 * html-to-image re-fetches every non-data img src internally; a failed fetch
 * makes it set an empty data URL, which fires `onerror` and rejects the whole
 * capture when no error handler is set. Baking failed images into a harmless
 * placeholder up front keeps the export alive (with a visible hole) instead
 * of dying silently.
 */
let placeholderDataUrl: string | null = null;
function getImagePlaceholderDataUrl(): string {
  if (placeholderDataUrl) return placeholderDataUrl;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.fillStyle = "rgba(150,153,158,0.35)";
      ctx.fillRect(0, 0, 1, 1);
    }
    placeholderDataUrl = canvas.toDataURL("image/png");
  } catch {
    placeholderDataUrl =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
  }
  return placeholderDataUrl;
}

function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}

// ─── Offscreen rendering ─────────────────────────────────────────────────────

export interface OffscreenRender {
  element: HTMLElement;
  destroy: () => Promise<void>;
}

/** Picks the mounted component root element from the offscreen container. */
function mountedRoot(container: HTMLElement): HTMLElement {
  const first = container.firstElementChild;
  return first instanceof HTMLElement ? first : container;
}

/**
 * Mounts LogContainer into an offscreen container and resolves once every
 * message has rendered.
 */
async function renderOffscreen(
  data: LogExportData,
  settings: LogExporterSettings,
  colorPalette: ColorPalette,
  extra: Partial<LogRenderProps> = {},
): Promise<OffscreenRender> {
  const container = document.createElement("div");
  container.style.position = "fixed";
  container.style.left = "-10000px";
  container.style.top = "0";
  container.style.zIndex = "-1";
  container.style.width = `${settings.previewWidth || DEFAULT_PREVIEW_WIDTH}px`;
  document.body.appendChild(container);

  return await new Promise<OffscreenRender>((resolve, reject) => {
    let done = false;
    const props: LogRenderProps = {
      data,
      settings,
      color: colorPalette,
      isForImageExport: true,
      isForExport: true,
      containerWidth: settings.previewWidth || DEFAULT_PREVIEW_WIDTH,
      fontSize: settings.previewFontSize || 16,
      onReady: () => {
        if (done) return;
        done = true;
        // Defer so Svelte flushes remaining DOM work
        requestAnimationFrame(() => {
          resolve({
            element: mountedRoot(container),
            destroy: async () => {
              await unmount(app);
              container.remove();
            },
          });
        });
      },
      ...extra,
    };
    const app = mount(LogContainer, {
      target: container,
      props,
    });
    setTimeout(() => {
      if (!done) {
        done = true;
        reject(new Error("Log rendering timed out"));
      }
    }, 30000);
  }).then(async (result) => {
    // give fonts/media one paint before returning
    await delay(50);
    return result;
  });
}

// ─── Capture ─────────────────────────────────────────────────────────────────

// ─── Capture ─────────────────────────────────────────────────────────────────

/**
 * html-to-image copies the capture root's computed styles into its clone,
 * including `position:fixed; left:-10000px` from the off-screen wrapper. The
 * SVG foreignObject honors those offsets too, so the content lands outside
 * the rendered box and the capture comes out fully transparent. Overriding
 * the clone root back into view fixes this (verified headlessly).
 */
const SECTION_CAPTURE_STYLE: Partial<CSSStyleDeclaration> = {
  position: "static",
  left: "0px",
  top: "0px",
  margin: "0px",
};

interface CaptureOptions {
  format: ImageFormat;
  bgColor: string;
  pixelRatio: number;
  styleOverride?: Partial<CSSStyleDeclaration>;
}

async function capturePngForWebp(
  element: HTMLElement,
  baseOptions: HtmlToImageOptions,
): Promise<Blob> {
  // html-to-image cannot encode WebP directly; produce PNG then convert
  const pngBlob = await toBlob(element, {
    ...baseOptions,
    type: "image/png",
  });
  if (!pngBlob) throw new Error("empty blob");
  const { convertViaCanvas } = await import("./canvasConvert");
  return await convertViaCanvas(pngBlob, "image/webp");
}

async function captureElementToBlob(
  element: HTMLElement,
  options: CaptureOptions,
): Promise<Blob> {
  const scale = getTransformScale(element);
  const baseOptions = {
    pixelRatio: options.pixelRatio,
    width: Math.round(element.offsetWidth * scale),
    height: Math.round(element.offsetHeight * scale),
    backgroundColor: options.format === "jpeg" ? options.bgColor : undefined,
    // Any embed failure falls back to the placeholder instead of rejecting
    // the whole capture.
    imagePlaceholder: getImagePlaceholderDataUrl(),
    onImageErrorHandler: () => undefined,
    style: options.styleOverride,
  };
  try {
    if (options.format === "webp") {
      return await capturePngForWebp(element, baseOptions);
    }
    const mime = options.format === "jpeg" ? "image/jpeg" : "image/png";
    const blob = await toBlob(element, {
      ...baseOptions,
      type: mime,
      quality: options.format === "jpeg" ? 1 : undefined,
    });
    if (!blob) throw new Error("empty blob");
    return blob;
  } catch (e) {
    throw new Error(
      `Failed to capture element (${options.format}): ${errorMessage(e)}`,
      { cause: e },
    );
  }
}

// ─── Section split + stitch ──────────────────────────────────────────────────

interface SectionCaptureOptions {
  maxHeight: number;
  resolution: number;
  format: ImageFormat;
  bgColor: string;
  onSectionBlob: (blob: Blob) => void | Promise<void>;
  onProgressUpdate?: ProgressUpdate;
}

async function forEachSection(
  element: HTMLElement,
  options: SectionCaptureOptions,
): Promise<void> {
  const scale = getTransformScale(element);
  const totalHeight = element.offsetHeight * scale;
  const totalWidth = element.offsetWidth * scale;
  const numSections = Math.ceil(totalHeight / options.maxHeight);

  options.onProgressUpdate?.({
    message: `큰 이미지 분할 캡처 중 (${numSections}개 섹션)...`,
  });

  for (let i = 0; i < numSections; i++) {
    const startY = i * options.maxHeight;
    const sectionHeight = Math.min(
      options.maxHeight,
      totalHeight - startY,
    );

    const wrapper = createSectionWrapper({
      element,
      startY,
      sectionHeight,
      totalWidth,
      bgColor: options.bgColor,
    });
    document.body.appendChild(wrapper);
    try {
      options.onProgressUpdate?.({
        message: `[섹션 ${i + 1}/${numSections}] 캡처 중...`,
      });
      // Sections captured as PNG when stitching follows (ffmpeg handles conversion)
      const blob = await captureElementToBlob(wrapper, {
        format: options.format === "webp" ? "png" : options.format,
        bgColor: options.bgColor,
        pixelRatio: options.resolution,
        styleOverride: SECTION_CAPTURE_STYLE,
      });
      await options.onSectionBlob(blob);
    } finally {
      wrapper.remove();
    }
  }
}

interface SectionWrapperOptions {
  element: HTMLElement;
  startY: number;
  sectionHeight: number;
  totalWidth: number;
  bgColor: string;
}

function createSectionWrapper(options: SectionWrapperOptions): HTMLElement {
  const wrapper = document.createElement("div");
  applyStyleProperties(wrapper, {
    position: "fixed",
    left: "-10000px",
    top: "0",
    width: `${options.totalWidth}px`,
    height: `${options.sectionHeight}px`,
    overflow: "hidden",
    backgroundColor: options.bgColor,
  });
  const clone = options.element.cloneNode(true);
  if (clone instanceof HTMLElement) {
    clone.style.position = "absolute";
    clone.style.top = `${-options.startY}px`;
    clone.style.left = "0";
  }
  wrapper.appendChild(clone);
  return wrapper;
}

// ─── Resolution handling ─────────────────────────────────────────────────────

function computeAutoResolution(height: number): number {
  if (height > 0 && height * 4 <= BROWSER_MAX_HEIGHT) return 4;
  if (height > 0 && height * 3 <= BROWSER_MAX_HEIGHT) return 3;
  if (height > 0 && height * 2 <= BROWSER_MAX_HEIGHT) return 2;
  return 1;
}

/** Clamps the capture resolution so the render fits the browser canvas cap. */
function clampResolution(
  renderedHeight: number,
  resolutionSetting: ImageResolution,
  onProgressUpdate?: ProgressUpdate,
): number {
  let resolution =
    resolutionSetting === "auto"
      ? computeAutoResolution(renderedHeight)
      : resolutionSetting;
  if (renderedHeight * resolution > BROWSER_MAX_HEIGHT) {
    resolution = Math.max(1, Math.floor(BROWSER_MAX_HEIGHT / renderedHeight));
    onProgressUpdate?.({
      message: `[경고] 해상도가 높아 ${resolution}x로 자동 조정됨.`,
    });
  }
  return resolution;
}

// ─── Main entry ──────────────────────────────────────────────────────────────

export interface SaveAsImageOptions extends ExportProgressCallbacks {
  backgroundColor?: string;
}

interface ImageExportContext {
  settings: LogExporterSettings;
  format: ImageFormat;
  bgColor: string;
  baseFilename: string;
  onProgressUpdate?: ProgressUpdate;
}

/** Merges oversized output into a single chunk-split file and downloads it. */
async function exportChunkSections(
  element: HTMLElement,
  finalMaxHeight: number,
  resolution: number,
  ctx: ImageExportContext,
): Promise<void> {
  const blobs: Blob[] = [];
  await forEachSection(element, {
    maxHeight: finalMaxHeight,
    resolution,
    format: ctx.format,
    bgColor: ctx.bgColor,
    onSectionBlob: (b) => {
      blobs.push(b);
    },
    onProgressUpdate: ctx.onProgressUpdate,
  });
  const merged = await mergeImagesVertically(
    blobs,
    ctx.format,
    ctx.onProgressUpdate,
  );
  ctx.onProgressUpdate?.({ message: "파일 다운로드 중..." });
  await delay(DOWNLOAD_PREPARATION_DELAY_MS);
  await downloadBlob(merged.blob, `${ctx.baseFilename}.${merged.ext}`);
}

/** Downloads each message-sized section as its own file. */
async function exportMessageSections(
  element: HTMLElement,
  finalMaxHeight: number,
  resolution: number,
  ctx: ImageExportContext,
): Promise<void> {
  let sectionIndex = 0;
  const numSections = Math.ceil(element.offsetHeight / finalMaxHeight);
  await forEachSection(element, {
    maxHeight: finalMaxHeight,
    resolution,
    format: ctx.format,
    bgColor: ctx.bgColor,
    onSectionBlob: async (b) => {
      ctx.onProgressUpdate?.({
        message: `[섹션 ${sectionIndex + 1}/${numSections}] 파일 저장 중...`,
      });
      // webp sections are rasterized as PNG (html-to-image cannot encode
      // webp directly), so the extension must follow the actual blob.
      await downloadBlob(
        b,
        `${ctx.baseFilename}_part${++sectionIndex}.${ctx.format === "webp" ? "png" : ctx.format}`,
      );
      await delay(DOWNLOAD_PREPARATION_DELAY_MS);
    },
    onProgressUpdate: ctx.onProgressUpdate,
  });
}

/** Captures (or splits) the rendered element and saves it as image file(s). */
async function exportRenderedElement(
  element: HTMLElement,
  ctx: ImageExportContext,
): Promise<void> {
  await inlineRemainingImages(element);
  await waitForMedia(element);

  const scale = getTransformScale(element);
  const renderedHeight = element.offsetHeight * scale;

  const resolution = clampResolution(
    renderedHeight,
    ctx.settings.imageResolution,
    ctx.onProgressUpdate,
  );

  const finalMaxHeight = Math.min(
    ctx.settings.maxImageHeight,
    Math.floor(BROWSER_MAX_HEIGHT / resolution),
  );

  const isTooTall = renderedHeight > finalMaxHeight;
  if (isTooTall && ctx.settings.splitImage === "chunk") {
    await exportChunkSections(element, finalMaxHeight, resolution, ctx);
    return;
  }
  if (isTooTall && ctx.settings.splitImage === "message") {
    await exportMessageSections(element, finalMaxHeight, resolution, ctx);
    return;
  }

  ctx.onProgressUpdate?.({ message: "이미지 데이터 생성 중..." });
  const blob = await captureElementToBlob(element, {
    format: ctx.format,
    bgColor: ctx.bgColor,
    pixelRatio: resolution,
  });
  ctx.onProgressUpdate?.({ message: "파일 다운로드 중..." });
  await delay(DOWNLOAD_PREPARATION_DELAY_MS);
  await downloadBlob(blob, `${ctx.baseFilename}.${ctx.format}`);
}

/**
 * Renders the log offscreen and saves it as image file(s).
 */
export async function saveAsImage(
  data: LogExportData,
  settings: LogExporterSettings,
  colorPalette: ColorPalette,
  ...rest: [ImageFormat, SaveAsImageOptions?]
): Promise<void> {
  const [format, options = {}] = rest;
  const { onProgressStart, onProgressUpdate, onProgressEnd, backgroundColor } =
    options;
  const bgColor = backgroundColor || DEFAULT_BACKGROUND_COLOR;
  const safeCharName = sanitizeFilename(data.charInfo.name);
  const safeChatName = sanitizeFilename(data.charInfo.chatName);
  const baseFilename = `Risu_Log_${safeCharName}_${safeChatName}`;

  try {
    onProgressStart?.("이미지 생성 중...", 1);
    let render: OffscreenRender;
    try {
      render = await renderOffscreen(data, settings, colorPalette);
    } catch (e) {
      throw new Error(`오프스크린 렌더링 실패: ${errorMessage(e)}`, {
        cause: e,
      });
    }
    try {
      await exportRenderedElement(render.element, {
        settings,
        format,
        bgColor,
        baseFilename,
        onProgressUpdate,
      });
    } finally {
      await render.destroy();
    }
  } catch (e) {
    console.error("[logexporter] saveAsImage failed:", e);
    throw e;
  } finally {
    onProgressEnd?.();
  }
}

/** Converts remaining remote images inside an element to data URLs pre-capture. */
async function inlineRemainingImages(element: HTMLElement): Promise<void> {
  const { imageUrlToDataUrl, extractBackgroundImageUrl } =
    await import("./messageRenderer");
  const images = Array.from(element.querySelectorAll<HTMLImageElement>("img"));
  const bgElements = Array.from(
    element.querySelectorAll<HTMLElement>('[style*="background-image"]'),
  );

  await Promise.all([
    ...images.map(async (img) => {
      const src = img.getAttribute("src") ?? "";
      if (src.startsWith("data:")) return;
      if (!src) {
        img.remove();
        return;
      }
      const dataUrl = await imageUrlToDataUrl(src);
      // imageUrlToDataUrl keeps the original URL when it cannot embed it;
      // leaving a broken src here would make html-to-image's own re-fetch
      // error out and reject the capture, so swap in a placeholder instead.
      img.src = dataUrl.startsWith("data:")
        ? dataUrl
        : getImagePlaceholderDataUrl();
    }),
    ...bgElements.map(async (el) => {
      const styleAttr = el.getAttribute("style") ?? "";
      const bgUrl = extractBackgroundImageUrl(styleAttr);
      if (!bgUrl || bgUrl.startsWith("data:")) return;
      const dataUrl = await imageUrlToDataUrl(bgUrl);
      const inline = dataUrl.startsWith("data:")
        ? dataUrl
        : getImagePlaceholderDataUrl();
      el.setAttribute("style", styleAttr.replace(bgUrl, inline));
    }),
  ]);
}