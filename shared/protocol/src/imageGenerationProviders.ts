import { Buffer } from "buffer";
import { parseJsonObject } from "../jsonValue.ts";
import {
  getComfyGenerationConfig,
  parseComfyHistoryItem,
  randomInt,
  readCharacterImageBase64,
  rethrowAsError,
  responseObject,
  sleep,
  throwProviderError,
  toPngDataUrl,
  type ComfyConfig,
  type ComfyHistoryItem,
  type ImageGenerationContext,
  type ImageGenerationResponseData,
  type ImageGenerationResult,
  type ImageGenerationRuntime,
  type ImageGenerationSettings,
  type NAIImgConfig,
  type NAIImgConfigV4CharCaption,
  type NAIImgConfigV4NegativePrompt,
  type NAIImgConfigV4Prompt,
  type NAIVibeEncoding,
} from "./imageGeneration.ts";

// ---------------------------------------------------------------------------
// Stable Diffusion WebUI
// ---------------------------------------------------------------------------

/**
 * Generates an image through the AUTOMATIC1111-compatible `txt2img` endpoint.
 *
 * 한국어: AUTOMATIC1111 호환 `txt2img` 엔드포인트로 그림을 생성하는 함수.
 */
export async function generateWithWebUi(
  context: ImageGenerationContext,
): Promise<ImageGenerationResult> {
  const { db, fetchJson, prompt, negativePrompt } = context;
  const uri = new URL(db.webUiUrl);
  uri.pathname = "/sdapi/v1/txt2img";
  return rethrowAsError(async () => {
    const response = await fetchJson(uri.toString(), {
      body: {
        width: db.sdConfig.width,
        height: db.sdConfig.height,
        seed: -1,
        steps: db.sdSteps,
        cfg_scale: db.sdCFG,
        prompt,
        negative_prompt: negativePrompt,
        sampler_name: db.sdConfig.sampler_name,
        enable_hr: db.sdConfig.enable_hr,
        denoising_strength: db.sdConfig.denoising_strength,
        hr_scale: db.sdConfig.hr_scale,
        hr_upscaler: db.sdConfig.hr_upscaler,
      },
      headers: {
        "Content-Type": "application/json",
      },
    });
    const data = responseObject(response.data);
    const images = data?.images;
    if (!Array.isArray(images) || typeof images[0] !== "string") {
      throwProviderError(JSON.stringify(response.data));
    }
    return toPngDataUrl(images[0]);
  });
}

// ---------------------------------------------------------------------------
// NovelAI
// ---------------------------------------------------------------------------

type NovelAIDirectorReference = {
  caption: {
    base_caption: string;
    char_captions: NAIImgConfigV4CharCaption[];
  };
  legacy_uc: boolean;
};

type NovelAIParameters = {
  params_version: number;
  add_original_image: boolean;
  cfg_rescale: number;
  controlnet_strength: number;
  dynamic_thresholding: boolean;
  n_samples: number;
  width: number;
  height: number;
  sampler: string;
  steps: number;
  scale: number;
  negative_prompt: string;
  sm?: boolean;
  sm_dyn?: boolean;
  noise_schedule: string;
  normalize_reference_strength_multiple: boolean;
  ucPreset: number;
  uncond_scale: number;
  qualityToggle: boolean;
  legacy_v3_extend: boolean;
  legacy: boolean;
  autoSmea: boolean;
  use_coords: boolean;
  legacy_uc: boolean;
  v4_prompt: NAIImgConfigV4Prompt;
  v4_negative_prompt: NAIImgConfigV4NegativePrompt;
  reference_image_multiple: string[];
  reference_strength_multiple: number[];
  image?: string;
  strength?: number;
  noise?: number;
  seed: number;
  extra_noise_seed: number;
  prefer_brownian: boolean;
  deliberate_euler_ancestral_bug: boolean;
  skip_cfg_above_sigma: number | null;
  director_reference_images: string[];
  director_reference_descriptions: NovelAIDirectorReference[];
  director_reference_information_extracted: number[];
  director_reference_strength_values: number[];
};

/**
 * Request shape sent to the NovelAI image endpoint.
 *
 * 한국어: NovelAI 이미지 엔드포인트로 보내는 요청 형태.
 */
