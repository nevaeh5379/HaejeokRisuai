import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { z } from "zod";

import {
  NANOGPT_PERSONALIZED_MODELS_ENDPOINT,
  NANOGPT_MODELS_ENDPOINT,
  NANOGPT_BALANCE_ENDPOINT,
  NANOGPT_SUBSCRIPTION_ENDPOINT,
  NANOGPT_SUBSCRIPTION_MODELS_ENDPOINT,
  NANOGPT_MODEL_PROVIDERS_ENDPOINT,
} from "./providers/nanogpt";
import type { ModelGridItem } from "./modelGrid";

export type NanoGPTModelInfo = {
  id: string;
  name: string;
  owned_by: string;
  context_length: number;
  max_output_tokens: number;
  description: string;
  capabilities: {
    vision?: boolean;
    reasoning?: boolean;
    tool_calling?: boolean;
    [key: string]: boolean | undefined;
  };
  /** Input (prompt) price per 1M tokens in USD */
  promptPrice1M: number | undefined;
  /** Output (completion) price per 1M tokens in USD */
  completionPrice1M: number | undefined;
};

export type NanoGPTBalance = {
  usd_balance: string;
  nano_balance: string;
  nanoDepositAddress: string;
};

type UsageBucket = {
  used: number;
  remaining: number;
  percentUsed: number;
  resetAt: number;
};

export type NanoGPTSubscriptionUsage = {
  active: boolean;
  state: "active" | "grace" | "inactive";
  graceUntil: string | null;
  cancelAtPeriodEnd: boolean;
  limits: {
    weeklyInputTokens: number | null;
    dailyInputTokens: number | null;
    dailyImages: number | null;
  };
  weeklyInputTokens: UsageBucket | null;
  dailyInputTokens: UsageBucket | null;
  dailyImages: UsageBucket | null;
  period: { currentPeriodEnd: string };
};

type NanoGPTPriceComparison = {
  platformVsOfficial: {
    inputDiscountPct: number;
    outputDiscountPct: number;
    inputDirection: "less" | "more";
    outputDirection: "less" | "more";
  };
  hasUserDiscount: boolean;
};

export type NanoGPTModelProvider = {
  provider: string;
  pricing: {
    inputPer1kTokens: number;
    outputPer1kTokens: number;
    cacheReadInputPer1kTokens?: number;
  };
  available: boolean;
  supportsPromptCaching?: boolean;
  quantization?: string;
  comparison?: NanoGPTPriceComparison;
};

export type NanoGPTModelProviders = {
  canonicalId: string;
  displayName: string;
  supportsProviderSelection: boolean;
  defaultPrice: { inputPer1kTokens: number; outputPer1kTokens: number };
  providers: NanoGPTModelProvider[];
  autoTps?: number;
  autoTtftMs?: number;
  autoComparison?: NanoGPTPriceComparison;
  officialBaseline?: {
    provider: string;
    label: string;
    officialModelId: string;
    pricing: { inputPer1kTokens: number; outputPer1kTokens: number };
  };
};

const balanceSchema = z.object({
  usd_balance: z.string(),
  nano_balance: z.string(),
  nanoDepositAddress: z.string(),
});

const usageBucketSchema = z.object({
  used: z.number(),
  remaining: z.number(),
  percentUsed: z.number(),
  resetAt: z.number(),
});

const priceComparisonSchema = z.object({
  platformVsOfficial: z.object({
    inputDiscountPct: z.number(),
    outputDiscountPct: z.number(),
    inputDirection: z.union([z.literal("less"), z.literal("more")]),
    outputDirection: z.union([z.literal("less"), z.literal("more")]),
  }),
  hasUserDiscount: z.boolean(),
});

const subscriptionSchema = z.object({
  active: z.boolean(),
  state: z.union([
    z.literal("active"),
    z.literal("grace"),
    z.literal("inactive"),
  ]),
  graceUntil: z.string().nullable(),
  cancelAtPeriodEnd: z.boolean(),
  limits: z.object({
    weeklyInputTokens: z.number().nullable(),
    dailyInputTokens: z.number().nullable(),
    dailyImages: z.number().nullable(),
  }),
  weeklyInputTokens: usageBucketSchema.nullable(),
  dailyInputTokens: usageBucketSchema.nullable(),
  dailyImages: usageBucketSchema.nullable(),
  period: z.object({ currentPeriodEnd: z.string() }),
});

