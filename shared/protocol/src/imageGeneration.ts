import { Buffer } from "buffer";
import { z } from "zod";
import { toBoundaryError } from "../boundaries/error.ts";
import {
  createNullableBoundaryParser,
  safeParseBoundaryValue,
  safeParseJsonWithSchema,
} from "../boundaries/json.ts";
import {
  describeIllustrationError,
  IllustrationRequestError,
} from "./illustration.ts";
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

/**
 * Every provider ID whose handler is registered in `IMAGE_PROVIDER_HANDLERS`.
 *
 * 한국어: `IMAGE_PROVIDER_HANDLERS`에 처리 함수가 등록된 모든 제공자 ID 배열.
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
] as const;
const imageProviderIdSchema = z.enum(IMAGE_PROVIDER_ID_VALUES);

/**
 * Union of every provider ID accepted by `imageProviderIdSchema`.
 *
 * 한국어: `imageProviderIdSchema`가 허용하는 모든 제공자 ID 유니온 타입.
 */
export type ImageProviderId = z.infer<typeof imageProviderIdSchema>;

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
} as const satisfies Record<ImageProviderId, ImageProviderHandler>;

export const IMAGE_PROVIDER_IDS: readonly ImageProviderId[] = Object.freeze([
  ...IMAGE_PROVIDER_ID_VALUES,
]);

/**
 * Describes WebUI dimensions, sampling and high-resolution generation options.
 *
 * 한국어: WebUI의 크기·샘플링·고해상도 생성 옵션.
 */
export const sdConfigSchema = z.strictObject({
  width: z.number(),
  height: z.number(),
  sampler_name: z.string(),
  script_name: z.string(),
  denoising_strength: z.number(),
  enable_hr: z.boolean(),
  hr_scale: z.number(),
  hr_upscaler: z.string(),
});
export type sdConfig = z.infer<typeof sdConfigSchema>;

/**
 * Associates a NovelAI character caption with its normalized image coordinates.
 *
 * 한국어: NovelAI 캐릭터 캡션과 정규화한 이미지 좌표 정보.
 */
export const naiImgConfigV4CharCaptionSchema = z.strictObject({
  char_caption: z.string(),
  centers: z.array(z.strictObject({ x: z.number(), y: z.number() })),
});
export type NAIImgConfigV4CharCaption = z.infer<
  typeof naiImgConfigV4CharCaptionSchema
>;

/**
 * Groups the overall caption and per-character captions for NovelAI V4.
 *
 * 한국어: NovelAI V4의 전체 캡션과 캐릭터별 캡션 묶음.
 */
export const naiImgConfigV4CaptionSchema = z.strictObject({
  base_caption: z.string(),
  char_captions: z.array(naiImgConfigV4CharCaptionSchema),
});
export type NAIImgConfigV4Caption = z.infer<
  typeof naiImgConfigV4CaptionSchema
>;

/**
 * Defines the NovelAI V4 positive caption and ordering options.
 *
 * 한국어: NovelAI V4의 긍정 캡션·좌표·순서 옵션.
 */
export const naiImgConfigV4PromptSchema = z.strictObject({
  caption: naiImgConfigV4CaptionSchema,
  use_coords: z.boolean(),
  use_order: z.boolean(),
});
export type NAIImgConfigV4Prompt = z.infer<
  typeof naiImgConfigV4PromptSchema
>;

/**
 * Defines the NovelAI V4 negative caption and legacy undesired-content mode.
 *
 * 한국어: NovelAI V4 네거티브 캡션·기존 원하지 않는 내용 처리 옵션.
 */
export const naiImgConfigV4NegativePromptSchema = z.strictObject({
  caption: naiImgConfigV4CaptionSchema,
  legacy_uc: z.boolean(),
});
export type NAIImgConfigV4NegativePrompt = z.infer<
  typeof naiImgConfigV4NegativePromptSchema
>;