type NovelAIRequest = {
  body: {
    input: string;
    model: string;
    action?: string;
    parameters: NovelAIParameters;
  };
  headers: Record<string, string>;
  rawResponse: boolean;
};

/** V2/V3 model families that accept SMEA and decrisp. / SMEA·decrisp를 지원하는 V2·V3 모델 계열. */
const NAI_SMEA_MODELS = [
  "nai-diffusion-3",
  "nai-diffusion-furry-3",
  "nai-diffusion-2",
] as const;

/** V3 model families that accept dynamic SMEA. / 동적 SMEA를 지원하는 V3 모델 계열. */
const NAI_SMEA_DYN_MODELS = [
  "nai-diffusion-3",
  "nai-diffusion-furry-3",
] as const;

/** Models using the V3/V4 Variety+ sigma factor. / V3·V4 Variety+ 시그마 계수를 쓰는 모델. */
const NAI_VARIETY_PLUS_V3_V4_MODELS = [
  "nai-diffusion-4-full",
  "nai-diffusion-4-curated",
  "nai-diffusion-3",
  "nai-diffusion-furry-3",
] as const;

/** V4.5 model families (Variety+ factor and character reference). / V4.5 모델 계열(Variety+ 계수·캐릭터 참조). */
const NAI_V4_5_MODELS = [
  "nai-diffusion-4-5-full",
  "nai-diffusion-4-5-curated",
] as const;

/**
 * Maps model families to vibe encoding keys, checked in order.
 *
 * 한국어: 모델 계열을 vibe 인코딩 키로 매핑하는 순서 있는 목록.
 */
const NAI_VIBE_MODEL_KEYS: ReadonlyArray<readonly [string, string]> = [
  ["nai-diffusion-4-full", "v4full"],
  ["nai-diffusion-4-curated", "v4curated"],
  ["nai-diffusion-4-5-full", "v4-5full"],
  ["nai-diffusion-4-5-curated", "v4-5curated"],
];

/**
 * Checks whether a NovelAI model name contains any of the given family identifiers.
 *
 * 한국어: NovelAI 모델 이름이 주어진 계열 식별자 중 하나를 포함하는지 확인하는 함수.
 */
function modelIncludesAny(model: string, families: readonly string[]): boolean {
  return families.some((family) => model.includes(family));
}

/**
 * Converts WebUI-style `(emphasis)` into NovelAI `{emphasis}` while keeping escaped `\(` `\)` literal.
 *
 * 한국어: WebUI식 `(강조)`를 NovelAI식 `{강조}`로 바꾸되, 이스케이프된 `\(` `\)`는 괄호 그대로 유지하는 함수.
 *
 * @remarks
 * Escaped parentheses are parked on placeholder glyphs during the swap.
 * 한국어: 치환 중에는 이스케이프된 괄호를 임시 기호에 잠시 보관.
 */
function convertPromptWeightsForNovelAI(prompt: string): string {
  return prompt
    .replaceAll("\\(", "♧")
    .replaceAll("\\)", "♤")
    .replaceAll("(", "{")
    .replaceAll(")", "}")
    .replaceAll("♧", "(")
    .replaceAll("♤", ")");
}

/**
 * Builds the base NovelAI request with sampling, V4 caption and empty reference slots.
 *
 * 한국어: 샘플링·V4 캡션·빈 참조 슬롯을 포함한 NovelAI 기본 요청을 만드는 함수.
 */
function novelAISamplingParameters(
  config: NAIImgConfig,
  model: string,
  prompt: string,
  negativePrompt: string,
): Omit<NovelAIParameters, "v4_prompt" | "v4_negative_prompt"> {
  const supportsSmea = modelIncludesAny(model, NAI_SMEA_MODELS);
  return {
    params_version: 3,
    add_original_image: true,
    cfg_rescale: config.cfg_rescale,
    controlnet_strength: 1,
    dynamic_thresholding: supportsSmea ? config.decrisp : false,
    n_samples: 1,
    width: config.width,
    height: config.height,
    sampler: config.sampler,
    steps: config.steps,
    scale: config.scale,
    negative_prompt: negativePrompt,
    sm: supportsSmea ? config.sm : undefined,
    sm_dyn: modelIncludesAny(model, NAI_SMEA_DYN_MODELS)
      ? config.sm_dyn
      : undefined,
    noise_schedule: config.noise_schedule,
    normalize_reference_strength_multiple: true,
    ucPreset: 3,
    uncond_scale: 1,
    qualityToggle: false,
    legacy_v3_extend: false,
    legacy: false,
    autoSmea: false,
    use_coords: false,
    legacy_uc: config.legacy_uc,
    reference_image_multiple: [],
    reference_strength_multiple: [],
    image: undefined,
    strength: undefined,
    noise: undefined,
    seed: randomInt(0, 2 ** 32 - 1),
    extra_noise_seed: randomInt(0, 2 ** 32 - 1),
    prefer_brownian: true,
    deliberate_euler_ancestral_bug: false,
    skip_cfg_above_sigma: null,
    director_reference_images: [],
    director_reference_descriptions: [],
    director_reference_information_extracted: [],
    director_reference_strength_values: [],
  };
}

