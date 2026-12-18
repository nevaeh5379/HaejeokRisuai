import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import type { PresetSettings } from "@risuai/protocol/domain/presetSchema.ts";

import { parseAdditionalParamJsonValue } from "./additionalParams";

export type LLMParameter =
  | "temperature"
  | "top_k"
  | "repetition_penalty"
  | "min_p"
  | "top_a"
  | "top_p"
  | "frequency_penalty"
  | "presence_penalty"
  | "reasoning_effort"
  | "reasoning_effort_min_medium"
  | "reasoning_effort_none"
  | "reasoning_effort_xhigh"
  | "thinking_tokens"
  | "verbosity";

export type ModelModeExtended =
  "model" | "submodel" | "memory" | "emotion" | "otherAx" | "translate";

const REASONING_CAPABILITY_PARAMETERS_SET = new Set<LLMParameter>([
  "reasoning_effort_min_medium",
  "reasoning_effort_none",
  "reasoning_effort_xhigh",
]);

export function isReasoningCapabilityParameter(
  parameter: LLMParameter,
): boolean {
  return REASONING_CAPABILITY_PARAMETERS_SET.has(parameter);
}

export function setObjectValue<T>(obj: T, key: string, value: any): T {
  if (!key.includes(".")) {
    (obj as any)[key] = value;
    return obj;
  }

  const splitKey = key.split(".");
  let cur: any = obj;
  for (let i = 0; i < splitKey.length - 1; i++) {
    const k = splitKey[i];
    if (!cur[k] || typeof cur[k] !== "object") cur[k] = {};

    cur = cur[k];
  }
  cur[splitKey[splitKey.length - 1]] = value;
  return obj;
}

export async function getAdditionalParameters(
  aiModel?: string,
): Promise<[string, string][]> {
  if (!aiModel) return [];

  const sql = await getSqlStorage();

  if (aiModel === "reverse_proxy") {
    return [...((await sql.setting.get("additionalParams")) ?? [])];
  }

  if (!aiModel.startsWith("xcustom:::")) {
    const settings = await sql.setting.getMany([
      "applyAdditionalParamsToAll",
      "additionalParams",
    ]);
    return (settings.applyAdditionalParamsToAll ?? false)
      ? [...(settings.additionalParams ?? [])]
      : [];
  }

  const customModels = (await sql.setting.get("customModels")) ?? [];
  const found = customModels.find((model) => model.id === aiModel);
  const params = found?.params;
  if (!params) return [];

  const additionalParams: [string, string][] = [];
  const lines = params.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const eqIdx = line.indexOf("=");
    if (eqIdx !== -1) {
      additionalParams.push([line.slice(0, eqIdx), line.slice(eqIdx + 1)]);
    }
  }

  return additionalParams;
}

export function applyAdditionalParameters<T extends Record<string, any>>(
  body: T,
  headers: Record<string, string>,
  additionalParams: [string, string][],
): T {
  for (const [rawKey, rawValue] of additionalParams) {
    const key = rawKey;
    const value = rawValue;

    if (!key || !value) continue;

    if (value === "{{none}}") {
      if (key.startsWith("header::")) {
        delete headers[key.replace("header::", "")];
      } else delete body[key];

      continue;
    }

    if (key.startsWith("header::")) {
      headers[key.replace("header::", "")] = value;
      continue;
    }

    if (value.startsWith("json::")) {
      const parsedValue = parseAdditionalParamJsonValue(
        value.replace("json::", ""),
      );
      if (parsedValue !== undefined) {
        body = setObjectValue(body, key, parsedValue);
      }

      continue;
    }

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      body = setObjectValue(body, key, value.slice(1, -1));
      continue;
    }

    if (value === "true" || value === "false") {
      body = setObjectValue(body, key, value === "true");
      continue;
    }

    if (value === "null") {
      body = setObjectValue(body, key, null);
      continue;
    }

    const num = Number(value);
    body = setObjectValue(body, key, isNaN(num) ? value : num);
  }

  return body;
}

