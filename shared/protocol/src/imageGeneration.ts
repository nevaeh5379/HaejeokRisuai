import { Buffer } from "buffer";
import { z } from "zod";
import {
  describeIllustrationError,
  IllustrationRequestError,
} from "./illustration.ts";
import type { JsonObject, JsonValue } from "../json.ts";
import { parseJsonObject } from "../jsonValue.ts";
import {
  generateWithComfyUi,
  generateWithDallE,
  generateWithNovelAI,
  generateWithOpenAICompatible,
  generateWithStability,
  generateWithWebUi,
  rejectKeiProvider,
} from "./imageGenerationProviders.ts";
import {
  generateWithImagen,
  generateWithWavespeed,
} from "./imageGenerationAdvancedProviders.ts";
import { generateWithFal } from "./imageGenerationProviders.ts";
export { createComfyUrlBuilder } from "./imageGenerationProviders.ts";

export type ImageGenerationRequestBody = JsonObject;
export type ImageGenerationResponseData = JsonValue | Uint8Array;

/**
 * Supplies platform-specific HTTP, reference-image and ZIP processing to the provider core.
 *
 * 한국어: 제공자 공통 로직에 플랫폼별 HTTP·참조 이미지·ZIP 처리를 제공하는 실행 계약.
 */
export interface ImageGenerationRuntime {
  /**
   * Sends a JSON request and returns parsed provider data or raw image bytes.
   *
   * 한국어: JSON 요청을 보내 파싱한 제공자 응답 또는 이미지 원시 바이트를 반환하는 함수.
   */
  fetchJson(
    url: string,
    options: {
      body?: ImageGenerationRequestBody;
      headers?: Record<string, string>;
      method?: string;
      rawResponse?: boolean;
    },
  ): Promise<{
    ok: boolean;
    data: ImageGenerationResponseData;
    status?: number;
    headers?: Record<string, string>;
  }>;
  /**
   * Sends a native/raw request, including multipart bodies and image downloads.
   *
   * 한국어: 멀티파트 본문·그림 다운로드를 포함한 네이티브·원시 요청을 보내는 함수.
   */
  fetchNative(url: string, options?: RequestInit): Promise<Response>;
  /**
   * Reads a stored reference or character image by asset path.
   *
   * 한국어: 자산 경로로 저장된 참조·캐릭터 이미지를 읽는 함수.
   */
  readImage(path?: string): Promise<Uint8Array | null>;
  /**
   * Fits base64 reference bytes into the provider's required reference canvas.
   *
   * 한국어: Base64 참조 그림을 제공자가 요구하는 참조 캔버스에 맞추는 함수.
   */
  resizeReference(base64: string): Promise<string>;
  /**
   * Extracts image data from a provider's ZIP response.
   *
   * 한국어: 제공자의 ZIP 응답에서 이미지 데이터를 추출하는 함수.
   */
  unzipImage(data: Uint8Array): Promise<string>;
}

/**
 * Collects existing image-provider configuration independently of illustration instructions.
 *
 * 한국어: 삽화 지침과 분리해 기존 이미지 제공자 연결·생성 설정을 모은 계약.
 *
 * @remarks
 * May include API keys; use transiently and do not copy into illustration metadata.
 * 한국어: API 키가 포함될 수 있으므로 임시 사용하며 삽화 메타데이터에 복사 금지.
 */
export interface ImageGenerationSettings {
  openAIKey: string;
  sdProvider: ImageProviderId;
  webUiUrl: string;
  sdSteps: number;
  sdCFG: number;
  sdConfig: sdConfig;
  NAIImgUrl: string;
  NAIApiKey: string;
  NAIImgModel: string;
  NAII2I: boolean;
  NAIImgConfig: NAIImgConfig;
  google: {
    accessToken: string;
    projectId: string;
  };
  dallEQuality: string;
  stabilityModel: string;
  stabilityKey: string;
  stabllityStyle: string;
  comfyConfig: ComfyConfig;
  comfyUiUrl: string;
  falToken: string;
  falModel: string;
  falLora: string;
  falLoraScale: number;
  ImagenModel: string;
  ImagenImageSize: string;
  ImagenAspectRatio: string;
  ImagenPersonGeneration: string;
  openaiCompatImage: {
    url: string;
    key: string;
    model: string;
    size: string;
    quality: string;
  };
  wavespeedImage: {
    key: string;
    model: string;
    loras: Array<{ path: string; scale: number }>;
    reference_mode: string;
    reference_image: string;
    reference_base64image: string;
  };
}

