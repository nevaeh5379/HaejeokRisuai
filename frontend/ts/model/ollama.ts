import { z } from "zod";
import { globalFetch } from "../core/globalApi.svelte";
import type { ModelGridItem } from "./modelGrid";

export type OllamaModelSource = "local" | "cloud";

const ollamaTagModelSchema = z.strictObject({
  name: z.string().optional(),
  model: z.string().optional(),
  remote_model: z.string().optional(),
  remote_host: z.string().optional(),
  modified_at: z.union([z.string(), z.date()]).optional(),
  size: z.number().optional(),
  digest: z.string().optional(),
  details: z
    .strictObject({
      format: z.string().optional(),
      family: z.string().optional(),
      parameter_size: z.string().optional(),
      quantization_level: z.string().optional(),
    })
    .optional(),
});

const ollamaTagsResponseSchema = z.strictObject({
  models: z.array(ollamaTagModelSchema).optional(),
});

type OllamaTagModel = z.infer<typeof ollamaTagModelSchema>;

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
    const parsed = ollamaTagsResponseSchema.parse(response.data);
    const models = parsed.models ?? [];

    return models.map((model) => toModelGridItem(model, source));
  } catch {
    return [];
  }
}

/**
 * Builds the human-readable description parts of a tag model: remote
 * coordinates plus every available detail field, joined with " / ".
 * 태그 모델의 사람이 읽을 수 있는 설명 부분(원격 좌표와 사용 가능한
 * 모든 상세 필드)을 만들어 " / "로 연결함.
 *
 * @param model - Normalized tag model. 정규화된 태그 모델.
 * @returns Joined description string. 연결된 설명 문자열.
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