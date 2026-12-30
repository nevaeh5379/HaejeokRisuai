import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { z } from "zod";

import type { ModelGridItem } from "./modelGrid";

/** Per-1M-token price entry. undefined means the field is not available for this model. */
export type PriceEntry = number | undefined;

export type OpenRouterModelInfo = {
  id: string;
  /** Original name with price appended, kept for backward compatibility */
  name: string;
  /** Clean model name without price info */
  cleanName: string;
  /** Provider display name extracted from model name (e.g. "OpenAI", "Anthropic") */
  provider: string;
  /** Weighted average price used for sorting (prompt*3 + completion) / 4 */
  price: number;
  /** Human-readable weighted-average price string, e.g. "$0.01500/1k" or "Free" */
  priceDisplay: string;
  context_length: number;
  description: string;
  /** Input (prompt) price per 1M tokens in USD */
  promptPrice1M: PriceEntry;
  /** Output (completion) price per 1M tokens in USD */
  completionPrice1M: PriceEntry;
  /** Cache-read price per 1M tokens in USD (optional) */
  cacheReadPrice1M: PriceEntry;
  /** Cache-write price per 1M tokens in USD (optional) */
  cacheWritePrice1M: PriceEntry;
  /** Internal reasoning token price per 1M tokens in USD (optional) */
  internalReasoningPrice1M: PriceEntry;
};

const providerSchema = z.object({
  data: z.array(z.object({ name: z.string(), slug: z.string() })),
});

const rawPriceSchema = z
  .union([z.string(), z.number()])
  .nullish()
  .transform((v) => v ?? undefined);

const rawModelSchema = z.object({
  id: z.string(),
  name: z.string(),
  context_length: z
    .number()
    .nullish()
    .transform((v) => v ?? 0),
  description: z
    .string()
    .nullish()
    .transform((v) => v ?? undefined),
  pricing: z
    .object({
      prompt: rawPriceSchema,
      completion: rawPriceSchema,
      input_cache_read: rawPriceSchema,
      input_cache_write: rawPriceSchema,
      internal_reasoning: rawPriceSchema,
    })
    .nullish()
    .transform(
      (v) =>
        v ?? {
          prompt: undefined,
          completion: undefined,
          input_cache_read: undefined,
          input_cache_write: undefined,
          internal_reasoning: undefined,
        },
    ),
});

const modelsEnvelopeSchema = z.object({
  data: z.array(z.unknown()).nullish(),
});

type RawOpenRouterModel = z.infer<typeof rawModelSchema>;

/**
 * Converts a raw OpenRouter pricing string or number into a per-1M-token
 * price, mirroring the historical rule: missing/empty/non-numeric values
 * become `undefined`, everything else is scaled by 1,000,000.
 * 원시 OpenRouter 가격 문자열이나 숫자를 100만 토큰당 가격으로 변환함
 * (과거 규칙과 동일): 누락/빈/숫자가 아닌 값은 `undefined`가 되고,
 * 나머지는 1,000,000배 환산됨.
 *
 * @param raw - Raw pricing value. 원시 가격 값.
 * @returns Scaled per-1M price, or `undefined` when unavailable.
 * 100만 토큰당 변환 가격이며, 사용할 수 없으면 `undefined`.
 */
function toPrice1M(raw: string | number | undefined): PriceEntry {
  const n = Number(raw);
  return raw !== undefined && raw !== "" && !Number.isNaN(n)
    ? n * 1_000_000
    : undefined;
}

/**
 * Converts one raw OpenRouter model entry into `OpenRouterModelInfo`,
 * keeping the historical price-weighted display and name formatting.
 * 원시 OpenRouter 모델 항목 하나를 `OpenRouterModelInfo`로 변환하며,
 * 과거의 가격 가중 표시와 이름 형식을 유지함.
 *
 * @param model - Raw model entry. 원시 모델 항목.
 * @returns Normalized model info. 정규화된 모델 정보.
 */
