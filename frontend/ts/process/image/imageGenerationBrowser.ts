import type {
  ComfyConfig,
  ImageGenerationRuntime,
  ImageGenerationSettings,
  ImageGenerationResponseData,
} from "@risuai/protocol/src/imageGeneration.ts";
import {
  IMAGE_GENERATION_SETTING_KEYS,
  getComfyGenerationConfig,
} from "@risuai/protocol/src/imageGeneration.ts";
import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import { fetchNative, globalFetch, readImage } from "../../core/globalApi.svelte";
import { processZip } from "../files/processzip";
import { safeStructuredClone } from "../../util/polyfill";
import { z } from "zod";

const FALLBACK_COMFY_CONFIG: ComfyConfig = {
  workflow: "",
  posNodeID: "",
  posInputName: "",
  negNodeID: "",
  negInputName: "",
  timeout: 0,
};

/** One image-provider setting key read from root settings. */
type ImageSettingKey = (typeof IMAGE_GENERATION_SETTING_KEYS)[number];

/** Raw stored values for every image-provider setting key. */
type ImageSettingValues = {
  [K in ImageSettingKey]: SettingFields[K] | undefined;
};

/**
 * Falls back to a default when a stored setting is missing.
 * 저장된 설정이 없을 때 기본값으로 대체하는 함수.
 */
function orDefault<T>(value: T | undefined, fallback: T): T {
  return value === undefined ? fallback : value;
}

/**
 * Maps a stored provider selection onto a registered provider id.
 * 저장된 제공자 선택을 등록된 제공자 id로 바꾸는 함수.
 */
function normalizeSdProvider(
  value: ImageSettingValues["sdProvider"],
): ImageGenerationSettings["sdProvider"] {
  if (value === undefined || value === "") return "webui";
  return value;
}

/**
 * Builds the empty WebUI sampling defaults.
 * 빈 WebUI 샘플링 기본값을 만드는 함수.
 */
function createDefaultSdConfig(): ImageGenerationSettings["sdConfig"] {
  return {
    width: 0,
    height: 0,
    sampler_name: "",
    script_name: "",
    denoising_strength: 0,
    enable_hr: false,
    hr_scale: 1,
    hr_upscaler: "",
  };
}

/**
 * Builds the empty NovelAI image defaults.
 * 빈 NovelAI 이미지 기본값을 만드는 함수.
 */
function createDefaultNaiImgConfig(): ImageGenerationSettings["NAIImgConfig"] {
  return {
    width: 0,
    height: 0,
    sampler: "",
    noise_schedule: "",
    steps: 0,
    scale: 0,
    cfg_rescale: 0,
    sm: false,
    sm_dyn: false,
    noise: 0,
    strength: 0,
    image: "",
    base64image: "",
    InfoExtracted: 0,
    autoSmea: false,
    use_coords: false,
    legacy_uc: false,
    v4_prompt: {
      caption: { base_caption: "", char_captions: [] },
      use_coords: false,
      use_order: false,
    },
    v4_negative_prompt: {
      caption: { base_caption: "", char_captions: [] },
      legacy_uc: false,
    },
    variety_plus: false,
    decrisp: false,
    reference_mode: "",
    character_image: "",
    character_base64image: "",
    style_aware: false,
  };
}

/**
 * Reads every image-provider setting key from root settings.
 * 모든 이미지 제공자 설정 키를 루트 설정에서 읽는 함수.
 */