/**
 * Lists the minimal settings adapters must read for existing image providers.
 *
 * 한국어: 기존 이미지 제공자를 위해 어댑터가 읽어야 할 최소 설정 키 목록.
 */
export const IMAGE_GENERATION_SETTING_KEYS = [
  "sdProvider",
  "webUiUrl",
  "sdConfig",
  "sdSteps",
  "sdCFG",
  "NAIImgModel",
  "NAIImgConfig",
  "NAIApiKey",
  "NAII2I",
  "NAIImgUrl",
  "dallEQuality",
  "openAIKey",
  "stabilityModel",
  "stabllityStyle",
  "stabilityKey",
  "comfyConfig",
  "comfyUiUrl",
  "falModel",
  "falToken",
  "falLora",
  "falLoraScale",
  "ImagenModel",
  "ImagenImageSize",
  "ImagenAspectRatio",
  "ImagenPersonGeneration",
  "google",
  "openaiCompatImage",
  "wavespeedImage",
] as const;

/**
 * Describes WebUI dimensions, sampling and high-resolution generation options.
 *
 * 한국어: WebUI의 크기·샘플링·고해상도 생성 옵션.
 */
interface sdConfig {
  width: number;
  height: number;
  sampler_name: string;
  script_name: string;
  denoising_strength: number;
  enable_hr: boolean;
  hr_scale: number;
  hr_upscaler: string;
}

/**
 * Preserves NovelAI sampling, image-to-image, vibe and character-reference options.
 *
 * 한국어: NovelAI 샘플링·이미지 변환·vibe·캐릭터 참조 기능을 유지하는 설정.
 */
export interface NAIImgConfig {
  width: number;
  height: number;
  sampler: string;
  noise_schedule: string;
  steps: number;
  scale: number;
  cfg_rescale: number;
  sm: boolean;
  sm_dyn: boolean;
  noise: number;
  strength: number;
  image: string;
  base64image: string;
  InfoExtracted: number;
  //add 4
  autoSmea: boolean;
  use_coords: boolean;
  legacy_uc: boolean;
  v4_prompt: NAIImgConfigV4Prompt;
  v4_negative_prompt: NAIImgConfigV4NegativePrompt;
  //add vibe
  reference_image_multiple?: string[];
  reference_strength_multiple?: number[];
  vibe_data?: NAIVibeData;
  vibe_model_selection?: string;
  //add variety+ and decrisp options
  variety_plus: boolean;
  decrisp: boolean;
  //add character reference
  reference_mode: string;
  character_image: string;
  character_base64image: string;
  style_aware: boolean;
}

/**
 * Defines the NovelAI V4 positive caption and ordering options.
 *
 * 한국어: NovelAI V4의 긍정 캡션·좌표·순서 옵션.
 */
export type NAIImgConfigV4Prompt = {
  caption: NAIImgConfigV4Caption;
  use_coords: boolean;
  use_order: boolean;
};

/**
 * Groups the overall caption and per-character captions for NovelAI V4.
 *
 * 한국어: NovelAI V4의 전체 캡션과 캐릭터별 캡션 묶음.
 */
export type NAIImgConfigV4Caption = {
  base_caption: string;
  char_captions: NAIImgConfigV4CharCaption[];
};

/**
 * Associates a NovelAI character caption with its normalized image coordinates.
 *
 * 한국어: NovelAI 캐릭터 캡션과 정규화한 이미지 좌표 정보.
 */
export type NAIImgConfigV4CharCaption = {
  char_caption: string;
  centers: {
    x: number;
    y: number;
  }[];
};