/**
 * Stores a NovelAI vibe encoding and its extracted-information setting.
 *
 * 한국어: NovelAI vibe 인코딩과 정보 추출 설정.
 */
export const naiVibeEncodingSchema = z.strictObject({
  encoding: z.string(),
  params: z.strictObject({ information_extracted: z.number() }),
});
export type NAIVibeEncoding = z.infer<typeof naiVibeEncodingSchema>;

/**
 * Describes an imported NovelAI vibe reference with model-specific cached encodings.
 *
 * 한국어: 모델별 캐시 인코딩과 가져오기 정보를 포함한 NovelAI vibe 참조 데이터.
 */
export const naiVibeDataSchema = z.strictObject({
  identifier: z.string(),
  version: z.number(),
  type: z.string(),
  image: z.string(),
  id: z.string(),
  encodings: z.record(
    z.string(),
    z.record(z.string(), naiVibeEncodingSchema),
  ),
  name: z.string(),
  thumbnail: z.string(),
  createdAt: z.number(),
  importInfo: z.strictObject({
    model: z.string(),
    information_extracted: z.number(),
    strength: z.number(),
  }),
});
export type NAIVibeData = z.infer<typeof naiVibeDataSchema>;

/**
 * Preserves NovelAI sampling, image-to-image, vibe and character-reference options.
 *
 * 한국어: NovelAI 샘플링·이미지 변환·vibe·캐릭터 참조 기능을 유지하는 설정.
 */
export const naiImgConfigSchema = z.strictObject({
  width: z.number(),
  height: z.number(),
  sampler: z.string(),
  noise_schedule: z.string(),
  steps: z.number(),
  scale: z.number(),
  cfg_rescale: z.number(),
  sm: z.boolean(),
  sm_dyn: z.boolean(),
  noise: z.number(),
  strength: z.number(),
  image: z.string(),
  base64image: z.string(),
  InfoExtracted: z.number(),
  autoSmea: z.boolean(),
  use_coords: z.boolean(),
  legacy_uc: z.boolean(),
  v4_prompt: naiImgConfigV4PromptSchema,
  v4_negative_prompt: naiImgConfigV4NegativePromptSchema,
  reference_image_multiple: z.array(z.string()).optional(),
  reference_strength_multiple: z.array(z.number()).optional(),
  vibe_data: naiVibeDataSchema.optional(),
  vibe_model_selection: z.string().optional(),
  variety_plus: z.boolean(),
  decrisp: z.boolean(),
  reference_mode: z.string(),
  character_image: z.string(),
  character_base64image: z.string(),
  style_aware: z.boolean(),
});
export type NAIImgConfig = z.infer<typeof naiImgConfigSchema>;

/**
 * Configures a ComfyUI workflow, legacy prompt input nodes and polling timeout.
 *
 * 한국어: ComfyUI 워크플로·기존 방식의 프롬프트 입력 노드·결과 대기 시간 설정.
 */
export const comfyWorkflowSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  workflow: z.string(),
});
export type ComfyWorkflow = z.infer<typeof comfyWorkflowSchema>;

/**
 * Configures a ComfyUI workflow, legacy prompt input nodes and polling timeout.
 *
 * 한국어: ComfyUI 워크플로·기존 방식의 프롬프트 입력 노드·결과 대기 시간 설정.
 */
export const comfyConfigSchema = z.strictObject({
  workflow: z.string(),
  workflows: z.array(comfyWorkflowSchema).optional(),
  selectedWorkflowId: z.string().optional(),
  posNodeID: z.string(),
  posInputName: z.string(),
  negNodeID: z.string(),
  negInputName: z.string(),
  timeout: z.number(),
});
export type ComfyConfig = z.infer<typeof comfyConfigSchema>;

export const imageLoraSchema = z.strictObject({
  path: z.string(),
  scale: z.number(),
});
export type ImageLora = z.infer<typeof imageLoraSchema>;