async function readImageSettingValues(
  sql: ISqlStorage,
): Promise<ImageSettingValues> {
  const globalSettings = await sql.setting.getMany([
    ...IMAGE_GENERATION_SETTING_KEYS,
  ]);
  return {
    sdProvider: safeStructuredClone(globalSettings.sdProvider),
    webUiUrl: safeStructuredClone(globalSettings.webUiUrl),
    sdConfig: safeStructuredClone(globalSettings.sdConfig),
    sdSteps: safeStructuredClone(globalSettings.sdSteps),
    sdCFG: safeStructuredClone(globalSettings.sdCFG),
    NAIImgModel: safeStructuredClone(globalSettings.NAIImgModel),
    NAIImgConfig: safeStructuredClone(globalSettings.NAIImgConfig),
    NAIApiKey: safeStructuredClone(globalSettings.NAIApiKey),
    NAII2I: safeStructuredClone(globalSettings.NAII2I),
    NAIImgUrl: safeStructuredClone(globalSettings.NAIImgUrl),
    dallEQuality: safeStructuredClone(globalSettings.dallEQuality),
    openAIKey: safeStructuredClone(globalSettings.openAIKey),
    stabilityModel: safeStructuredClone(globalSettings.stabilityModel),
    stabllityStyle: safeStructuredClone(globalSettings.stabllityStyle),
    stabilityKey: safeStructuredClone(globalSettings.stabilityKey),
    comfyConfig: safeStructuredClone(globalSettings.comfyConfig),
    comfyUiUrl: safeStructuredClone(globalSettings.comfyUiUrl),
    falModel: safeStructuredClone(globalSettings.falModel),
    falToken: safeStructuredClone(globalSettings.falToken),
    falLora: safeStructuredClone(globalSettings.falLora),
    falLoraScale: safeStructuredClone(globalSettings.falLoraScale),
    ImagenModel: safeStructuredClone(globalSettings.ImagenModel),
    ImagenImageSize: safeStructuredClone(globalSettings.ImagenImageSize),
    ImagenAspectRatio: safeStructuredClone(globalSettings.ImagenAspectRatio),
    ImagenPersonGeneration: safeStructuredClone(
      globalSettings.ImagenPersonGeneration,
    ),
    google: safeStructuredClone(globalSettings.google),
    openaiCompatImage: safeStructuredClone(globalSettings.openaiCompatImage),
    wavespeedImage: safeStructuredClone(globalSettings.wavespeedImage),
  };
}

/**
 * Fills missing provider settings with empty defaults and snapshots Comfy.
 * 누락된 제공자 설정을 빈 기본값으로 채우고 Comfy를 스냅샷하는 함수.
 */
function buildImageGenerationSettings(
  values: ImageSettingValues,
): ImageGenerationSettings {
  return {
    openAIKey: orDefault(values.openAIKey, ""),
    sdProvider: normalizeSdProvider(values.sdProvider),
    webUiUrl: orDefault(values.webUiUrl, ""),
    sdSteps: orDefault(values.sdSteps, 0),
    sdCFG: orDefault(values.sdCFG, 0),
    sdConfig: orDefault(values.sdConfig, createDefaultSdConfig()),
    NAIImgUrl: orDefault(values.NAIImgUrl, ""),
    NAIApiKey: orDefault(values.NAIApiKey, ""),
    NAIImgModel: orDefault(values.NAIImgModel, ""),
    NAII2I: orDefault(values.NAII2I, false),
    NAIImgConfig: orDefault(values.NAIImgConfig, createDefaultNaiImgConfig()),
    google: orDefault(values.google, { accessToken: "", projectId: "" }),
    dallEQuality: orDefault(values.dallEQuality, ""),
    stabilityModel: orDefault(values.stabilityModel, ""),
    stabilityKey: orDefault(values.stabilityKey, ""),
    stabllityStyle: orDefault(values.stabllityStyle, ""),
    comfyConfig: safeStructuredClone(
      getComfyGenerationConfig(values.comfyConfig ?? FALLBACK_COMFY_CONFIG),
    ),
    comfyUiUrl: orDefault(values.comfyUiUrl, ""),
    falToken: orDefault(values.falToken, ""),
    falModel: orDefault(values.falModel, ""),
    falLora: orDefault(values.falLora, ""),
    falLoraScale: orDefault(values.falLoraScale, 0),
    ImagenModel: orDefault(values.ImagenModel, ""),
    ImagenImageSize: orDefault(values.ImagenImageSize, ""),
    ImagenAspectRatio: orDefault(values.ImagenAspectRatio, ""),
    ImagenPersonGeneration: orDefault(values.ImagenPersonGeneration, ""),
    openaiCompatImage: orDefault(values.openaiCompatImage, {
      url: "",
      key: "",
      model: "",
      size: "",
      quality: "",
    }),
    wavespeedImage: orDefault(values.wavespeedImage, {
      key: "",
      model: "",
      loras: [],
      reference_mode: "",
      reference_image: "",
      reference_base64image: "",
    }),
  };
}

/**
 * Copies only image-provider settings from their owning global store.
 * 범용 저장소에서 실제 이미지 제공자 설정만 복사하는 함수.
 *
 * @returns A detached settings snapshot for one generation request. / 생성 요청 하나에 사용할 독립 설정 사본.
 */
export async function getImageGenerationSettings(): Promise<ImageGenerationSettings> {
  const sql = await getSqlStorage();
  return buildImageGenerationSettings(await readImageSettingValues(sql));
}