/**
 * Defines the NovelAI V4 negative caption and legacy undesired-content mode.
 *
 * 한국어: NovelAI V4 네거티브 캡션·기존 원하지 않는 내용 처리 옵션.
 */
export type NAIImgConfigV4NegativePrompt = {
  caption: NAIImgConfigV4Caption;
  legacy_uc: boolean;
};

/**
 * Describes an imported NovelAI vibe reference with model-specific cached encodings.
 *
 * 한국어: 모델별 캐시 인코딩과 가져오기 정보를 포함한 NovelAI vibe 참조 데이터.
 */
interface NAIVibeData {
  identifier: string;
  version: number;
  type: string;
  image: string;
  id: string;
  encodings: {
    [key: string]: {
      [key: string]: NAIVibeEncoding;
    };
  };
  name: string;
  thumbnail: string;
  createdAt: number;
  importInfo: {
    model: string;
    information_extracted: number;
    strength: number;
  };
}

/**
 * Stores a NovelAI vibe encoding and its extracted-information setting.
 *
 * 한국어: NovelAI vibe 인코딩과 정보 추출 설정.
 */
export interface NAIVibeEncoding {
  encoding: string;
  params: {
    information_extracted: number;
  };
}

/**
 * Configures a ComfyUI workflow, legacy prompt input nodes and polling timeout.
 *
 * 한국어: ComfyUI 워크플로·기존 방식의 프롬프트 입력 노드·결과 대기 시간 설정.
 */
export interface ComfyWorkflow {
  id: string;
  name: string;
  workflow: string;
}

export interface ComfyConfig {
  workflow: string;
  workflows?: ComfyWorkflow[];
  selectedWorkflowId?: string;
  posNodeID: string;
  posInputName: string;
  negNodeID: string;
  negInputName: string;
  timeout: number;
}

/** Snapshot only the active workflow so image jobs do not copy the entire library. */
export function getComfyGenerationConfig(config: ComfyConfig): ComfyConfig {
  const selected =
    config.workflows?.find((item) => item.id === config.selectedWorkflowId) ??
    config.workflows?.[0];
  const settings = { ...config };
  delete settings.workflows;
  delete settings.selectedWorkflowId;
  return { ...settings, workflow: selected?.workflow ?? config.workflow };
}

/**
 * Character fields read by reference-image modes.
 *
 * 한국어: 참조 이미지 모드에서 읽는 캐릭터 필드.
 */
export interface ImageGenerationCharacter {
  image?: string;
}

/**
 * Result of one provider call: an image data URL or provider URL.
 *
 * 한국어: 제공자 호출 결과. 이미지 데이터 URL 또는 제공자 URL.
 */
export type ImageGenerationResult = string;

/**
 * Per-call state shared by every provider handler.
 *
 * 한국어: 모든 제공자 처리 함수가 공유하는 호출 단위 상태.
 *
 * @remarks
 * `fetchJson` and `fetchNative` are status-preserving wrappers that never resolve with a
 * non-OK response, so handlers only validate the payload of successful responses.
 * 한국어: `fetchJson`·`fetchNative`는 실패 응답을 반환하지 않고 예외로 던지는 래퍼이므로
 * 각 처리 함수는 성공 응답의 본문 검증만 담당.
 */
export interface ImageGenerationContext {
  db: ImageGenerationSettings;
  runtime: ImageGenerationRuntime;
  fetchJson: ImageGenerationRuntime["fetchJson"];
  fetchNative: ImageGenerationRuntime["fetchNative"];
  prompt: string;
  negativePrompt: string;
  currentChar: ImageGenerationCharacter;
}

/**
 * Generates one image with a single provider.
 *
 * 한국어: 단일 제공자로 그림 한 장을 생성하는 처리 함수 형식.
 */
export type ImageProviderHandler = (
  context: ImageGenerationContext,
) => Promise<ImageGenerationResult>;

// ---------------------------------------------------------------------------
// Shared helpers / 공통 도우미
// ---------------------------------------------------------------------------