const modelProviderSchema = z.object({
  provider: z.string(),
  pricing: z.object({
    inputPer1kTokens: z.number(),
    outputPer1kTokens: z.number(),
    cacheReadInputPer1kTokens: z.number().optional(),
  }),
  available: z.boolean(),
  supportsPromptCaching: z.boolean().optional(),
  quantization: z.string().optional(),
  comparison: priceComparisonSchema.optional(),
});

const modelProvidersSchema = z.object({
  canonicalId: z.string(),
  displayName: z.string(),
  supportsProviderSelection: z.boolean(),
  defaultPrice: z.object({
    inputPer1kTokens: z.number(),
    outputPer1kTokens: z.number(),
  }),
  providers: z.array(modelProviderSchema),
  autoTps: z.number().optional(),
  autoTtftMs: z.number().optional(),
  autoComparison: priceComparisonSchema.optional(),
  officialBaseline: z
    .object({
      provider: z.string(),
      label: z.string(),
      officialModelId: z.string(),
      pricing: z.object({
        inputPer1kTokens: z.number(),
        outputPer1kTokens: z.number(),
      }),
    })
    .optional(),
});

const rawPriceSchema = z
  .union([z.string(), z.number()])
  .nullish()
  .transform((v) => v ?? undefined);

const rawModelSchema = z.object({
  id: z.string(),
  name: z
    .string()
    .nullish()
    .transform((v) => v ?? undefined),
  owned_by: z
    .string()
    .nullish()
    .transform((v) => v ?? undefined),
  context_length: z
    .number()
    .nullish()
    .transform((v) => v ?? undefined),
  max_output_tokens: z
    .number()
    .nullish()
    .transform((v) => v ?? undefined),
  description: z
    .string()
    .nullish()
    .transform((v) => v ?? undefined),
  capabilities: z
    .record(z.string(), z.unknown())
    .nullish()
    .transform((v) => {
      if (!v) return undefined;
      const out: Record<string, boolean> = {};
      for (const [k, val] of Object.entries(v)) {
        if (typeof val === "boolean") out[k] = val;
      }
      return out;
    }),
  pricing: z
    .object({
      prompt: rawPriceSchema,
      completion: rawPriceSchema,
    })
    .nullish()
    .transform((v) => v ?? undefined),
});

/**
 * Parses a raw price value into a number, mirroring the historical rule:
 * `null`/`undefined`/empty strings and non-numeric values become
 * `undefined`, everything else becomes its numeric value.
 * 원시 가격 값을 숫자로 구문 분석함(과거 규칙과 동일): `null`/
 * `undefined`/빈 문자열과 숫자가 아닌 값은 `undefined`가 되고,
 * 나머지는 숫자 값이 됨.
 *
 * @param raw - Raw price value from the API. API의 원시 가격 값.
 * @returns Parsed price, or `undefined` when unavailable.
 * 구문 분석된 가격이며, 사용할 수 없으면 `undefined`.
 */
function parsePrice(raw: unknown): number | undefined {
  const n = Number(raw);
  return raw != null && raw !== "" && !isNaN(n) ? n : undefined;
}

/**
 * Converts one raw model entry into `NanoGPTModelInfo`, applying the same
 * fallbacks as the historical mapping (`name || id`, zeroed counters, etc.).
 * 원시 모델 항목 하나를 `NanoGPTModelInfo`로 변환하며, 과거 매핑과 동일한
 * 대체값(`name || id`, 0 카운터 등)을 적용함.
 *
 * @param raw - Raw model entry. 원시 모델 항목.
 * @returns Normalized model info. 정규화된 모델 정보.
 */
function toNanoGPTModelInfo(raw: z.infer<typeof rawModelSchema>): NanoGPTModelInfo {
  return {
    id: raw.id,
    name: raw.name || raw.id,
    owned_by: raw.owned_by ?? "",
    context_length: raw.context_length ?? 0,
    max_output_tokens: raw.max_output_tokens ?? 0,
    description: raw.description ?? "",
    capabilities: raw.capabilities ?? {},
    promptPrice1M: parsePrice(raw.pricing?.prompt),
    completionPrice1M: parsePrice(raw.pricing?.completion),
  };
}

/**
 * Validates a parsed JSON payload against a schema and returns the typed
 * result, or `null` when the payload does not match.
 * 구문 분석된 JSON 페이로드를 스키마로 검증해 타입된 결과를 반환하며,
 * 일치하지 않으면 `null`을 반환함.
 *
 * @param schema - Zod schema to validate against. 검증에 사용할 Zod 스키마.
 * @param json - Parsed JSON payload. 구문 분석된 JSON 페이로드.
 * @returns Typed payload, or `null` when invalid.
 * 타입된 페이로드이며, 잘못되면 `null`.
 */