const jsonValueSchema = z.json();

function toResponseData(data: unknown): ImageGenerationResponseData {
  if (data instanceof Uint8Array) return data;
  const parsed = jsonValueSchema.safeParse(data);
  if (parsed.success) return parsed.data;
  throw new Error("Provider returned invalid response data");
}

function toGlobalFetchMethod(
  method: string | undefined,
): "POST" | "GET" | undefined {
  if (method === undefined) return undefined;
  if (method === "GET") return "GET";
  return "POST";
}

function toHeaderRecord(
  headers: HeadersInit | undefined,
): { [key: string]: string } | undefined {
  if (!headers) return undefined;
  if (headers instanceof Headers) return Object.fromEntries(headers.entries());
  if (Array.isArray(headers)) return Object.fromEntries(headers);
  return headers;
}

function toNativeBody(
  body: BodyInit | null | undefined,
): string | Uint8Array | ArrayBuffer | undefined {
  if (body === null || body === undefined) return undefined;
  if (typeof body === "string") return body;
  if (body instanceof Uint8Array) return body;
  if (body instanceof ArrayBuffer) return body;
  return undefined;
}

/**
 * Connects the shared image core to app HTTP, stored images, ZIP decoding and canvas processing.
 *
 * 한국어: 공통 이미지 로직을 앱 HTTP·저장 이미지·ZIP 해석·캔버스 처리에 연결하는 어댑터.
 */
export const browserImageRuntime: ImageGenerationRuntime = {
  /**
   * Routes JSON provider requests through the app's platform-aware transport.
   *
   * 한국어: JSON 제공자 요청을 앱의 플랫폼별 전송 경로로 보내는 함수.
   */
  fetchJson: async (url, options) => {
    const result = await globalFetch(url, {
      body: options.body,
      headers: options.headers,
      rawResponse: options.rawResponse,
      method: toGlobalFetchMethod(options.method),
    });
    return {
      ok: result.ok,
      data: toResponseData(result.data),
      status: result.status,
      headers: result.headers,
    };
  },
  /**
   * Uses raw browser fetch for multipart bodies and app native transport otherwise.
   *
   * 한국어: 멀티파트 본문은 브라우저 원시 fetch로, 나머지는 앱 네이티브 전송으로 보내는 함수.
   *
   * @remarks
   * Stability multipart bodies cannot be encoded by the native JSON transport.
   * 한국어: 네이티브 JSON 전송에서 인코딩할 수 없는 Stability 멀티파트 요청을 위한 분기.
   */
  fetchNative: (url, options) =>
    options?.body instanceof FormData
      ? fetch(url, options)
      : fetchNative(url, {
          body: toNativeBody(options?.body),
          headers: toHeaderRecord(options?.headers),
          method: options?.method === "GET" ? "GET" : undefined,
          signal: options?.signal ?? undefined,
        }),
  readImage,
  unzipImage: processZip,
  /**
   * Fits a base64 reference into a black 1472-square PNG and releases canvas/image resources.
   *
   * 한국어: Base64 참조 그림을 검은 1472 정사각 PNG에 맞추고 이미지·캔버스 자원을 해제하는 함수.
   *
   * @param base64 - Reference bytes without the data URL prefix. / 데이터 URL 접두사를 제외한 참조 바이트.
   * @returns Resized PNG bytes in base64, or an empty string for empty input. / 크기를 조정한 PNG의 Base64 또는 빈 입력이면 빈 문자열.
   */
  resizeReference: async (base64) => {
    if (!base64) return "";
    const img = new Image();
    const canvas = document.createElement("canvas");
    try {
      img.src = `data:image/png;base64,${base64}`;
      await img.decode();
      canvas.width = canvas.height = 1472;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Image canvas is unavailable");
      const scale = Math.min(1472 / img.naturalWidth, 1472 / img.naturalHeight);
      const width = Math.floor(img.naturalWidth * scale),
        height = Math.floor(img.naturalHeight * scale);
      ctx.fillStyle = "black";
      ctx.fillRect(0, 0, 1472, 1472);
      ctx.drawImage(
        img,
        (1472 - width) / 2,
        (1472 - height) / 2,
        width,
        height,
      );
      const dataUrl = canvas.toDataURL("image/png");
      const commaIndex = dataUrl.indexOf(",");
      return commaIndex >= 0 ? dataUrl.slice(commaIndex + 1) : dataUrl;
    } finally {
      img.src = "";
      canvas.width = canvas.height = 0;
    }
  },
};