/**
 * Wraps `runtime.fetchJson` so non-OK responses become classified illustration errors.
 *
 * 한국어: 실패 응답을 분류된 삽화 오류로 바꾸도록 `runtime.fetchJson`을 감싸는 함수.
 *
 * @remarks
 * Preserves transport status before provider-specific code reduces errors to response text.
 * Connection/timeout failures reported in the body win over the HTTP status, because some
 * platforms report browser transport failures as HTTP 400.
 * 한국어: 제공자별 코드가 오류를 응답 문자열로 축약하기 전에 전송 상태를 보존.
 * 일부 플랫폼은 브라우저 전송 실패를 HTTP 400으로 보고하므로 본문의 연결·시간 초과 판정을 우선.
 */
function createStatusPreservingFetchJson(
  runtime: ImageGenerationRuntime,
  provider: ImageProviderId,
): ImageGenerationRuntime["fetchJson"] {
  return async (url, options) => {
    const response = await runtime.fetchJson(url, options);
    if (!response.ok) {
      const transport = describeIllustrationError(response.data, "image");
      const details =
        transport.code === "connection" || transport.code === "timeout"
          ? transport
          : describeIllustrationError({ status: response.status }, "image");
      const diagnostic =
        (provider === "comfyui" || provider === "comfy") &&
        response.status === 400
          ? comfyValidationDiagnostic(response.data)
          : undefined;
      throw new IllustrationRequestError(
        details.code,
        details.status,
        diagnostic,
      );
    }
    return response;
  };
}

/** Retain validation identifiers only; details/extra_info can contain prompt values. */
function parseIdentifier(value: unknown): string | null {
  return typeof value === "string" &&
    /^[a-zA-Z_][a-zA-Z0-9_]{0,79}$/.test(value)
    ? value
    : null;
}

function comfyNodeErrorLine(id: string, candidate: unknown): string | null {
  const error = responseObject(candidate);
  const type = error ? parseIdentifier(error.type) : null;
  if (!type) return null;
  const input = error
    ? parseIdentifier(responseObject(error.extra_info)?.input_name)
    : null;
  return `Node ${id}: ${type}${input ? ` (${input})` : ""}`;
}

function comfyNodeDiagnostics(id: string, value: unknown): string[] {
  if (!/^\d+(?::\d+)*$/.test(id) || id.length > 80) return [];
  const node = responseObject(value);
  const errors = node ? responseObject(node.errors)?.errors : undefined;
  if (!Array.isArray(errors)) return [];
  const lines: string[] = [];
  for (const candidate of errors.slice(0, 3)) {
    const line = comfyNodeErrorLine(id, candidate);
    if (line) lines.push(line);
  }
  return lines;
}

function comfyValidationDiagnostic(data: unknown): string | undefined {
  let parsed: unknown = data;
  if (typeof data === "string") {
    try {
      parsed = JSON.parse(data);
    } catch {
      return undefined;
    }
  }

  const response = responseObject(parsed);
  if (!response) return undefined;
  const lines: string[] = [];
  const errorType = parseIdentifier(responseObject(response.error)?.type);
  if (errorType) lines.push(`ComfyUI: ${errorType}`);
  const nodeErrors = responseObject(response.node_errors);
  if (nodeErrors) {
    for (const [id, value] of Object.entries(nodeErrors).slice(0, 8)) {
      lines.push(...comfyNodeDiagnostics(id, value));
    }
  }

  return lines.length ? lines.join("\n").slice(0, 1024) : undefined;
}

/**
 * Wraps `runtime.fetchNative` so non-OK responses become HTTP-status illustration errors.
 *
 * 한국어: 실패 응답을 HTTP 상태 기반 삽화 오류로 바꾸도록 `runtime.fetchNative`를 감싸는 함수.
 */
function createStatusPreservingFetchNative(
  runtime: ImageGenerationRuntime,
): ImageGenerationRuntime["fetchNative"] {
  return async (url, options) => {
    const response = await runtime.fetchNative(url, options);
    if (!response.ok) {
      const details = describeIllustrationError(
        { status: response.status },
        "image",
      );
      throw new IllustrationRequestError(details.code, details.status);
    }
    return response;
  };
}