/**
 * Collects existing image-provider configuration independently of illustration instructions.
 *
 * 한국어: 삽화 지침과 분리해 기존 이미지 제공자 연결·생성 설정을 모은 계약.
 *
 * @remarks
 * May include API keys; use transiently and do not copy into illustration metadata.
 * 한국어: API 키가 포함될 수 있으므로 임시 사용하며 삽화 메타데이터에 복사 금지.
 */
export const imageGenerationSettingsSchema = z.strictObject({
  openAIKey: z.string(),
  sdProvider: imageProviderIdSchema,
  webUiUrl: z.string(),
  sdSteps: z.number(),
  sdCFG: z.number(),
  sdConfig: sdConfigSchema,
  NAIImgUrl: z.string(),
  NAIApiKey: z.string(),
  NAIImgModel: z.string(),
  NAII2I: z.boolean(),
  NAIImgConfig: naiImgConfigSchema,
  google: z.strictObject({
    accessToken: z.string(),
    projectId: z.string(),
  }),
  dallEQuality: z.string(),
  stabilityModel: z.string(),
  stabilityKey: z.string(),
  stabllityStyle: z.string(),
  comfyConfig: comfyConfigSchema,
  comfyUiUrl: z.string(),
  falToken: z.string(),
  falModel: z.string(),
  falLora: z.string(),
  falLoraScale: z.number(),
  ImagenModel: z.string(),
  ImagenImageSize: z.string(),
  ImagenAspectRatio: z.string(),
  ImagenPersonGeneration: z.string(),
  openaiCompatImage: z.strictObject({
    url: z.string(),
    key: z.string(),
    model: z.string(),
    size: z.string(),
    quality: z.string(),
  }),
  wavespeedImage: z.strictObject({
    key: z.string(),
    model: z.string(),
    loras: z.array(imageLoraSchema),
    reference_mode: z.string(),
    reference_image: z.string(),
    reference_base64image: z.string(),
  }),
});
export type ImageGenerationSettings = z.infer<
  typeof imageGenerationSettingsSchema
>;

/**
 * Character fields read by reference-image modes.
 *
 * 한국어: 참조 이미지 모드에서 읽는 캐릭터 필드.
 */
export const imageGenerationCharacterSchema = z.strictObject({
  image: z.string().optional(),
});
export type ImageGenerationCharacter = z.infer<
  typeof imageGenerationCharacterSchema
>;

export const webUiTxt2ImgRequestBodySchema = z.strictObject({
  width: z.number(),
  height: z.number(),
  seed: z.number(),
  steps: z.number(),
  cfg_scale: z.number(),
  prompt: z.string(),
  negative_prompt: z.string(),
  sampler_name: z.string(),
  enable_hr: z.boolean(),
  denoising_strength: z.number(),
  hr_scale: z.number(),
  hr_upscaler: z.string(),
});
export type WebUiTxt2ImgRequestBody = z.infer<
  typeof webUiTxt2ImgRequestBodySchema
>;

const novelAIDirectorReferenceSchema = z.strictObject({
  caption: z.strictObject({
    base_caption: z.string(),
    char_captions: z.array(naiImgConfigV4CharCaptionSchema),
  }),
  legacy_uc: z.boolean(),
});
export type NovelAIDirectorReference = z.infer<
  typeof novelAIDirectorReferenceSchema
>;

