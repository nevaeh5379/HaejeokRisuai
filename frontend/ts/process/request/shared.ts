import { z } from "zod";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import type { PresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
import type { SeparateParameters } from "@risuai/protocol/domain/database.ts";
import type { JsonValue } from "@risuai/protocol/json.ts";

import { parseAdditionalParamJsonValue } from "./additionalParams";

type SqlStorage = Awaited<ReturnType<typeof getSqlStorage>>;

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
  | "reasoning_effort_max"
  | "thinking_tokens"
  | "verbosity";

export type ModelModeExtended =
  "model" | "submodel" | "memory" | "emotion" | "otherAx" | "translate";

const REASONING_CAPABILITY_PARAMETERS_SET = new Set<LLMParameter>([
  "reasoning_effort_min_medium",
  "reasoning_effort_none",
  "reasoning_effort_xhigh",
  "reasoning_effort_max",
]);

export function isReasoningCapabilityParameter(
  parameter: LLMParameter,
): boolean {
  return REASONING_CAPABILITY_PARAMETERS_SET.has(parameter);
}

const BLOCKED_NESTED_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const nestedObjectSchema = z.looseObject({});

/**
 * Reads a nested object property safely without prototype chain traversal.
 * 프로토타입 체인 탐색 없이 중첩 객체 속성을 안전하게 읽습니다.
 */
function readChildObject(obj: object, key: string): object {
  if (BLOCKED_NESTED_KEYS.has(key)) return {};
  const parsedObj = nestedObjectSchema.safeParse(obj);
  if (!parsedObj.success || !Object.hasOwn(parsedObj.data, key)) return {};
  const parsedChild = nestedObjectSchema.safeParse(parsedObj.data[key]);
  return parsedChild.success ? parsedChild.data : {};
}

function setNestedObjectValue<T extends object>(
  obj: T,
  parts: string[],
  value: unknown,
): T {
  const [head, ...rest] = parts;
  if (!head || BLOCKED_NESTED_KEYS.has(head)) return obj;
  if (rest.length === 0) return { ...obj, [head]: value };

  const child = readChildObject(obj, head);
  return { ...obj, [head]: setNestedObjectValue(child, rest, value) };
}

export function setObjectValue<T extends object>(
  obj: T,
  key: string,
  value: unknown,
): T {
  return setNestedObjectValue(obj, key.split("."), value);
}

function deleteObjectValue<T extends object>(obj: T, key: string): T {
  const next = { ...obj };
  Reflect.deleteProperty(next, key);
  return next;
}

function parseCustomModelParameterLines(
  params: string,
): [string, string][] {
  const additionalParams: [string, string][] = [];
  const lines = params.split("\n");
  for (const line of lines) {
    const eqIdx = line.indexOf("=");
    if (eqIdx !== -1) {
      additionalParams.push([line.slice(0, eqIdx), line.slice(eqIdx + 1)]);
    }
  }
  return additionalParams;
}

async function readSettingAdditionalParameters(
  sql: SqlStorage,
): Promise<[string, string][]> {
  return [...((await sql.setting.get("additionalParams")) ?? [])];
}

async function readApplyAllAdditionalParameters(
  sql: SqlStorage,
): Promise<[string, string][]> {
  const settings = await sql.setting.getMany([
    "applyAdditionalParamsToAll",
    "additionalParams",
  ]);
  if (!(settings.applyAdditionalParamsToAll ?? false)) return [];
  return [...(settings.additionalParams ?? [])];
}

async function readCustomModelAdditionalParameters(
  sql: SqlStorage,
  aiModel: string,
): Promise<[string, string][]> {
  const customModels = (await sql.setting.get("customModels")) ?? [];
  const found = customModels.find((model) => model.id === aiModel);
  const params = found?.params;
  if (!params) return [];
  return parseCustomModelParameterLines(params);
}

export async function getAdditionalParameters(
  aiModel?: string,
): Promise<[string, string][]> {
  if (!aiModel) return [];

  const sql = await getSqlStorage();
  if (aiModel === "reverse_proxy") {
    return await readSettingAdditionalParameters(sql);
  }
  if (aiModel.startsWith("xcustom:::")) {
    return await readCustomModelAdditionalParameters(sql, aiModel);
  }
  return await readApplyAllAdditionalParameters(sql);
}

function parseAdditionalParamLiteral(rawValue: string): JsonValue {
  if (
    (rawValue.startsWith('"') && rawValue.endsWith('"')) ||
    (rawValue.startsWith("'") && rawValue.endsWith("'"))
  ) {
    return rawValue.slice(1, -1);
  }
  if (rawValue === "true" || rawValue === "false") {
    return rawValue === "true";
  }
  if (rawValue === "null") return null;
  const num = Number(rawValue);
  return Number.isNaN(num) ? rawValue : num;
}

type AdditionalParamAction =
  | { kind: "header-set"; key: string; value: string }
  | { kind: "header-delete"; key: string }
  | { kind: "body-delete"; key: string }
  | { kind: "body-set"; key: string; value: JsonValue };

function resolveAdditionalParamAction(
  rawKey: string,
  rawValue: string,
): AdditionalParamAction | null {
  if (!rawKey || !rawValue) return null;

  const isHeader = rawKey.startsWith("header::");
  if (rawValue === "{{none}}") {
    return isHeader
      ? { kind: "header-delete", key: rawKey.slice("header::".length) }
      : { kind: "body-delete", key: rawKey };
  }

  if (isHeader) {
    return {
      kind: "header-set",
      key: rawKey.slice("header::".length),
      value: rawValue,
    };
  }

  if (rawValue.startsWith("json::")) {
    const parsed = parseAdditionalParamJsonValue(
      rawValue.slice("json::".length),
    );
    if (parsed === undefined) return null;
    return { kind: "body-set", key: rawKey, value: parsed };
  }

  return {
    kind: "body-set",
    key: rawKey,
    value: parseAdditionalParamLiteral(rawValue),
  };
}

export function applyAdditionalParameters<T extends object>(
  body: T,
  headers: Record<string, string>,
  additionalParams: [string, string][],
): T {
  let result = body;
  for (const [rawKey, rawValue] of additionalParams) {
    const action = resolveAdditionalParamAction(rawKey, rawValue);
    if (!action) continue;

    if (action.kind === "header-set") {
      headers[action.key] = action.value;
    } else if (action.kind === "header-delete") {
      delete headers[action.key];
    } else if (action.kind === "body-delete") {
      result = deleteObjectValue(result, action.key);
    } else {
      result = setObjectValue(result, action.key, action.value);
    }
  }
  return result;
}

type ParameterArg = {
  ignoreTopKIfZero?: boolean;
  modelId: string;
};

type ParameterContext = {
  modelMode: ModelModeExtended;
  arg: ParameterArg;
  reasoningDisabledEffort: "minimal" | "none";
  reasoningMinEffort: "low" | "medium";
  supportsXHighReasoning: boolean;
  supportsMaxReasoning: boolean;
};

type ParameterValue = number | string;

type SeparateNumberField =
  | "temperature"
  | "top_k"
  | "repetition_penalty"
  | "min_p"
  | "top_a"
  | "top_p"
  | "frequency_penalty"
  | "presence_penalty"
  | "reasoning_effort"
  | "thinking_tokens"
  | "verbosity";

const DIRECT_SEPARATE_FIELDS: Partial<
  Record<LLMParameter, SeparateNumberField>
> = {
  temperature: "temperature",
  top_k: "top_k",
  repetition_penalty: "repetition_penalty",
  min_p: "min_p",
  top_a: "top_a",
  top_p: "top_p",
  frequency_penalty: "frequency_penalty",
  presence_penalty: "presence_penalty",
  reasoning_effort: "reasoning_effort",
  thinking_tokens: "thinking_tokens",
  verbosity: "verbosity",
};

const PERCENT_SEPARATE_PARAMETERS = new Set<LLMParameter>([
  "temperature",
  "frequency_penalty",
  "presence_penalty",
]);

const DEFAULT_SEPARATE_PARAMETERS: PresetSettings["seperateParameters"] = {
  memory: {},
  emotion: {},
  translate: {},
  otherAx: {},
  overrides: {},
};

const PARAMETER_PRESET_KEYS = [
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
] as const;

async function readParameterPreset(sql: SqlStorage) {
  const active = await sql.preset.active.get();
  const targetId =
    active?.id ??
    (await sql.preset.list({ offset: 0, limit: 1 })).at(0)?.id ??
    null;
  if (!targetId) return null;
  const fields = await sql.preset.read(targetId, ...PARAMETER_PRESET_KEYS);
  return { ...fields, id: targetId };
}

function createParameterContext(
  parameters: LLMParameter[],
  modelMode: ModelModeExtended,
  arg: ParameterArg,
): ParameterContext {
  return {
    modelMode,
    arg,
    reasoningDisabledEffort: parameters.includes("reasoning_effort_none")
      ? "none"
      : "minimal",
    reasoningMinEffort: parameters.includes("reasoning_effort_min_medium")
      ? "medium"
      : "low",
    supportsXHighReasoning: parameters.includes("reasoning_effort_xhigh"),
    supportsMaxReasoning: parameters.includes("reasoning_effort_max"),
  };
}

function getEffort(effort: number, context: ParameterContext): string {
  switch (effort) {
    case -1: {
      return context.reasoningDisabledEffort;
    }
    case 0: {
      return context.reasoningMinEffort;
    }
    case 1: {
      return "medium";
    }
    case 2: {
      return "high";
    }
    case 3: {
      return context.supportsXHighReasoning ? "xhigh" : "high";
    }
    case 4: {
      if (context.supportsMaxReasoning) return "max";
      return context.supportsXHighReasoning ? "xhigh" : "high";
    }
    default: {
      return "medium";
    }
  }
}

function getVerbosity(verbosity: number) {
  return ["low", "medium", "high"][verbosity] ?? "medium";
}

function scalePercent(value: number | undefined): number {
  if (value === undefined || value === -1000) return -1000;
  return value / 100;
}

function selectSeparateParameters(
  seperateParameters: PresetSettings["seperateParameters"],
  context: ParameterContext,
  seperateParametersByModel: boolean,
): SeparateParameters {
  const modelMode = context.modelMode;
  let sepParams =
    modelMode === "model" || modelMode === "submodel"
      ? seperateParameters.otherAx
      : seperateParameters[modelMode];

  if (seperateParametersByModel) {
    const overrides = seperateParameters.overrides;
    const override = Object.hasOwn(overrides, context.arg.modelId)
      ? overrides[context.arg.modelId]
      : undefined;
    if (!override) {
      throw new Error(
        `No seperate parameters found for model ${context.arg.modelId} in model mode ${modelMode}. Please set parameters for this model`,
      );
    }
    sepParams = override;
  }
  if (modelMode === "submodel") {
    sepParams = seperateParameters.otherAx;
  }
  return sepParams;
}

function resolveSeparateParameterValue(
  parameter: LLMParameter,
  sepParams: SeparateParameters,
  context: ParameterContext,
): ParameterValue | undefined {
  const field = DIRECT_SEPARATE_FIELDS[parameter];
  if (!field) return undefined;
  const raw = sepParams[field];
  if (PERCENT_SEPARATE_PARAMETERS.has(parameter)) return scalePercent(raw);
  if (parameter === "reasoning_effort") {
    return getEffort(raw ?? 0, context);
  }
  if (parameter === "verbosity") {
    return getVerbosity(raw ?? 1);
  }
  return raw ?? -1000;
}

type DefaultParameterValues = {
  topK: number;
  temperature: number;
  frequencyPenalty: number;
  presencePenalty: number;
  reasonEffort: number;
  verbosity: number;
  topP: number;
  repetitionPenalty: number;
  minP: number;
  topA: number;
  thinkingTokens: number;
};

type DefaultResolver = (
  values: DefaultParameterValues,
  context: ParameterContext,
) => ParameterValue | undefined;

const DEFAULT_PARAMETER_RESOLVERS: Partial<
  Record<LLMParameter, DefaultResolver>
> = {
  temperature: (values) => scalePercent(values.temperature),
  top_k: (values) => values.topK,
  repetition_penalty: (values) => values.repetitionPenalty,
  min_p: (values) => values.minP,
  top_a: (values) => values.topA,
  top_p: (values) => values.topP,
  reasoning_effort: (values, context) =>
    getEffort(values.reasonEffort, context),
  verbosity: (values) => getVerbosity(values.verbosity),
  frequency_penalty: (values) => scalePercent(values.frequencyPenalty),
  presence_penalty: (values) => scalePercent(values.presencePenalty),
  thinking_tokens: (values) => values.thinkingTokens,
};

const EMPTY_DEFAULT_PARAMETER_VALUES: DefaultParameterValues = {
  topK: 0,
  temperature: 80,
  frequencyPenalty: 70,
  presencePenalty: 70,
  reasonEffort: 0,
  verbosity: 1,
  topP: 1,
  repetitionPenalty: -1000,
  minP: -1000,
  topA: -1000,
  thinkingTokens: -1000,
};

function createDefaultParameterValues(
  preset: Awaited<ReturnType<typeof readParameterPreset>>,
): DefaultParameterValues {
  if (!preset) return EMPTY_DEFAULT_PARAMETER_VALUES;
  return {
    topK: preset.top_k,
    temperature: preset.temperature,
    frequencyPenalty: preset.frequencyPenalty,
    presencePenalty: preset.PresensePenalty,
    reasonEffort: preset.reasonEffort,
    verbosity: preset.verbosity,
    topP: preset.top_p,
    repetitionPenalty: preset.repetition_penalty ?? -1000,
    minP: preset.min_p ?? -1000,
    topA: preset.top_a ?? -1000,
    thinkingTokens: preset.thinkingTokens ?? -1000,
  };
}

type ApplyResolvedOptions = {
  rename: Partial<Record<LLMParameter, string>>;
  skipTopK: boolean;
  skipInvalid: boolean;
  resolve: (parameter: LLMParameter) => ParameterValue | undefined;
};

function shouldSkipParameter(
  parameter: LLMParameter,
  skipTopK: boolean,
): boolean {
  if (isReasoningCapabilityParameter(parameter)) return true;
  return parameter === "top_k" && skipTopK;
}

function isInvalidParameterValue(
  value: ParameterValue | undefined,
  skipInvalid: boolean,
): boolean {
  if (value === undefined || value === -1000) return true;
  if (!skipInvalid) return false;
  return typeof value === "number" && Number.isNaN(value);
}

function applyResolvedParameters<T extends object>(
  data: T,
  parameters: LLMParameter[],
  options: ApplyResolvedOptions,
): T {
  let result = data;
  for (const parameter of parameters) {
    if (shouldSkipParameter(parameter, options.skipTopK)) continue;

    const value = options.resolve(parameter);
    if (isInvalidParameterValue(value, options.skipInvalid)) continue;
    if (value === undefined) continue;
    result = setObjectValue(
      result,
      options.rename[parameter] ?? parameter,
      value,
    );
  }
  return result;
}

function createSeparateApplyOptions(
  rename: Partial<Record<LLMParameter, string>>,
  sepParams: SeparateParameters,
  context: ParameterContext,
  arg: ParameterArg,
): ApplyResolvedOptions {
  return {
    rename,
    skipTopK: Boolean(arg.ignoreTopKIfZero && sepParams.top_k === 0),
    skipInvalid: true,
    resolve: (parameter) =>
      resolveSeparateParameterValue(parameter, sepParams, context),
  };
}

function createDefaultApplyOptions(
  rename: Partial<Record<LLMParameter, string>>,
  values: DefaultParameterValues,
  context: ParameterContext,
  arg: ParameterArg,
): ApplyResolvedOptions {
  return {
    rename,
    skipTopK: Boolean(arg.ignoreTopKIfZero && values.topK === 0),
    skipInvalid: false,
    resolve: (parameter) =>
      DEFAULT_PARAMETER_RESOLVERS[parameter]?.(values, context),
  };
}

export async function applyParameters<T extends object>(
  data: T,
  parameters: LLMParameter[],
  rename: Partial<Record<LLMParameter, string>>,
  ...modeAndArg: [modelMode: ModelModeExtended, arg: ParameterArg]
): Promise<T> {
  const [modelMode, arg] = modeAndArg;
  const sql = await getSqlStorage();
  const [preset, settingValue] = await Promise.all([
    readParameterPreset(sql),
    sql.setting.get("seperateParametersByModel"),
  ]);
  const seperateParametersByModel = settingValue ?? false;
  const context = createParameterContext(parameters, modelMode, arg);
  const useSeparate =
    Boolean(preset?.seperateParametersEnabled) &&
    (modelMode !== "model" || seperateParametersByModel);

  if (useSeparate) {
    const sepParams = selectSeparateParameters(
      preset?.seperateParameters ?? DEFAULT_SEPARATE_PARAMETERS,
      context,
      seperateParametersByModel,
    );
    return applyResolvedParameters(
      data,
      parameters,
      createSeparateApplyOptions(rename, sepParams, context, arg),
    );
  }

  const values = createDefaultParameterValues(preset);
  return applyResolvedParameters(
    data,
    parameters,
    createDefaultApplyOptions(rename, values, context, arg),
  );
}