function toOpenRouterModelInfo(model: RawOpenRouterModel): OpenRouterModelInfo {
  const price =
    (Number(model.pricing.prompt) * 3 + Number(model.pricing.completion)) / 4;
  const priceDisplay =
    price > 0 ? `$${(price * 1000).toFixed(5)}/1k` : "Free";
  const legacyName =
    price > 0
      ? `${model.name} - $${(price * 1000).toFixed(5)}/1k`
      : `${model.name} - Free`;

  const colonIdx = model.name.indexOf(":");
  const provider =
    colonIdx !== -1
      ? model.name.slice(0, colonIdx).trim()
      : model.id.split("/")[0];
  const cleanName =
    colonIdx !== -1 ? model.name.slice(colonIdx + 1).trim() : model.name;

  return {
    id: model.id,
    name: legacyName,
    cleanName,
    provider,
    price,
    priceDisplay,
    context_length: model.context_length,
    description: model.description ?? "",
    promptPrice1M: toPrice1M(model.pricing.prompt),
    completionPrice1M: toPrice1M(model.pricing.completion),
    cacheReadPrice1M: toPrice1M(model.pricing.input_cache_read),
    cacheWritePrice1M: toPrice1M(model.pricing.input_cache_write),
    internalReasoningPrice1M: toPrice1M(model.pricing.internal_reasoning),
  };
}

export async function getOpenRouterProviders(): Promise<
  { name: string; slug: string }[]
> {
  try {
    const sql = await getSqlStorage();
    const headers = {
      Authorization: "Bearer " + ((await sql.setting.get("openrouterKey")) ?? ""),
      "Content-Type": "application/json",
    };

    const response = await fetch("https://openrouter.ai/api/v1/providers", {
      headers,
    });
    const json: unknown = await response.json();
    const parsed = providerSchema.safeParse(json);
    if (!parsed.success) return [];

    return parsed.data.data
      .map(({ name, slug }) => ({ name, slug }))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

export async function getOpenRouterModels(): Promise<OpenRouterModelInfo[]> {
  try {
    const sql = await getSqlStorage();
    const headers = {
      Authorization: "Bearer " + ((await sql.setting.get("openrouterKey")) ?? ""),
      "Content-Type": "application/json",
    };

    const response = await fetch("https://openrouter.ai/api/v1/models", {
      headers,
    });
    const json: unknown = await response.json();
    const envelope = modelsEnvelopeSchema.safeParse(json);
    if (!envelope.success || !envelope.data.data) return [];

    const models: RawOpenRouterModel[] = [];
    for (const entry of envelope.data.data) {
      const parsed = rawModelSchema.safeParse(entry);
      if (parsed.success) models.push(parsed.data);
    }

    return models
      .map(toOpenRouterModelInfo)
      .filter((model) => model.price >= 0)
      .sort((a, b) => a.price - b.price);
  } catch {
    return [];
  }
}

export function toModelGridItem(m: OpenRouterModelInfo): ModelGridItem {
  const fmt = (p: PriceEntry): string | null => {
    if (p === undefined) return null;
    if (p === 0) return "Free";
    return `$${p.toFixed(2)}`;
  };

  const prices: { label: string; value: string }[] = [];
  const pairs: [string, PriceEntry][] = [
    ["In", m.promptPrice1M],
    ["Out", m.completionPrice1M],
    ["Cache In", m.cacheReadPrice1M],
    ["Cache Out", m.cacheWritePrice1M],
    ["Reasoning", m.internalReasoningPrice1M],
  ];
  for (const [label, p] of pairs) {
    const v = fmt(p);
    if (v !== null) prices.push({ label, value: v });
  }

  return {
    id: m.id,
    displayName: m.cleanName,
    providerName: m.provider,
    description: m.description,
    context_length: m.context_length,
    sortPrice: m.price,
    prices,
  };
}

export async function getFreeOpenRouterModels() {
  const models = await getOpenRouterModels();
  return (
    models
      .filter((model) => model.name.endsWith("Free"))
      .sort((a, b) => b.context_length - a.context_length)[0].id
  );
}