function buildNovelAIBaseRequest(
  db: ImageGenerationSettings,
  prompt: string,
  negativePrompt: string,
): NovelAIRequest {
  const config = db.NAIImgConfig;
  const model = db.NAIImgModel;
  return {
    body: {
      input: prompt,
      model,
      parameters: {
        ...novelAISamplingParameters(config, model, prompt, negativePrompt),
        v4_prompt: {
          caption: { base_caption: prompt, char_captions: [] },
          use_coords: false,
          use_order: true,
        },
        v4_negative_prompt: {
          caption: {
            base_caption: negativePrompt,
            char_captions: [],
          },
          legacy_uc: config.legacy_uc,
        },
      },
    },
    headers: {
      Authorization: "Bearer " + db.NAIApiKey,
    },
    rawResponse: true,
  };
}

/**
 * Applies the Variety+ option by skipping CFG above a canvas-size-dependent sigma.
 *
 * 한국어: 캔버스 크기에 비례한 시그마 이상에서 CFG를 건너뛰도록 Variety+ 옵션을 적용하는 함수.
 */
function applyNovelAIVarietyPlus(
  parameters: NovelAIParameters,
  db: ImageGenerationSettings,
): void {
  const config = db.NAIImgConfig;
  if (!config.variety_plus) return;
  const canvasScale = Math.sqrt(config.width * config.height);
  if (modelIncludesAny(db.NAIImgModel, NAI_VARIETY_PLUS_V3_V4_MODELS)) {
    parameters.skip_cfg_above_sigma = canvasScale * 0.01889;
  }

  if (modelIncludesAny(db.NAIImgModel, NAI_V4_5_MODELS)) {
    parameters.skip_cfg_above_sigma = canvasScale * 0.05766;
  }
}

/**
 * Resolves which vibe encoding set to use: the explicit selection, or one inferred from the model.
 *
 * 한국어: 사용할 vibe 인코딩 묶음을 명시 선택값 또는 현재 모델에서 추론해 결정하는 함수.
 */
function resolveNovelAIVibeModelKey(
  config: NAIImgConfig,
  model: string,
): string | null {
  return (
    config.vibe_model_selection ||
    (NAI_VIBE_MODEL_KEYS.find(([family]) => model.includes(family))?.[1] ??
      null)
  );
}

/**
 * Picks an encoding key: the one matching `InfoExtracted` when a model is selected, otherwise the first.
 *
 * 한국어: 모델을 명시 선택했다면 `InfoExtracted`와 일치하는 인코딩을, 아니면 첫 인코딩을 고르는 함수.
 */
function selectNovelAIVibeEncodingKey(
  config: NAIImgConfig,
  encodings: Record<string, NAIVibeEncoding>,
): string | undefined {
  const keys = Object.keys(encodings);
  if (!config.vibe_model_selection) return keys[0];
  const targetInformation = config.InfoExtracted || 1;
  return keys.find(
    (key) => encodings[key].params.information_extracted === targetInformation,
  );
}

/**
 * Adds a cached vibe encoding and its strength when vibe reference mode is active.
 *
 * 한국어: vibe 참조 모드일 때 캐시된 vibe 인코딩과 강도를 요청에 추가하는 함수.
 */