export const novelAIParametersSchema = z.strictObject({
  params_version: z.number(),
  add_original_image: z.boolean(),
  cfg_rescale: z.number(),
  controlnet_strength: z.number(),
  dynamic_thresholding: z.boolean(),
  n_samples: z.number(),
  width: z.number(),
  height: z.number(),
  sampler: z.string(),
  steps: z.number(),
  scale: z.number(),
  negative_prompt: z.string(),
  sm: z.boolean().optional(),
  sm_dyn: z.boolean().optional(),
  noise_schedule: z.string(),
  normalize_reference_strength_multiple: z.boolean(),
  ucPreset: z.number(),
  uncond_scale: z.number(),
  qualityToggle: z.boolean(),
  legacy_v3_extend: z.boolean(),
  legacy: z.boolean(),
  autoSmea: z.boolean(),
  use_coords: z.boolean(),
  legacy_uc: z.boolean(),
  v4_prompt: naiImgConfigV4PromptSchema,
  v4_negative_prompt: naiImgConfigV4NegativePromptSchema,
  reference_image_multiple: z.array(z.string()),
  reference_strength_multiple: z.array(z.number()),
  image: z.string().optional(),
  strength: z.number().optional(),
  noise: z.number().optional(),
  seed: z.number(),
  extra_noise_seed: z.number(),
  prefer_brownian: z.boolean(),
  deliberate_euler_ancestral_bug: z.boolean(),
  skip_cfg_above_sigma: z.number().nullable(),
  director_reference_images: z.array(z.string()),
  director_reference_descriptions: z.array(novelAIDirectorReferenceSchema),
  director_reference_information_extracted: z.array(z.number()),
  director_reference_strength_values: z.array(z.number()),
});
export type NovelAIParameters = z.infer<typeof novelAIParametersSchema>;

export const novelAIImageRequestBodySchema = z.strictObject({
  input: z.string(),
  model: z.string(),
  action: z.string().optional(),
  parameters: novelAIParametersSchema,
});
export type NovelAIImageRequestBody = z.infer<
  typeof novelAIImageRequestBodySchema
>;

export const novelAIRequestSchema = z.strictObject({
  body: novelAIImageRequestBodySchema,
  headers: z.record(z.string(), z.string()),
  rawResponse: z.boolean(),
});
export type NovelAIRequest = z.infer<typeof novelAIRequestSchema>;

export const dallEImageRequestBodySchema = z.strictObject({
  prompt: z.string(),
  model: z.literal("dall-e-3"),
  response_format: z.literal("b64_json"),
  style: z.literal("natural"),
  quality: z.string(),
});
export type DallEImageRequestBody = z.infer<
  typeof dallEImageRequestBodySchema
>;

export const openAICompatibleImageRequestBodySchema = z.strictObject({
  prompt: z.string(),
  response_format: z.literal("b64_json"),
  size: z.string(),
  quality: z.string(),
  model: z.string().optional(),
});
export type OpenAICompatibleImageRequestBody = z.infer<
  typeof openAICompatibleImageRequestBodySchema
>;

export const imagenRequestBodySchema = z.strictObject({
  instances: z.array(z.strictObject({ prompt: z.string() })),
  parameters: z.strictObject({
    sampleCount: z.number(),
    aspectRatio: z.string(),
    personGeneration: z.string(),
    sampleImageSize: z.string().optional(),
  }),
});
export type ImagenRequestBody = z.infer<typeof imagenRequestBodySchema>;

export const wavespeedRequestBodySchema = z.strictObject({
  prompt: z.string(),
  images: z.array(z.string()).optional(),
  loras: z.array(imageLoraSchema).optional(),
});
export type WavespeedRequestBody = z.infer<
  typeof wavespeedRequestBodySchema
>;

export const falRequestBodySchema = z.strictObject({
  prompt: z.string(),
  enable_safety_checker: z.boolean().optional(),
  sync_mode: z.boolean(),
  image_size: z.strictObject({
    width: z.number(),
    height: z.number(),
  }),
  loras: z.array(imageLoraSchema).optional(),
});
export type FalRequestBody = z.infer<typeof falRequestBodySchema>;

type ComfyWorkflowInputValue =
  | string
  | number
  | boolean
  | null
  | ComfyWorkflowInputValue[]
  | { [key: string]: ComfyWorkflowInputValue };

const comfyWorkflowInputValueSchema: z.ZodType<ComfyWorkflowInputValue> =
  z.lazy(() =>
    z.union([
      z.string(),
      z.number(),
      z.boolean(),
      z.null(),
      z.array(comfyWorkflowInputValueSchema),
      z.record(z.string(), comfyWorkflowInputValueSchema),
    ]),
  );