export async function applyParameters(
  data: Record<string, any>,
  parameters: LLMParameter[],
  rename: Partial<Record<LLMParameter, string>>,
  modelMode: ModelModeExtended,
  arg: {
    ignoreTopKIfZero?: boolean;
    modelId: string;
  },
): Promise<Record<string, any>> {
  const sql = await getSqlStorage();
  const [preset, settings] = await Promise.all([
    (async () => {
      const active = await sql.preset.active.get();
      const targetId =
        active?.id ?? (await sql.preset.list({ offset: 0, limit: 1 }))[0]?.id ?? null;
      if (!targetId) return null;
      const fields = await sql.preset.read(
        targetId,
        "seperateParametersEnabled",
        "seperateParameters",
        "top_k",
        "temperature",
        "repetition_penalty",
        "min_p",
        "top_a",
        "top_p",
        "reasonEffort",
        "verbosity",
        "frequencyPenalty",
        "PresensePenalty",
        "thinkingTokens",
      );
      return { ...fields, id: targetId };
    })(),
    sql.setting.get("seperateParametersByModel"),
  ]);
  const seperateParametersByModel = settings ?? false;
  const seperateParametersEnabled =
    preset?.seperateParametersEnabled ?? false;
  const seperateParameters: PresetSettings["seperateParameters"] =
    preset?.seperateParameters ?? {
      memory: {},
      emotion: {},
      translate: {},
      otherAx: {},
      overrides: {},
    };
  const reasoningDisabledEffort = parameters.includes("reasoning_effort_none")
    ? "none"
    : "minimal";
  const reasoningMinEffort = parameters.includes("reasoning_effort_min_medium")
    ? "medium"
    : "low";
  const supportsXHighReasoning = parameters.includes("reasoning_effort_xhigh");

  function getEffort(
    effort: number,
    disabledEffort: "minimal" | "none" = "minimal",
    supportsXHigh = false,
    minEffort: "low" | "medium" = "low",
  ) {
    switch (effort) {
      case -1: {
        return disabledEffort;
      }
      case 0: {
        return minEffort;
      }
      case 1: {
        return "medium";
      }
      case 2: {
        return "high";
      }
      case 3: {
        return supportsXHigh ? "xhigh" : "high";
      }
      default: {
        return "medium";
      }
    }
  }

  function getVerbosity(verbosity: number) {
    return ["low", "medium", "high"][verbosity] ?? "medium";
  }

  if (
    seperateParametersEnabled &&
    (modelMode !== "model" || seperateParametersByModel)
  ) {
    let sepParams =
      modelMode === "model" || modelMode === "submodel"
        ? seperateParameters.otherAx
        : seperateParameters[modelMode];
    if (seperateParametersByModel) {
      sepParams = seperateParameters.overrides[arg.modelId];

      if (!sepParams) {
        throw new Error(
          `No seperate parameters found for model ${arg.modelId} in model mode ${modelMode}. Please set parameters for this model`,
        );
      }
    }
    if (modelMode === "submodel") {
      sepParams = seperateParameters["otherAx"];
    }

    for (const parameter of parameters) {
      let value: number | string = 0;
      if (isReasoningCapabilityParameter(parameter)) continue;

      if (
        parameter === "top_k" &&
        arg.ignoreTopKIfZero &&
        sepParams[parameter] === 0
      ) {
        continue;
      }

      switch (parameter) {
        case "temperature": {
          value =
            sepParams.temperature === undefined ||
            sepParams.temperature === -1000
              ? -1000
              : sepParams.temperature / 100;
          break;
        }
        case "top_k": {
          value = sepParams.top_k ?? -1000;
          break;
        }
        case "repetition_penalty": {
          value = sepParams.repetition_penalty ?? -1000;
          break;
        }
        case "min_p": {
          value = sepParams.min_p ?? -1000;
          break;
        }
        case "top_a": {
          value = sepParams.top_a ?? -1000;
          break;
        }
        case "top_p": {
          value = sepParams.top_p ?? -1000;
          break;
        }
        case "thinking_tokens": {
          value = sepParams.thinking_tokens ?? -1000;
          break;
        }
        case "frequency_penalty": {
          value =
            sepParams.frequency_penalty === undefined ||
            sepParams.frequency_penalty === -1000
              ? -1000
              : sepParams.frequency_penalty / 100;
          break;
        }
        case "presence_penalty": {
          value =
            sepParams.presence_penalty === undefined ||
            sepParams.presence_penalty === -1000
              ? -1000
              : sepParams.presence_penalty / 100;
          break;
        }
        case "reasoning_effort": {
          value = getEffort(
            sepParams.reasoning_effort ?? 0,
            reasoningDisabledEffort,
            supportsXHighReasoning,
            reasoningMinEffort,
          );
          break;
        }
        case "verbosity": {
          value = getVerbosity(sepParams.verbosity ?? 1);
          break;
        }
      }

      if (
        value === -1000 ||
        value === undefined ||
        value === null ||
        (typeof value === "number" && isNaN(value))
      ) {
        continue;
      }

      data = setObjectValue(data, rename[parameter] ?? parameter, value);
    }
    return data;
  }

  const topK = preset?.top_k ?? 0;
  const temperature = preset?.temperature ?? 80;
  const frequencyPenalty = preset?.frequencyPenalty ?? 70;
  const presencePenalty = preset?.PresensePenalty ?? 70;
  const reasonEffort = preset?.reasonEffort ?? 0;
  const verbosity = preset?.verbosity ?? 1;
  const topP = preset?.top_p ?? 1;

  for (const parameter of parameters) {
    let value: number | string = 0;
    if (isReasoningCapabilityParameter(parameter)) continue;

    if (parameter === "top_k" && arg.ignoreTopKIfZero && topK === 0) {
      continue;
    }

    switch (parameter) {
      case "temperature": {
        value = temperature === -1000 ? -1000 : temperature / 100;
        break;
      }
      case "top_k": {
        value = topK;
        break;
      }
      case "repetition_penalty": {
        value = preset?.repetition_penalty ?? -1000;
        break;
      }
      case "min_p": {
        value = preset?.min_p ?? -1000;
        break;
      }
      case "top_a": {
        value = preset?.top_a ?? -1000;
        break;
      }
      case "top_p": {
        value = topP;
        break;
      }
      case "reasoning_effort": {
        value = getEffort(
          reasonEffort,
          reasoningDisabledEffort,
          supportsXHighReasoning,
          reasoningMinEffort,
        );
        break;
      }
      case "verbosity": {
        value = getVerbosity(verbosity);
        break;
      }
      case "frequency_penalty": {
        value =
          frequencyPenalty === -1000 ? -1000 : frequencyPenalty / 100;
        break;
      }
      case "presence_penalty": {
        value =
          presencePenalty === -1000 ? -1000 : presencePenalty / 100;
        break;
      }
      case "thinking_tokens": {
        value = preset?.thinkingTokens ?? -1000;
        break;
      }
    }

    if (value === -1000) continue;

    data = setObjectValue(data, rename[parameter] ?? parameter, value);
  }
  return data;
}