function applyNovelAIVibeReference(
  parameters: NovelAIParameters,
  config: NAIImgConfig,
  model: string,
): void {
  if (config.reference_mode !== "vibe" || !config.vibe_data) return;
  const vibeData = config.vibe_data;
  const modelKey = resolveNovelAIVibeModelKey(config, model);
  const encodings =
    modelKey !== null ? vibeData.encodings[modelKey] : undefined;
  if (!encodings) return;
  const encodingKey = selectNovelAIVibeEncodingKey(config, encodings);
  if (!encodingKey) return;
  parameters.reference_image_multiple.push(encodings[encodingKey].encoding);
  const strengths = config.reference_strength_multiple ?? [];
  parameters.reference_strength_multiple.push(
    strengths.length > 0 ? strengths[0] : 0.5,
  );
}

/**
 * Adds a V4.5 director character reference from the uploaded image or the character's default image.
 *
 * 한국어: 업로드한 이미지 또는 캐릭터 기본 이미지로 V4.5 디렉터 캐릭터 참조를 추가하는 함수.
 */
async function applyNovelAICharacterReference(
  parameters: NovelAIParameters,
  context: ImageGenerationContext,
): Promise<void> {
  const { db, runtime, currentChar } = context;
  const config = db.NAIImgConfig;
  if (
    config.reference_mode !== "character" ||
    !modelIncludesAny(db.NAIImgModel, NAI_V4_5_MODELS)
  ) {
    return;
  }

  const source = config.character_image
    ? config.character_base64image
    : await readCharacterImageBase64(runtime, currentChar);
  const reference = await runtime.resizeReference(source);
  if (!reference) return;
  parameters.director_reference_descriptions = [
    {
      caption: {
        base_caption: "character" + (config.style_aware ? "&style" : ""),
        char_captions: [],
      },
      legacy_uc: config.legacy_uc,
    },
  ];
  parameters.director_reference_images = [reference];
  parameters.director_reference_information_extracted = [1];
  parameters.director_reference_strength_values = [1];
}

/**
 * Chooses `generate` or `img2img` and attaches the img2img source image.
 *
 * 한국어: `generate`·`img2img` 동작을 정하고 img2img 원본 이미지를 첨부하는 함수.
 *
 * @remarks
 * Preserves a legacy quirk: when img2img is enabled but no source image exists, an empty
 * request object is sent instead of falling back to `generate`.
 * 한국어: 기존 동작 유지. img2img가 켜져 있으나 원본 이미지가 없으면 `generate`로 전환하지 않고
 * 빈 요청 객체를 그대로 전송.
 */
async function finalizeNovelAIRequest(
  request: NovelAIRequest,
  context: ImageGenerationContext,
): Promise<NovelAIRequest | Record<string, never>> {
  const { db, runtime, currentChar } = context;
  if (!db.NAII2I) {
    request.body.action = "generate";
    return request;
  }
  const config = db.NAIImgConfig;
  const sourceImage = config.image
    ? config.base64image
    : await readCharacterImageBase64(runtime, currentChar);
  if (!sourceImage) return {};
  request.body.action = "img2img";
  request.body.parameters.image = sourceImage;
  request.body.parameters.strength = config.strength || 0.7;
  request.body.parameters.noise = config.noise || 0;
  return request;
}

/**
 * Generates an image with NovelAI, including Variety+, vibe, character reference and img2img.
 *
 * 한국어: Variety+·vibe·캐릭터 참조·img2img를 포함해 NovelAI로 그림을 생성하는 함수.
 */
export async function generateWithNovelAI(
  context: ImageGenerationContext,
): Promise<ImageGenerationResult> {
  const { db, runtime, fetchJson } = context;
  const prompt = convertPromptWeightsForNovelAI(context.prompt);
  const request = buildNovelAIBaseRequest(db, prompt, context.negativePrompt);
  const parameters = request.body.parameters;
  applyNovelAIVarietyPlus(parameters, db);
  applyNovelAIVibeReference(parameters, db.NAIImgConfig, db.NAIImgModel);
  await applyNovelAICharacterReference(parameters, context);
  const finalRequest = await finalizeNovelAIRequest(request, context);
  return rethrowAsError(async () => {
    // NovelAI answers with a ZIP archive that contains the generated image.
    // 한국어: NovelAI는 생성 그림이 담긴 ZIP 파일로 응답.
    const response = await fetchJson(db.NAIImgUrl, finalRequest);
    if (!(response.data instanceof Uint8Array)) {
      throwProviderError("NovelAI returned an image payload that is not binary");
    }
    return runtime.unzipImage(response.data);
  });
}

