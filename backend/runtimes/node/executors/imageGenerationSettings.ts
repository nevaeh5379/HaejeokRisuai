/**
 * Assembly of image-provider settings from stored root settings.
 * 저장된 루트 설정에서 이미지 제공자 설정을 조립하는 모듈.
 */
import {
  getComfyGenerationConfig,
  IMAGE_GENERATION_SETTING_KEYS,
  type ImageGenerationSettings,
} from "../../../../shared/protocol/src/imageGeneration.ts";
import type { SettingFields } from "../../../../shared/protocol/domain/setting.ts";

/** Image-provider setting key read from root settings. 루트 설정에서 읽는 이미지 제공자 설정 키. */
type ImageSettingKey = (typeof IMAGE_GENERATION_SETTING_KEYS)[number];

/** Raw stored values for every image-provider setting key. 모든 이미지 제공자 설정 키의 원시 저장 값. */
export type ImageSettingValues = {
  [K in ImageSettingKey]: SettingFields[K] | undefined;
};

/** Minimal settings reader required by the loader. 로더에 필요한 최소 설정 리더. */
interface ImageSettingStorage {
  loadSettingKey<K extends keyof SettingFields>(
    key: K,
  ): Promise<SettingFields[K] | undefined>;
}

/** Returns `value`, or `fallback` when undefined. `value`가 undefined이면 `fallback`을 반환한다. */
function orDefault<T>(value: T | undefined, fallback: T): T {
  return value === undefined ? fallback : value;
}

/** Maps a stored provider selection to a registered provider id. 저장된 제공자 선택값을 등록된 제공자 id로 매핑한다. */
function normalizeSdProvider(
  value: ImageSettingValues["sdProvider"],
): ImageGenerationSettings["sdProvider"] {
  if (value === undefined || value === "") return "webui";
  return value;
}

/** Builds default WebUI sampling settings. 기본 WebUI 샘플링 설정을 생성한다. */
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

/** Builds default NovelAI image settings. 기본 NovelAI 이미지 설정을 생성한다. */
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

/** Builds default ComfyUI workflow settings. 기본 ComfyUI 워크플로 설정을 생성한다. */
function createDefaultComfyConfig(): ImageGenerationSettings["comfyConfig"] {
  return {
    workflow: "",
    posNodeID: "",
    posInputName: "",
    negNodeID: "",
    negInputName: "",
    timeout: 0,
  };
}

/** Reads every image-provider setting key from root settings. 루트 설정에서 모든 이미지 제공자 설정 키를 읽는다. */
export async function readImageSettingValues(
  storage: ImageSettingStorage,
): Promise<ImageSettingValues> {
  return {
    sdProvider: await storage.loadSettingKey("sdProvider"),
    webUiUrl: await storage.loadSettingKey("webUiUrl"),
    sdConfig: await storage.loadSettingKey("sdConfig"),
    sdSteps: await storage.loadSettingKey("sdSteps"),
    sdCFG: await storage.loadSettingKey("sdCFG"),
    NAIImgModel: await storage.loadSettingKey("NAIImgModel"),
    NAIImgConfig: await storage.loadSettingKey("NAIImgConfig"),
    NAIApiKey: await storage.loadSettingKey("NAIApiKey"),
    NAII2I: await storage.loadSettingKey("NAII2I"),
    NAIImgUrl: await storage.loadSettingKey("NAIImgUrl"),
    dallEQuality: await storage.loadSettingKey("dallEQuality"),
    openAIKey: await storage.loadSettingKey("openAIKey"),
    stabilityModel: await storage.loadSettingKey("stabilityModel"),
    stabllityStyle: await storage.loadSettingKey("stabllityStyle"),
    stabilityKey: await storage.loadSettingKey("stabilityKey"),
    comfyConfig: await storage.loadSettingKey("comfyConfig"),
    comfyUiUrl: await storage.loadSettingKey("comfyUiUrl"),
    falModel: await storage.loadSettingKey("falModel"),
    falToken: await storage.loadSettingKey("falToken"),
    falLora: await storage.loadSettingKey("falLora"),
    falLoraScale: await storage.loadSettingKey("falLoraScale"),
    ImagenModel: await storage.loadSettingKey("ImagenModel"),
    ImagenImageSize: await storage.loadSettingKey("ImagenImageSize"),
    ImagenAspectRatio: await storage.loadSettingKey("ImagenAspectRatio"),
    ImagenPersonGeneration:
      await storage.loadSettingKey("ImagenPersonGeneration"),
    google: await storage.loadSettingKey("google"),
    openaiCompatImage: await storage.loadSettingKey("openaiCompatImage"),
    wavespeedImage: await storage.loadSettingKey("wavespeedImage"),
  };
}

/** Fills missing provider settings with defaults and snapshots Comfy config. 누락된 제공자 설정을 기본값으로 채우고 Comfy 설정을 스냅샷한다. */
export function buildImageGenerationSettings(
  values: ImageSettingValues,
): ImageGenerationSettings {
  const comfyConfig = values.comfyConfig;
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
    comfyConfig:
      comfyConfig == null
        ? createDefaultComfyConfig()
        : getComfyGenerationConfig(comfyConfig),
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

/** Loads the complete image generation settings for a job. 작업의 전체 이미지 생성 설정을 불러온다. */
export async function loadImageGenerationSettings(
  storage: ImageSettingStorage,
): Promise<ImageGenerationSettings> {
  return buildImageGenerationSettings(await readImageSettingValues(storage));
}