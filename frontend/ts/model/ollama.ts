import { globalFetch } from "../core/globalApi.svelte";
import type { ModelGridItem } from "./modelGrid";
import {
  readJsonProperty,
  readJsonNumber,
  readJsonString,
  type JsonValue,
} from "./unknownReader";

export type OllamaModelSource = "local" | "cloud";

type OllamaTagModel = {
  name?: string;
  model?: string;
  remote_model?: string;
  remote_host?: string;
  modified_at?: string | Date;
  size?: number;
  digest?: string;
  details?: {
    format?: string;
    family?: string;
    parameter_size?: string;
    quantization_level?: string;
  };
};

/**
 * Converts one raw JSON entry of the Ollama `/api/tags` response into an
 * `OllamaTagModel`, using `undefined` for every missing field.
 * Ollama `/api/tags` 응답의 원시 JSON 항목 하나를 `OllamaTagModel`로
 * 변환하며, 누락된 모든 필드에는 `undefined`를 사용합니다.
 *
 * @param item - Raw JSON entry. 원시 JSON 항목입니다.
 * @returns Normalized tag model. 정규화된 태그 모델입니다.
 */
function toOllamaTagModel(item: JsonValue): OllamaTagModel {
  const detailsValue = readJsonProperty(item, "details");
  const details =
    detailsValue === null
      ? undefined
      : {
          format: readJsonString(readJsonProperty(detailsValue, "format")),
          family: readJsonString(readJsonProperty(detailsValue, "family")),
          parameter_size: readJsonString(
            readJsonProperty(detailsValue, "parameter_size"),
          ),
          quantization_level: readJsonString(
            readJsonProperty(detailsValue, "quantization_level"),
          ),
        };
  return {
    name: readJsonString(readJsonProperty(item, "name")),
    model: readJsonString(readJsonProperty(item, "model")),
    remote_model: readJsonString(readJsonProperty(item, "remote_model")),
    remote_host: readJsonString(readJsonProperty(item, "remote_host")),
    modified_at: readJsonString(readJsonProperty(item, "modified_at")),
    size: readJsonNumber(readJsonProperty(item, "size")),
    digest: readJsonString(readJsonProperty(item, "digest")),
    details,
  };
}

export async function getOllamaModels(
  host: string,
  source: OllamaModelSource,
  apiKey = "",
): Promise<ModelGridItem[]> {
  try {
    const baseUrl =
      source === "cloud" ? "https://ollama.com" : host.replace(/\/$/, "");
    const headers: Record<string, string> = {};

    if (source === "cloud" && apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const response = await globalFetch(`${baseUrl}/api/tags`, {
      method: "GET",
      headers,
      interceptor: "ollama_models",
    });

    if (!response.ok) return [];
    const rawModels = readJsonProperty(response.data, "models");
    const models =
      rawModels !== null && Array.isArray(rawModels) ? rawModels : [];

    return models.map((model) =>
      toModelGridItem(toOllamaTagModel(model), source),
    );
  } catch {
    return [];
  }
}

/**
 * Builds the human-readable description parts of a tag model: remote
 * coordinates plus every available detail field, joined with " / ".
 * 태그 모델의 사람이 읽을 수 있는 설명 부분(원격 좌표와 사용 가능한
 * 모든 상세 필드)을 만들어 " / "로 연결합니다.
 *
 * @param model - Normalized tag model. 정규화된 태그 모델입니다.
 * @returns Joined description string. 연결된 설명 문자열입니다.
 */
function buildDescription(model: OllamaTagModel): string {
  const details = model.details;
  const descriptionParts = [
    model.remote_model ? `Remote: ${model.remote_model}` : null,
    model.remote_host ? `Host: ${model.remote_host}` : null,
    details?.parameter_size,
    details?.quantization_level,
    details?.format,
    details?.family,
  ].filter(Boolean);

  return descriptionParts.join(" / ");
}

export function toModelGridItem(
  model: OllamaTagModel,
  source: OllamaModelSource,
): ModelGridItem {
  const id = model.model || model.name || "";

  return {
    id,
    displayName: model.name || id,
    providerName: source === "cloud" ? "Cloud" : "Local",
    description: buildDescription(model),
    context_length: 0,
    sortPrice: source === "cloud" ? 1 : 0,
    prices: [],
  };
}