// ---------------------------------------------------------------------------
// OpenAI DALL·E / OpenAI-compatible
// ---------------------------------------------------------------------------

/**
 * Extracts the first `b64_json` image from an OpenAI image response as a PNG data URL.
 *
 * 한국어: OpenAI 이미지 응답의 첫 `b64_json` 그림을 PNG 데이터 URL로 추출하는 함수.
 */
function readOpenAIImageResponse(data: ImageGenerationResponseData): string {
  const root = responseObject(data);
  const items = root?.data;
  const base64 =
    Array.isArray(items) && items.length > 0
      ? responseObject(items[0])?.b64_json
      : undefined;
  if (typeof base64 !== "string" || !base64) {
    throwProviderError(JSON.stringify(data));
  }
  return toPngDataUrl(base64);
}

/**
 * Generates an image with OpenAI DALL·E 3.
 *
 * 한국어: OpenAI DALL·E 3로 그림을 생성하는 함수.
 */
export async function generateWithDallE(
  context: ImageGenerationContext,
): Promise<ImageGenerationResult> {
  const { db, fetchJson, prompt } = context;
  const response = await fetchJson(
    "https://api.openai.com/v1/images/generations",
    {
      body: {
        prompt,
        model: "dall-e-3",
        response_format: "b64_json",
        style: "natural",
        quality: db.dallEQuality || "standard",
      },
      headers: {
        Authorization: "Bearer " + db.openAIKey,
      },
    },
  );
  return readOpenAIImageResponse(response.data);
}

/**
 * Generates an image with a user-configured OpenAI-compatible images endpoint.
 *
 * 한국어: 사용자가 설정한 OpenAI 호환 이미지 엔드포인트로 그림을 생성하는 함수.
 */
export async function generateWithOpenAICompatible(
  context: ImageGenerationContext,
): Promise<ImageGenerationResult> {
  const { db, fetchJson, prompt } = context;
  const config = db.openaiCompatImage;
  if (!config.url) throwProviderError("OpenAI Compatible API URL is not set");
  const body: {
    prompt: string;
    response_format: "b64_json";
    size: string;
    quality: string;
    model?: string;
  } = {
    prompt,
    response_format: "b64_json",
    size: config.size || "1024x1024",
    quality: config.quality || "auto",
  };
  if (config.model) body.model = config.model;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (config.key) headers["Authorization"] = "Bearer " + config.key;
  const response = await fetchJson(config.url, { body, headers });
  return readOpenAIImageResponse(response.data);
}

// ---------------------------------------------------------------------------
// Stability AI
// ---------------------------------------------------------------------------

/**
 * Builds the multipart form for Stability's core, ultra or SD3 endpoints.
 *
 * 한국어: Stability core·ultra·SD3 엔드포인트용 멀티파트 폼을 만드는 함수.
 *
 * @remarks
 * Core ignores negative prompts but accepts a style preset; SD3 models also need `model`.
 * 한국어: core는 네거티브 프롬프트 대신 스타일 프리셋을 받고, SD3 계열은 `model`도 필요.
 */
function buildStabilityFormData(
  db: ImageGenerationSettings,
  prompt: string,
  negativePrompt: string,
): FormData {
  const model = db.stabilityModel;
  const formData = new FormData();
  formData.append("prompt", prompt);
  if (model !== "core" && model !== "ultra") {
    formData.append("negative_prompt", negativePrompt);
    formData.append("model", model);
  }
  if (model === "core" && db.stabllityStyle) {
    formData.append("style_preset", db.stabllityStyle);
  }

  if (model === "ultra") formData.append("negative_prompt", negativePrompt);

  return formData;
}

/**
 * Resolves the Stability endpoint for the selected model; every non-core/ultra model uses SD3.
 *
 * 한국어: 선택한 모델의 Stability 엔드포인트를 결정하며, core·ultra 외에는 SD3를 사용하는 함수.
 */
function resolveStabilityEndpoint(model: string): string {
  let path = "sd3";
  if (model === "core") path = "core";
  else if (model === "ultra") path = "ultra";
  return "https://api.stability.ai/v2beta/stable-image/generate/" + path;
}

