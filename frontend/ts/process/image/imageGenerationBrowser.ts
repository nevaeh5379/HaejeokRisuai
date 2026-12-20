import type {
  ComfyConfig,
  ImageGenerationRuntime,
  ImageGenerationSettings,
} from "@risuai/protocol/src/imageGeneration.ts";
import {
  IMAGE_GENERATION_SETTING_KEYS,
  getComfyGenerationConfig,
} from "@risuai/protocol/src/imageGeneration.ts";
import { isPresetStoreSettingKey } from "../../storage/sql/sqlDeferredSettings";
import { createPresetSettings, PRESET_SETTING_KEYS } from "@risuai/protocol/domain/presetSchema.ts";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import { fetchNative, globalFetch, readImage } from "../../core/globalApi.svelte";
import { processZip } from "../files/processzip";
import { safeStructuredClone } from "../../util/polyfill";

const FALLBACK_COMFY_CONFIG: ComfyConfig = {
  workflow: "",
  posNodeID: "",
  posInputName: "",
  negNodeID: "",
  negInputName: "",
  timeout: 0,
};

const PRESET_READ_KEYS: [keyof PresetFields, ...(keyof PresetFields)[]] = [
  "id",
  "position",
  "name",
  "image",
  ...PRESET_SETTING_KEYS,
];

/**
 * Copies only image-provider settings from their owning global or preset stores.
 *
 * 한국어: 범용·프리셋 저장소 중 실제 소유 저장소에서 이미지 제공자 설정만 복사하는 함수.
 *
 * @returns A detached settings snapshot for one generation request. / 생성 요청 하나에 사용할 독립 설정 사본.
 */
export async function getImageGenerationSettings(): Promise<ImageGenerationSettings> {
  const sql = await getSqlStorage();
  const globalSettingKeys: (typeof IMAGE_GENERATION_SETTING_KEYS)[number][] = [];
  const presetKeys: (typeof IMAGE_GENERATION_SETTING_KEYS)[number][] = [];
  for (const key of IMAGE_GENERATION_SETTING_KEYS) {
    if (isPresetStoreSettingKey(key)) presetKeys.push(key);
    else globalSettingKeys.push(key);
  }
  const [globalSettings, activePreset] = await Promise.all([
    sql.setting.getMany(globalSettingKeys),
    presetKeys.length > 0
      ? (async () => {
          const active = await sql.preset.active.get();
          let targetId = active?.id ?? null;
          if (!targetId) {
            const first = await sql.preset.list({ offset: 0, limit: 1 });
            targetId = first[0]?.id ?? null;
          }
          if (!targetId) {
            return {
              id: null,
              name: "",
              image: "",
              settings: createPresetSettings(),
            };
          }
          const raw = await sql.preset.read(targetId, ...PRESET_READ_KEYS);
          return {
            id: targetId,
            name: raw.name ?? "",
            image: raw.image ?? "",
            settings: createPresetSettings(raw),
          };
        })()
      : Promise.resolve(null),
  ]);
  const globalRecord = globalSettings as Partial<ImageGenerationSettings>;
  const presetRecord = (activePreset?.settings ??
    {}) as Partial<ImageGenerationSettings>;
  const result = {} as Partial<ImageGenerationSettings>;
  for (let i = 0; i < IMAGE_GENERATION_SETTING_KEYS.length; i++) {
    const key = IMAGE_GENERATION_SETTING_KEYS[i];
    const sourceValue =
      key === "comfyConfig"
        ? getComfyGenerationConfig(
            globalSettings.comfyConfig ?? FALLBACK_COMFY_CONFIG,
          )
        : presetKeys.includes(key)
          ? presetRecord[key]
          : globalRecord[key];
    Object.assign(result, { [key]: safeStructuredClone(sourceValue) });
  }
  return result as ImageGenerationSettings;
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
  fetchJson: (url, options) =>
    globalFetch(url, options as Parameters<typeof globalFetch>[1]),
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
      : fetchNative(url, options as Parameters<typeof fetchNative>[1]),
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