/**
 * Chooses an inclusive integer seed range for provider requests.
 *
 * 한국어: 제공자 요청용 시드를 양 끝을 포함하는 정수 범위에서 선택하는 함수.
 */
export function randomInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

/**
 * Converts provider failures into thrown errors without depending on application alerts.
 *
 * 한국어: 앱 알림 모듈에 의존하지 않고 제공자 실패를 예외로 전달하는 함수.
 */
export function throwProviderError(error: unknown): never {
  throw error instanceof Error
    ? error
    : new Error(
        typeof error === "string" ? error : "Image provider request failed",
      );
}

/**
 * Runs a provider step and normalizes any non-Error throw into an `Error`.
 *
 * 한국어: 제공자 단계를 실행하고 Error가 아닌 예외 값을 `Error`로 정규화하는 함수.
 *
 * @remarks
 * Only wraps the same scopes that the original provider branches guarded with try/catch.
 * 한국어: 기존 제공자 분기에서 try/catch로 감싸던 범위에만 동일하게 적용.
 */
export async function rethrowAsError<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (error) {
    return throwProviderError(error);
  }
}

/**
 * Waits for the given number of milliseconds between polling attempts.
 *
 * 한국어: 결과 조회 사이에 지정한 밀리초만큼 기다리는 함수.
 */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function responseObject(value: unknown): JsonObject | null {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    value instanceof Uint8Array
  ) {
    return null;
  }
  return parseJsonObject(value);
}

interface ComfyOutputImage {
  filename: string;
  subfolder: string;
  type: string;
}

interface ComfyHistoryOutput {
  images?: ComfyOutputImage[];
}

export interface ComfyHistoryItem {
  outputs: Record<string, ComfyHistoryOutput>;
}

function parseComfyOutputImage(value: unknown): ComfyOutputImage | null {
  const image = responseObject(value);
  if (
    !image ||
    typeof image.filename !== "string" ||
    typeof image.subfolder !== "string" ||
    typeof image.type !== "string"
  ) {
    return null;
  }
  return { filename: image.filename, subfolder: image.subfolder, type: image.type };
}

export function parseComfyHistoryItem(
  value: unknown,
): ComfyHistoryItem | null {
  const outputs = responseObject(responseObject(value)?.outputs);
  if (!outputs) return null;
  const result: ComfyHistoryItem["outputs"] = {};
  for (const [key, item] of Object.entries(outputs)) {
    const output = responseObject(item);
    const images = output?.images;
    result[key] = {
      images: Array.isArray(images)
        ? images.map(parseComfyOutputImage).filter((image) => image !== null)
        : undefined,
    };
  }
  return { outputs: result };
}

/**
 * Wraps base64 PNG bytes in a data URL.
 *
 * 한국어: Base64 PNG 데이터를 데이터 URL로 감싸는 함수.
 */
export function toPngDataUrl(base64: string): string {
  return `data:image/png;base64,${base64}`;
}

/**
 * Reads the character's default image as base64, or returns an empty string when missing.
 *
 * 한국어: 캐릭터 기본 이미지를 Base64로 읽고, 없으면 빈 문자열을 반환하는 함수.
 */
export async function readCharacterImageBase64(
  runtime: ImageGenerationRuntime,
  currentChar: ImageGenerationCharacter,
): Promise<string> {
  const image = await runtime.readImage(currentChar.image);
  return image ? Buffer.from(image).toString("base64") : "";
}

export const IMAGE_PROVIDER_HANDLERS = {
  webui: generateWithWebUi,
  novelai: generateWithNovelAI,
  dalle: generateWithDallE,
  stability: generateWithStability,
  comfy: generateWithComfyUi,
  comfyui: generateWithComfyUi,
  kei: rejectKeiProvider,
  fal: generateWithFal,
  Imagen: generateWithImagen,
  "openai-compat": generateWithOpenAICompatible,
  wavespeed: generateWithWavespeed,
} as const satisfies Record<string, ImageProviderHandler>;