/**
 * Generates an image with Stability AI and rejects JSON error payloads returned with HTTP 200.
 *
 * 한국어: Stability AI로 그림을 생성하고, HTTP 200으로 돌아온 JSON 오류 본문은 거부하는 함수.
 */
export async function generateWithStability(
  context: ImageGenerationContext,
): Promise<ImageGenerationResult> {
  const { db, fetchNative, prompt, negativePrompt } = context;
  const response = await fetchNative(
    resolveStabilityEndpoint(db.stabilityModel),
    {
      body: buildStabilityFormData(db, prompt, negativePrompt),
      headers: {
        authorization: "Bearer " + db.stabilityKey,
        accept: "image/*",
      },
      method: "POST",
    },
  );
  const body = await response.arrayBuffer();
  if (
    (response.headers.get("content-type") ?? "").startsWith("application/json")
  ) {
    throwProviderError(Buffer.from(body).toString());
  }

  return toPngDataUrl(Buffer.from(body).toString("base64"));
}

// ---------------------------------------------------------------------------
// ComfyUI
// ---------------------------------------------------------------------------

/** Interval between ComfyUI history checks. / ComfyUI 기록 조회 간격. */
const COMFY_POLL_INTERVAL_MS = 1000;

/**
 * Builds ComfyUI endpoints while preserving an optional `/api` prefix and query parameters.
 *
 * 한국어: 선택적인 `/api` 접두사·쿼리를 유지하며 ComfyUI 요청 주소를 구성하는 함수를 만드는 함수.
 */
export function createComfyUrlBuilder(
  comfyUiUrl: string,
): (pathname: string, params?: Record<string, string>) => string {
  let trimmed = comfyUiUrl;
  while (trimmed.endsWith("/")) trimmed = trimmed.slice(0, -1);
  const baseUrl = new URL(trimmed + "/");
  return (pathname, params = {}) => {
    const url = new URL(pathname.replace(/^\/+/, ""), baseUrl);
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value);
    }
    return url.toString();
  };
}

type ComfyWorkflowNode = {
  inputs: Record<string, string | number>;
};

type ComfyWorkflowGraph = Record<string, ComfyWorkflowNode>;

/**
 * Writes the prompts into a parsed ComfyUI workflow in place.
 *
 * 한국어: 파싱한 ComfyUI 워크플로에 프롬프트를 직접 기록하는 함수.
 *
 * @remarks
 * Legacy mode writes into the configured node inputs. The current mode replaces
 * `{{risu_prompt}}`/`{{risu_neg}}` placeholders in every string input and re-rolls numeric `seed` inputs.
 * 한국어: 기존 방식은 설정한 노드 입력에 기록. 현재 방식은 모든 문자열 입력의
 * `{{risu_prompt}}`·`{{risu_neg}}` 자리 표시자를 치환하고 숫자형 `seed` 입력을 새로 뽑음.
 */
interface InjectComfyPromptsOptions {
  workflow: ComfyWorkflowGraph;
  legacy: boolean;
  config: ComfyConfig;
  prompt: string;
  negativePrompt: string;
}

function injectComfyPrompts(options: InjectComfyPromptsOptions): void {
  const { workflow, legacy, config, prompt, negativePrompt } = options;
  if (legacy) {
    workflow[config.posNodeID].inputs[config.posInputName] = prompt;
    workflow[config.negNodeID].inputs[config.negInputName] = negativePrompt;
    return;
  }
  for (const node of Object.values(workflow)) {
    for (const inputName of Object.keys(node.inputs)) {
      let input = node.inputs[inputName];
      if (typeof input === "string") {
        input = input.replaceAll("{{risu_prompt}}", prompt);
        input = input.replaceAll("{{risu_neg}}", negativePrompt);
      }
      if (inputName === "seed" && typeof input === "number") {
        input = randomInt(0, 999_999_999);
      }

      node.inputs[inputName] = input;
    }
  }
}

function parseWorkflowInputs(
  value: unknown,
): ComfyWorkflowNode["inputs"] | null {
  const inputs = parseJsonObject(value);
  if (!inputs) return null;
  const result: ComfyWorkflowNode["inputs"] = {};
  for (const [inputKey, input] of Object.entries(inputs)) {
    if (
      (typeof input !== "string" && typeof input !== "number") ||
      (typeof input === "number" && !Number.isFinite(input))
    ) {
      return null;
    }
    result[inputKey] = input;
  }
  return result;
}