export const comfyWorkflowNodeSchema = z.object({
  inputs: z.record(z.string(), comfyWorkflowInputValueSchema),
  class_type: z.string().optional(),
  _meta: z.record(z.string(), comfyWorkflowInputValueSchema).optional(),
});
export type ComfyWorkflowNode = z.infer<typeof comfyWorkflowNodeSchema>;

export const comfyWorkflowGraphSchema = z.record(
  z.string(),
  comfyWorkflowNodeSchema,
);
export type ComfyWorkflowGraph = z.infer<typeof comfyWorkflowGraphSchema>;

export const comfyPromptRequestBodySchema = z.strictObject({
  prompt: comfyWorkflowGraphSchema,
});
export type ComfyPromptRequestBody = z.infer<
  typeof comfyPromptRequestBodySchema
>;

export const imageGenerationRequestBodySchema = z.union([
  webUiTxt2ImgRequestBodySchema,
  novelAIImageRequestBodySchema,
  dallEImageRequestBodySchema,
  openAICompatibleImageRequestBodySchema,
  comfyPromptRequestBodySchema,
  falRequestBodySchema,
  imagenRequestBodySchema,
  wavespeedRequestBodySchema,
]);
export type ImageGenerationRequestBody = z.infer<
  typeof imageGenerationRequestBodySchema
>;

export const webUiImageResponseSchema = z.strictObject({
  images: z.array(z.string()),
});
export type WebUiImageResponse = z.infer<typeof webUiImageResponseSchema>;

export const openAIImageResponseSchema = z.strictObject({
  data: z.array(z.strictObject({ b64_json: z.string().optional() })),
});
export type OpenAIImageResponse = z.infer<typeof openAIImageResponseSchema>;

const imagenPredictionSchema = z.strictObject({
  bytesBase64Encoded: z.string().optional(),
  mimeType: z.string().optional(),
});
export type ImagenPrediction = z.infer<typeof imagenPredictionSchema>;

export const imagenImageResponseSchema = z.strictObject({
  predictions: z.array(imagenPredictionSchema),
});
export type ImagenImageResponse = z.infer<typeof imagenImageResponseSchema>;

const wavespeedTaskDataSchema = z.strictObject({
  id: z.string().optional(),
  status: z.string().optional(),
  outputs: z.array(z.string()).optional(),
});
export type WavespeedTaskData = z.infer<typeof wavespeedTaskDataSchema>;

export const wavespeedResponseSchema = z.strictObject({
  data: wavespeedTaskDataSchema,
});
export type WavespeedResponse = z.infer<typeof wavespeedResponseSchema>;

export const comfyPromptResponseSchema = z.strictObject({
  prompt_id: z.string(),
});
export type ComfyPromptResponse = z.infer<typeof comfyPromptResponseSchema>;

export const comfyErrorDetailSchema = z.strictObject({
  type: z.string().optional(),
  extra_info: z.strictObject({ input_name: z.string().optional() }).optional(),
});
export type ComfyErrorDetail = z.infer<typeof comfyErrorDetailSchema>;

export const comfyNodeErrorSchema = z.strictObject({
  errors: z.array(comfyErrorDetailSchema).optional(),
});
export type ComfyNodeError = z.infer<typeof comfyNodeErrorSchema>;

export const comfyErrorResponseSchema = z.union([
  z.strictObject({
    error: comfyErrorDetailSchema,
    node_errors: z.record(z.string(), comfyNodeErrorSchema).optional(),
  }),
  z.strictObject({
    node_errors: z.record(z.string(), comfyNodeErrorSchema),
  }),
]);
export type ComfyErrorResponse = z.infer<typeof comfyErrorResponseSchema>;

export const falImageResponseSchema = z.strictObject({
  images: z.array(z.strictObject({ url: z.string().optional() })),
});
export type FalImageResponse = z.infer<typeof falImageResponseSchema>;