function parseWithSchema<T extends z.ZodType>(
  schema: T,
  json: unknown,
): z.infer<T> | null {
  const parsed = schema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

export async function getNanoGPTBalance(
  key: string,
): Promise<NanoGPTBalance | null> {
  try {
    const res = await fetch(NANOGPT_BALANCE_ENDPOINT, {
      method: "POST",
      headers: { "x-api-key": key, "Content-Type": "application/json" },
    });
    if (!res.ok) return null;
    const json: unknown = await res.json();
    return parseWithSchema(balanceSchema, json);
  } catch {
    return null;
  }
}

export async function getNanoGPTSubscription(
  key: string,
): Promise<NanoGPTSubscriptionUsage | null> {
  try {
    const res = await fetch(NANOGPT_SUBSCRIPTION_ENDPOINT, {
      headers: { Authorization: "Bearer " + key },
    });
    if (!res.ok) return null;
    const json: unknown = await res.json();
    return parseWithSchema(subscriptionSchema, json);
  } catch {
    return null;
  }
}

export async function getNanoGPTModelProviders(
  key: string,
  modelId: string,
): Promise<NanoGPTModelProviders | null> {
  try {
    const res = await fetch(
      `${NANOGPT_MODEL_PROVIDERS_ENDPOINT}/${encodeURIComponent(modelId)}/providers`,
      {
        headers: { Authorization: "Bearer " + key },
      },
    );
    if (!res.ok) return null;
    const json: unknown = await res.json();
    return parseWithSchema(modelProvidersSchema, json);
  } catch {
    return null;
  }
}

/**
 * Maps the `data` array of a raw NanoGPT models response into
 * `NanoGPTModelInfo` entries, returning an empty list for invalid payloads.
 * 원시 NanoGPT 모델 응답의 `data` 배열을 `NanoGPTModelInfo` 항목으로
 * 매핑하며, 잘못된 페이로드면 빈 목록을 반환함.
 *
 * @param json - Parsed JSON payload. 구문 분석된 JSON 페이로드.
 * @returns Normalized model list. 정규화된 모델 목록.
 */
function mapRawModels(json: unknown): NanoGPTModelInfo[] {
  const envelope = z
    .object({ data: z.array(z.unknown()).nullish() })
    .safeParse(json);
  if (!envelope.success || !envelope.data.data) return [];
  const models: NanoGPTModelInfo[] = [];
  for (const entry of envelope.data.data) {
    const parsed = rawModelSchema.safeParse(entry);
    if (parsed.success) {
      models.push(toNanoGPTModelInfo(parsed.data));
    }
  }
  return models;
}

export async function getNanoGPTSubscriptionModels(
  key: string,
): Promise<NanoGPTModelInfo[]> {
  if (!key) return [];
  try {
    const res = await fetch(
      NANOGPT_SUBSCRIPTION_MODELS_ENDPOINT + "?detailed=true",
      {
        headers: { Authorization: "Bearer " + key },
      },
    );
    if (!res.ok) return [];
    const json: unknown = await res.json();
    return mapRawModels(json);
  } catch {
    return [];
  }
}

export async function getNanoGPTModels(): Promise<NanoGPTModelInfo[]> {
  try {
    const sql = await getSqlStorage();
    const key = (await sql.setting.get("nanogptKey")) ?? "";

    const endpoint =
      (key ? NANOGPT_PERSONALIZED_MODELS_ENDPOINT : NANOGPT_MODELS_ENDPOINT) +
      "?detailed=true";

    const res = await fetch(endpoint, {
      headers: key
        ? { "Content-Type": "application/json", Authorization: "Bearer " + key }
        : { "Content-Type": "application/json" },
    });
    const json: unknown = await res.json();
    return mapRawModels(json);
  } catch {
    return [];
  }
}

export function toModelGridItem(m: NanoGPTModelInfo): ModelGridItem {
  const fmt = (p: number | undefined): string | null => {
    if (p === undefined) return null;
    if (p === 0) return "Free";
    return `$${p.toFixed(2)}`;
  };

  const prices: { label: string; value: string }[] = [];
  const pairs: [string, number | undefined][] = [
    ["In", m.promptPrice1M],
    ["Out", m.completionPrice1M],
  ];
  for (const [label, p] of pairs) {
    const v = fmt(p);
    if (v !== null) prices.push({ label, value: v });
  }

  return {
    id: m.id,
    displayName: m.name,
    providerName: m.owned_by,
    description: m.description,
    context_length: m.context_length,
    sortPrice: m.promptPrice1M ?? Infinity,
    prices,
  };
}