function parseComfyWorkflow(value: unknown): ComfyWorkflowGraph | null {
  const root = parseJsonObject(value);
  if (!root) return null;
  const result: ComfyWorkflowGraph = {};
  for (const [key, nodeValue] of Object.entries(root)) {
    const node = parseJsonObject(nodeValue);
    const inputs = node ? parseWorkflowInputs(node.inputs) : null;
    if (!inputs) return null;
    result[key] = { inputs };
  }
  return result;
}

/**
 * Polls ComfyUI history until the queued prompt appears or the timeout elapses.
 *
 * 한국어: 대기열에 넣은 프롬프트가 기록에 나타나거나 제한 시간이 지날 때까지 ComfyUI 기록을 조회하는 함수.
 */
async function waitForComfyHistoryItem(
  fetchNative: ImageGenerationRuntime["fetchNative"],
  createUrl: (pathname: string) => string,
  promptId: string,
  timeoutMs: number,
): Promise<ComfyHistoryItem> {
  const startTime = Date.now();
  for (;;) {
    const response = await fetchNative(createUrl("/history"), {
      headers: { "Content-Type": "application/json" },
      method: "GET",
    });
    const body: unknown = JSON.parse(await response.text());
    const item = responseObject(body)?.[promptId];
    if (item) {
      const historyItem = parseComfyHistoryItem(item);
      if (historyItem) return historyItem;
    }
    if (Date.now() - startTime >= timeoutMs) {
      throwProviderError("Error: Image generation took longer than expected.");
    }

    await sleep(COMFY_POLL_INTERVAL_MS);
  }
}

/**
 * Downloads the first output image of a finished ComfyUI prompt as a PNG data URL.
 *
 * 한국어: 완료된 ComfyUI 프롬프트의 첫 출력 그림을 PNG 데이터 URL로 내려받는 함수.
 */
async function downloadComfyImage(
  fetchNative: ImageGenerationRuntime["fetchNative"],
  createUrl: (pathname: string, params?: Record<string, string>) => string,
  historyItem: ComfyHistoryItem,
): Promise<string> {
  const imageInfo = Object.values(historyItem.outputs).flatMap(
    (output) => output.images ?? [],
  ).at(0);
  if (!imageInfo) {
    throwProviderError("ComfyUI history item has no output image");
  }
  const response = await fetchNative(
    createUrl("/view", {
      filename: imageInfo.filename,
      subfolder: imageInfo.subfolder,
      type: imageInfo.type,
    }),
    {
      headers: { "Content-Type": "application/json" },
      method: "GET",
    },
  );
  return toPngDataUrl(
    Buffer.from(await response.arrayBuffer()).toString("base64"),
  );
}

/**
 * Queues a ComfyUI workflow, waits for completion and downloads the result.
 *
 * 한국어: ComfyUI 워크플로를 대기열에 넣고 완료를 기다린 뒤 결과를 내려받는 함수.
 *
 * @remarks
 * `comfy` is the legacy node-ID mode and `comfyui` is the placeholder mode.
 * 한국어: `comfy`는 기존 노드 ID 방식, `comfyui`는 자리 표시자 방식.
 */
export async function generateWithComfyUi(
  context: ImageGenerationContext,
): Promise<ImageGenerationResult> {
  const { db, fetchJson, fetchNative, prompt, negativePrompt } = context;
  const legacy = db.sdProvider === "comfy";
  const createUrl = createComfyUrlBuilder(db.comfyUiUrl);
  return rethrowAsError(async () => {
    const config = getComfyGenerationConfig(db.comfyConfig);
    const parsedWorkflow: unknown = JSON.parse(config.workflow);
    const workflow = parseComfyWorkflow(parsedWorkflow);
    if (!workflow) {
      throwProviderError("ComfyUI workflow is invalid");
    }
    injectComfyPrompts({
      workflow,
      legacy,
      config: db.comfyConfig,
      prompt,
      negativePrompt,
    });
    const queued = await fetchJson(createUrl("/prompt"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: { prompt: workflow },
    });
    const queuedData = responseObject(queued.data);
    const promptId = queuedData?.prompt_id;
    if (typeof promptId !== "string" || !promptId) {
      throwProviderError("ComfyUI did not return a prompt id");
    }
    const historyItem = await waitForComfyHistoryItem(
      fetchNative,
      createUrl,
      promptId,
      db.comfyConfig.timeout * 1000,
    );
    return downloadComfyImage(fetchNative, createUrl, historyItem);
  });
}

