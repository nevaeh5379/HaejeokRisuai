import { Buffer } from "buffer";
import {
  readCharacterImageBase64,
  rethrowAsError,
  responseObject,
  sleep,
  throwProviderError,
  type ImageGenerationContext,
  type ImageGenerationResult,
  type ImageGenerationRuntime,
  type ImageGenerationSettings,
} from "./imageGeneration.ts";
import type { JsonObject } from "../json.ts";

// ---------------------------------------------------------------------------
// Google Imagen
// ---------------------------------------------------------------------------

/** Imagen models that accept an explicit sample size. / 출력 크기를 지정할 수 있는 Imagen 모델. */
const IMAGEN_SIZED_MODELS = [
  "imagen-4.0-generate-001",
  "imagen-4.0-ultra-generate-001",
] as const;

type ImagenRequestBody = {
  instances: Array<{ prompt: string }>;
  parameters: {
    sampleCount: number;
    aspectRatio: string;
    personGeneration: string;
    sampleImageSize?: string;
  };
};

/**
 * Builds the Imagen `predict` body for a single sample.
 *
 * 한국어: 그림 한 장을 위한 Imagen `predict` 요청 본문을 만드는 함수.
 */
function buildImagenRequestBody(
  db: ImageGenerationSettings,
  prompt: string,
): ImagenRequestBody {
  const parameters: ImagenRequestBody["parameters"] = {
    sampleCount: 1,
    aspectRatio: db.ImagenAspectRatio,
    personGeneration: db.ImagenPersonGeneration,
  };
  if (IMAGEN_SIZED_MODELS.some((model) => model === db.ImagenModel)) {
    parameters.sampleImageSize = db.ImagenImageSize;
  }

  return {
    instances: [{ prompt }],
    parameters,
  };
}

function imagenPrediction(responseData: JsonObject | null): JsonObject | null {
  const predictions = responseData?.predictions;
  return Array.isArray(predictions) && predictions.length > 0
    ? responseObject(predictions[0])
    : null;
}

function imagenMimeType(prediction: JsonObject): string {
  return typeof prediction.mimeType === "string" && prediction.mimeType
    ? prediction.mimeType
    : "image/png";
}

/**
 * Generates an image with Google Imagen and keeps the returned MIME type.
 *
 * 한국어: Google Imagen으로 그림을 생성하고 응답의 MIME 형식을 유지하는 함수.
 */
export async function generateWithImagen(
  context: ImageGenerationContext,
): Promise<ImageGenerationResult> {
  const { db, fetchJson, prompt } = context;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${db.ImagenModel}:predict?key=${db.google.accessToken}`;
  const response = await fetchJson(url, {
    headers: {
      "Content-Type": "application/json",
    },
    method: "POST",
    body: buildImagenRequestBody(db, prompt),
  });
  const prediction = imagenPrediction(responseObject(response.data));
  const base64 = prediction?.bytesBase64Encoded;
  if (typeof base64 !== "string" || !base64) {
    throwProviderError(JSON.stringify(response.data));
  }
  return `data:${imagenMimeType(prediction)};base64,${base64}`;
}

// ---------------------------------------------------------------------------
// WaveSpeed
// ---------------------------------------------------------------------------

/** Interval between WaveSpeed task checks. / WaveSpeed 작업 조회 간격. */
const WAVESPEED_POLL_INTERVAL_MS = 3000;

/** Absolute WaveSpeed task timeout (10 minutes). / WaveSpeed 작업 절대 제한 시간(10분). */
const WAVESPEED_MAX_WAIT_MS = 10 * 60 * 1000;

/**
 * Resolves the WaveSpeed reference image from the uploaded image or the character's default image.
 *
 * 한국어: 업로드한 이미지 또는 캐릭터 기본 이미지에서 WaveSpeed 참조 그림을 결정하는 함수.
 */
async function resolveWavespeedReferenceImage(
  context: ImageGenerationContext,
): Promise<string> {
  const config = context.db.wavespeedImage;
  if (config.reference_mode === "image") return config.reference_base64image;
  if (config.reference_mode === "character") {
    return readCharacterImageBase64(context.runtime, context.currentChar);
  }

  return "";
}

/**
 * Keeps only LoRAs with a non-blank path and defaults missing scales to 1.0.
 *
 * 한국어: 경로가 비어 있지 않은 LoRA만 남기고, 강도가 없으면 1.0으로 채우는 함수.
 */
function buildWavespeedLoras(
  loras: Array<{ path: string; scale: number }>,
): Array<{ path: string; scale: number }> {
  return loras
    .filter((lora) => lora.path && lora.path.trim() !== "")
    .map((lora) => ({
      path: lora.path,
      scale: typeof lora.scale === "number" ? lora.scale : 1.0,
    }));
}

type WavespeedRequestBody = {
  prompt: string;
  images?: string[];
  loras?: Array<{ path: string; scale: number }>;
};

/**
 * Builds the WaveSpeed task body with prompt, optional reference image and LoRAs.
 *
 * 한국어: 프롬프트·선택적 참조 그림·LoRA를 포함한 WaveSpeed 작업 본문을 만드는 함수.
 */
async function buildWavespeedRequestBody(
  context: ImageGenerationContext,
): Promise<WavespeedRequestBody> {
  const config = context.db.wavespeedImage;
  const body: WavespeedRequestBody = { prompt: context.prompt };
  const referenceImage = await resolveWavespeedReferenceImage(context);
  if (referenceImage) body.images = [referenceImage];
  if (Array.isArray(config.loras)) {
    body.loras = buildWavespeedLoras(config.loras);
  }

  return body;
}

/**
 * Submits a WaveSpeed task and returns its task ID.
 *
 * 한국어: WaveSpeed 작업을 제출하고 작업 ID를 반환하는 함수.
 *
 * @remarks
 * Response: `{ code, message, data: { id } }`.
 * 한국어: 응답 형태는 `{ code, message, data: { id } }`.
 */
async function submitWavespeedTask(
  fetchJson: ImageGenerationRuntime["fetchJson"],
  apiKey: string,
  model: string,
  body: WavespeedRequestBody,
): Promise<string> {
  const response = await fetchJson(`https://api.wavespeed.ai/api/v3/${model}`, {
    body,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + apiKey,
    },
  });
  const responseData = responseObject(response.data);
  const task = responseObject(responseData?.data);
  const id = task?.id;
  if (typeof id !== "string" || !id) {
    throwProviderError("WaveSpeed did not return a task id");
  }
  return id;
}