const comfyOutputImageSchema = z.strictObject({
  filename: z.string(),
  subfolder: z.string(),
  type: z.string(),
});

const comfyHistoryOutputSchema = z.strictObject({
  images: z.array(comfyOutputImageSchema).optional(),
});

const comfyHistoryItemSchema = z.strictObject({
  outputs: z.record(z.string(), comfyHistoryOutputSchema),
});
export type ComfyHistoryItem = z.infer<typeof comfyHistoryItemSchema>;

export const comfyHistoryResponseSchema = z.record(
  z.string(),
  comfyHistoryItemSchema,
);

/**
 * Provider response payload, parsed by each provider's own concrete schema.
 *
 * 한국어: 각 제공자의 구체적인 스키마로 파싱하는 제공자 응답 본문.
 */
export type ImageGenerationResponseData =
  | Uint8Array
  | string
  | number
  | boolean
  | null
  | WebUiImageResponse
  | OpenAIImageResponse
  | ImagenImageResponse
  | WavespeedResponse
  | ComfyPromptResponse
  | ComfyErrorResponse
  | FalImageResponse
  | Record<string, ComfyHistoryItem>
  | object
  | undefined;

export const imageGenerationRequestOptionsSchema = z.strictObject({
  body: imageGenerationRequestBodySchema.optional(),
  headers: z.record(z.string(), z.string()).optional(),
  method: z.string().optional(),
  rawResponse: z.boolean().optional(),
});
export type ImageGenerationRequestOptions = z.infer<
  typeof imageGenerationRequestOptionsSchema
>;

export interface ImageGenerationFetchResponse {
  ok: boolean;
  data: ImageGenerationResponseData;
  status?: number;
  headers?: Record<string, string>;
}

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
    options: ImageGenerationRequestOptions,
  ): Promise<ImageGenerationFetchResponse>;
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
function parseIdentifier(value: string | undefined): string | null {
  return value !== undefined &&
    /^[a-zA-Z_][a-zA-Z0-9_]{0,79}$/.test(value)
    ? value
    : null;
}

function comfyNodeErrorLine(
  id: string,
  candidate: ComfyErrorDetail,
): string | null {
  const type = parseIdentifier(candidate.type);
  if (!type) return null;
  const input = parseIdentifier(candidate.extra_info?.input_name);
  return `Node ${id}: ${type}${input ? ` (${input})` : ""}`;
}

function comfyNodeDiagnostics(id: string, node: ComfyNodeError): string[] {
  if (!/^\d+(?::\d+)*$/.test(id) || id.length > 80) return [];
  const errors = node.errors;
  if (!errors) return [];
  const lines: string[] = [];
  for (const candidate of errors.slice(0, 3)) {
    const line = comfyNodeErrorLine(id, candidate);
    if (line) lines.push(line);
  }
  return lines;
}

function comfyValidationDiagnostic(
  data: ImageGenerationResponseData,
): string | undefined {
  const response =
    typeof data === "string"
      ? safeParseJsonWithSchema(data, comfyErrorResponseSchema)
      : safeParseBoundaryValue(data, comfyErrorResponseSchema);
  if (!response?.success) return undefined;
  const lines: string[] = [];
  const responseError =
    "error" in response.data ? response.data.error : undefined;
  const errorType = parseIdentifier(responseError?.type);
  if (errorType) lines.push(`ComfyUI: ${errorType}`);
  if (response.data.node_errors) {
    for (const [id, value] of Object.entries(response.data.node_errors).slice(
      0,
      8,
    )) {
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
export function throwProviderError(error: string | Error): never {
  throw toBoundaryError(error, "Image provider request failed");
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
    throw toBoundaryError(error, "Image provider request failed");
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

export const parseComfyHistoryItem = createNullableBoundaryParser(
  comfyHistoryItemSchema,
);

export const parseComfyHistoryResponse = createNullableBoundaryParser(
  comfyHistoryResponseSchema,
);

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
