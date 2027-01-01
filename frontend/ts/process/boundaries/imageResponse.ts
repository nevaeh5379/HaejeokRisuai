import { z } from "zod";
import {
  comfyErrorResponseSchema,
  comfyHistoryResponseSchema,
  comfyPromptResponseSchema,
  falImageResponseSchema,
  imagenImageResponseSchema,
  openAIImageResponseSchema,
  wavespeedResponseSchema,
  webUiImageResponseSchema,
  type ImageGenerationResponseData,
} from "@risuai/protocol/src/imageGeneration.ts";

const imageGenerationResponseDataSchema: z.ZodType<ImageGenerationResponseData> =
  z.union([
    z.instanceof(Uint8Array),
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.undefined(),
    webUiImageResponseSchema,
    openAIImageResponseSchema,
    imagenImageResponseSchema,
    wavespeedResponseSchema,
    comfyPromptResponseSchema,
    comfyErrorResponseSchema,
    falImageResponseSchema,
    comfyHistoryResponseSchema,
  ]);

/**
 * Validates a raw `globalFetch` response payload at the image-provider boundary.
 * 이미지 제공자 경계에서 원시 `globalFetch` 응답 페이로드를 검증함.
 *
 * @param data - Raw response payload from `globalFetch`. `globalFetch`의 원시 응답 페이로드.
 * @returns Validated image generation response payload. 검증된 이미지 생성 응답 페이로드.
 */
export function toImageGenerationResponseData(
  data: unknown,
): ImageGenerationResponseData {
  if (data instanceof Uint8Array) return data;
  return imageGenerationResponseDataSchema.parse(data);
}