function completedWavespeedUrl(task: JsonObject | null): string {
  const outputs = task?.outputs;
  const resultUrl =
    Array.isArray(outputs) && outputs.length > 0 ? outputs.at(0) : undefined;
  if (typeof resultUrl !== "string" || !resultUrl) {
    throwProviderError("Task finished but no result URL");
  }
  return resultUrl;
}

/**
 * Polls a WaveSpeed task until it completes and returns the first output URL.
 *
 * 한국어: WaveSpeed 작업이 완료될 때까지 조회하고 첫 출력 URL을 반환하는 함수.
 *
 * @remarks
 * Response: `{ code, message, data: { status, outputs } }`, where status is
 * `created`, `processing`, `completed` or `failed`, and `outputs` is empty until completion.
 * 한국어: 응답 형태는 `{ code, message, data: { status, outputs } }`이며 status는
 * `created`·`processing`·`completed`·`failed` 중 하나, `outputs`는 완료 전까지 비어 있음.
 */
async function waitForWavespeedResultUrl(
  fetchJson: ImageGenerationRuntime["fetchJson"],
  apiKey: string,
  requestId: string,
): Promise<string> {
  const taskEndpoint = `https://api.wavespeed.ai/api/v3/predictions/${requestId}/result`;
  const startTime = Date.now();
  for (;;) {
    if (Date.now() - startTime > WAVESPEED_MAX_WAIT_MS) {
      throwProviderError(`Task timeout after ${WAVESPEED_MAX_WAIT_MS / 1000}s`);
    }

    const response = await fetchJson(taskEndpoint, {
      method: "GET",
      headers: {
        Authorization: "Bearer " + apiKey,
      },
    });
    const responseData = responseObject(response.data);
    const task = responseObject(responseData?.data);
    const status = task?.status;
    if (status === "completed") {
      return completedWavespeedUrl(task);
    }
    if (status === "failed") {
      throwProviderError(JSON.stringify(response.data));
    }

    await sleep(WAVESPEED_POLL_INTERVAL_MS);
  }
}

/**
 * Downloads a WaveSpeed result image and encodes it as a data URL with its MIME type.
 *
 * 한국어: WaveSpeed 결과 그림을 내려받아 MIME 형식을 담은 데이터 URL로 인코딩하는 함수.
 */
async function downloadWavespeedImage(
  fetchJson: ImageGenerationRuntime["fetchJson"],
  apiKey: string,
  resultUrl: string,
): Promise<string> {
  const response = await fetchJson(resultUrl, {
    method: "GET",
    headers: {
      Authorization: "Bearer " + apiKey,
    },
    rawResponse: true,
  });
  // JPEG by default; also PNG or WebP. Strip parameters such as "; charset=utf-8".
  // 한국어: 기본은 JPEG이며 PNG·WebP도 가능. "; charset=utf-8" 같은 매개변수는 제거.
  if (!(response.data instanceof Uint8Array)) {
    throwProviderError("WaveSpeed returned a raw payload that is not binary");
  }
  const contentType = response.headers?.["content-type"] || "image/jpeg";
  const mimeType = contentType.split(";")[0];
  return `data:${mimeType};base64,${Buffer.from(response.data).toString("base64")}`;
}

/**
 * Generates an image with WaveSpeed: submit the task, poll for the result, then download it.
 *
 * 한국어: WaveSpeed 작업 제출 → 결과 조회 → 그림 다운로드 순서로 그림을 생성하는 함수.
 */
export async function generateWithWavespeed(
  context: ImageGenerationContext,
): Promise<ImageGenerationResult> {
  const { fetchJson } = context;
  const config = context.db.wavespeedImage;
  if (!config.key) throwProviderError("Please enter wavespeed API key");
  const body = await buildWavespeedRequestBody(context);
  return rethrowAsError(async () => {
    const requestId = await submitWavespeedTask(
      fetchJson,
      config.key,
      config.model,
      body,
    );
    const resultUrl = await waitForWavespeedResultUrl(
      fetchJson,
      config.key,
      requestId,
    );
    return downloadWavespeedImage(fetchJson, config.key, resultUrl);
  });
}

// ---------------------------------------------------------------------------
// Entry point / 진입점
// ---------------------------------------------------------------------------

/**
 * Maps every registered image provider ID to its handler.
 *
 * 한국어: 등록된 모든 이미지 제공자 ID를 처리 함수에 연결하는 등록표.
 */