/**
 * Union of every provider ID that has a registered handler, derived directly from `IMAGE_PROVIDER_HANDLERS`.
 *
 * 한국어: `IMAGE_PROVIDER_HANDLERS`에서 직접 도출한 등록된 제공자 ID 유니온 타입.
 */
export type ImageProviderId = keyof typeof IMAGE_PROVIDER_HANDLERS;

/**
 * Array of every registered provider ID, derived directly from `IMAGE_PROVIDER_HANDLERS` keys.
 *
 * 한국어: `IMAGE_PROVIDER_HANDLERS`의 키로부터 직접 도출한 등록된 제공자 ID 배열.
 */
const IMAGE_PROVIDER_ID_VALUES = [
  "webui",
  "novelai",
  "dalle",
  "stability",
  "comfy",
  "comfyui",
  "kei",
  "fal",
  "Imagen",
  "openai-compat",
  "wavespeed",
] as const satisfies readonly ImageProviderId[];
const imageProviderIdSchema = z.enum(IMAGE_PROVIDER_ID_VALUES);
export const IMAGE_PROVIDER_IDS: readonly ImageProviderId[] = Object.freeze([
  ...IMAGE_PROVIDER_ID_VALUES,
]);

/**
 * Narrows a stored `sdProvider` string to a provider that has a registered handler.
 *
 * 한국어: 저장된 `sdProvider` 문자열을 등록된 처리 함수가 있는 제공자 ID로 좁히는 타입 가드.
 *
 * @remarks
 * Uses an own-property check so inherited keys such as `toString` never match.
 * 한국어: `toString` 같은 상속 키가 일치하지 않도록 자체 속성만 검사.
 */
function parseImageProviderId(
  value: string,
): ImageProviderId | null {
  const parsed = imageProviderIdSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Builds, executes and decodes a request for the selected existing image provider.
 *
 * 한국어: 선택한 기존 이미지 제공자의 요청 구성·실행·결과 해석을 처리하는 공통 함수.
 *
 * @param db - Image-provider settings, including transient credentials. / 임시 인증 정보를 포함한 이미지 제공자 설정.
 * @param runtime - Browser or Node transport/image-processing operations. / 브라우저·Node 전송 및 이미지 처리 동작.
 * @param genPrompt - Final positive prompt. / 최종 긍정 프롬프트.
 * @param currentChar - Character image used by applicable reference modes. / 참조 모드에서 사용할 캐릭터 이미지.
 * @param neg - Final negative prompt where supported. / 지원 제공자에 적용할 최종 네거티브 프롬프트.
 * @returns An image data URL or provider URL. / 이미지 데이터 URL·제공자 URL.
 * @throws For unsupported providers, missing configuration, transport or decoding errors. / 미지원 제공자·설정 누락·전송·해석 오류 시.
 * @remarks
 * Creates no chat metadata or inlay assets; callers are responsible for storing the returned image.
 * Provider-specific request building and polling live in the per-provider handlers above.
 * 한국어: 채팅 메타데이터·인레이 자산 저장은 수행하지 않으며 반환한 그림 저장은 호출부에서 처리.
 * 제공자별 요청 구성·비동기 결과 조회는 위의 제공자별 처리 함수에서 담당.
 */
export function executeImageGeneration(
  ...args: [
    ImageGenerationSettings,
    ImageGenerationRuntime,
    string,
    ImageGenerationCharacter,
    string,
  ]
): Promise<string> {
  const [db, runtime, genPrompt, currentChar, neg] = args;
  const provider = parseImageProviderId(db.sdProvider);
  if (!provider) {
    throwProviderError(`Unsupported image provider: ${db.sdProvider}`);
  }

  return IMAGE_PROVIDER_HANDLERS[provider]({
    db,
    runtime,
    fetchJson: createStatusPreservingFetchJson(runtime, provider),
    fetchNative: createStatusPreservingFetchNative(runtime),
    prompt: genPrompt,
    negativePrompt: neg,
    currentChar,
  });
}