// ---------------------------------------------------------------------------
// Kei (removed)
// ---------------------------------------------------------------------------

/**
 * Rejects the Kei provider, which required the removed Risu Account integration.
 *
 * 한국어: 제거된 Risu 계정 연동이 필요한 Kei 제공자를 거부하는 함수.
 */
export function rejectKeiProvider(): Promise<ImageGenerationResult> {
  return Promise.resolve(
    throwProviderError(
      "The Kei image provider is unavailable in Haejeok RisuAI because Risu Account integration has been removed.",
    ),
  );
}

// ---------------------------------------------------------------------------
// fal.ai
// ---------------------------------------------------------------------------

/**
 * Converts Civitai `urn:`/`civitai:` LoRA identifiers into direct SafeTensor download URLs.
 *
 * 한국어: Civitai `urn:`·`civitai:` LoRA 식별자를 SafeTensor 직접 다운로드 주소로 바꾸는 함수.
 */
function resolveFalLoraPath(loraPath: string): string {
  if (!loraPath.startsWith("urn:") && !loraPath.startsWith("civitai:")) {
    return loraPath;
  }

  const id = loraPath.split("@").pop();
  return `https://civitai.com/api/download/models/${id}?type=Model&format=SafeTensor`;
}

type FalRequestBody = {
  prompt: string;
  enable_safety_checker?: boolean;
  sync_mode: boolean;
  image_size: {
    width: number;
    height: number;
  };
  loras?: Array<{
    path: string;
    scale: number;
  }>;
};

/**
 * Builds the fal.ai request body with model-specific LoRA and safety-checker handling.
 *
 * 한국어: 모델별 LoRA·안전 검사기 처리를 포함한 fal.ai 요청 본문을 만드는 함수.
 */
function buildFalRequestBody(
  db: ImageGenerationSettings,
  prompt: string,
): FalRequestBody {
  const body: FalRequestBody = {
    prompt,
    enable_safety_checker: false,
    sync_mode: true,
    image_size: {
      width: db.sdConfig.width,
      height: db.sdConfig.height,
    },
  };
  if (db.falModel === "fal-ai/flux-lora") {
    body.loras = [
      {
        path: resolveFalLoraPath(db.falLora),
        scale: db.falLoraScale,
      },
    ];
  }

  // flux-pro rejects the safety-checker flag. / flux-pro는 안전 검사기 옵션을 받지 않음.
  if (db.falModel === "fal-ai/flux-pro") delete body.enable_safety_checker;

  return body;
}

/**
 * Generates an image with fal.ai and downloads it as a persistable data URL.
 *
 * 한국어: fal.ai로 그림을 생성하고 저장 가능한 데이터 URL로 내려받는 함수.
 */
export async function generateWithFal(
  context: ImageGenerationContext,
): Promise<ImageGenerationResult> {
  const { db, fetchJson, prompt } = context;
  const response = await fetchJson("https://fal.run/" + db.falModel, {
    headers: {
      Authorization: "Key " + db.falToken,
      "Content-Type": "application/json",
    },
    method: "POST",
    body: buildFalRequestBody(db, prompt),
  });
  const responseData = responseObject(response.data);
  const responseImages = responseData?.images;
  const image =
    Array.isArray(responseImages) && responseImages.length > 0
      ? responseObject(responseImages[0])?.url
      : undefined;
  if (typeof image !== "string" || !image) {
    throwProviderError(JSON.stringify(response.data));
  }
  const downloaded = await fetchJson(image, {
    method: "GET",
    rawResponse: true,
  });
  if (!(downloaded.data instanceof Uint8Array)) {
    throwProviderError("fal.ai returned a raw payload that is not binary");
  }
  const mimeType = (downloaded.headers?.["content-type"] || "image/png")
    .split(";")[0]
    .trim();
  return `data:${mimeType};base64,${Buffer.from(downloaded.data).toString("base64")}`;
}
