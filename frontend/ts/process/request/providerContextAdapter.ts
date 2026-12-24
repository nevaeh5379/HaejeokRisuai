import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { prepareProviderExecutionContext } from "@risuai/chat-core/providerContext.ts";
import { getModelInfo, LLMFormat } from "../../model/modellist";

import type { requestDataArgument } from "./requestContracts";
import {
  getProviderModeOverride,
  resolveProviderRoleModelForMode,
} from "./providerRoleSettings";
import type { ModelModeExtended } from "./shared";

const PROVIDER_PRESET_KEYS = [
  "seperateModelsForAxModels",
  "providerModelOverrides",
  "aiModel",
  "subModel",
  "seperateModels",
  "maxResponse",
  "temperature",
  "extractJson",
  "customProxyRequestModel",
  "customProxySubRequestModel",
  "customAPIFormat",
  "forceReplaceUrl",
  "proxyKey",
  "systemContentReplacement",
  "systemRoleReplacement",
  "enableCustomFlags",
  "customFlags",
] as const;

const PROVIDER_SETTING_KEYS = [
  "useStreaming",
  "genTime",
  "customModels",
] as const;

type SqlStorage = Awaited<ReturnType<typeof getSqlStorage>>;

async function readActivePresetId(sql: SqlStorage): Promise<string | null> {
  const activePreset = await sql.preset.active.get();
  return (
    activePreset?.id ??
    (await sql.preset.list({ offset: 0, limit: 1 })).at(0)?.id ??
    null
  );
}

async function readProviderContextData(sql: SqlStorage) {
  const presetId = await readActivePresetId(sql);
  return await Promise.all([
    sql.setting.getMany([...PROVIDER_SETTING_KEYS]),
    presetId
      ? sql.preset.read(presetId, ...PROVIDER_PRESET_KEYS)
      : Promise.resolve(null),
  ]);
}

type ProviderPreset = Awaited<
  ReturnType<typeof readProviderContextData>
>[1];
type ProviderSettings = Awaited<
  ReturnType<typeof readProviderContextData>
>[0];

function resolveModels(preset: ProviderPreset) {
  return {
    primaryModel: preset?.aiModel ?? "gemini-3-flash-preview",
    subModel: preset?.subModel ?? "gemini-3-flash-preview",
  };
}

function resolveSeparateModels(preset: ProviderPreset) {
  return {
    separateModelsForAxModels: preset?.seperateModelsForAxModels ?? false,
    separateModels: preset?.seperateModels ?? {
      memory: "",
      emotion: "",
      translate: "",
      otherAx: "",
    },
  };
}

function resolveProxyModels(
  preset: ProviderPreset,
  model: ModelModeExtended,
  separateModelsForAxModels: boolean,
) {
  const modeOverride = getProviderModeOverride(
    separateModelsForAxModels,
    preset?.providerModelOverrides,
    model,
  );
  const customProxyRequestModel = preset?.customProxyRequestModel ?? "";
  return {
    customProxyRequestModel,
    customProxySubRequestModel:
      preset?.customProxySubRequestModel ?? customProxyRequestModel,
    modeOverride,
  };
}

function buildReverseProxyConfig(
  preset: ProviderPreset,
  model: ModelModeExtended,
  separateModelsForAxModels: boolean,
) {
  const proxyModels = resolveProxyModels(
    preset,
    model,
    separateModelsForAxModels,
  );
  return {
    requestModel: resolveProviderRoleModelForMode(
      proxyModels.customProxyRequestModel,
      proxyModels.customProxySubRequestModel,
      model,
      proxyModels.modeOverride?.customProxyRequestModel,
    ),
    format: preset?.customAPIFormat ?? LLMFormat.OpenAICompatible,
    url: preset?.forceReplaceUrl ?? "",
    key: preset?.proxyKey ?? "",
  };
}

function resolvePresetExecutionOptions(preset: ProviderPreset) {
  return {
    maxResponseTokens: preset?.maxResponse ?? 300,
    temperaturePercent: preset?.temperature ?? 80,
    extractJson: preset?.extractJson ?? "",
  };
}

function resolveSettingExecutionOptions(settings: ProviderSettings) {
  return {
    useStreaming: settings.useStreaming ?? false,
    genTime: settings.genTime ?? 1,
  };
}

function buildMessageFormatting(preset: ProviderPreset) {
  return {
    systemContentReplacement: preset?.systemContentReplacement ?? "",
    systemRoleReplacement: preset?.systemRoleReplacement ?? "user",
  };
}

function buildExecutionContextOptions(
  preset: ProviderPreset,
  settings: ProviderSettings,
  model: ModelModeExtended,
) {
  const separate = resolveSeparateModels(preset);
  return {
    ...resolveModels(preset),
    ...separate,
    ...resolvePresetExecutionOptions(preset),
    ...resolveSettingExecutionOptions(settings),
    reverseProxy: buildReverseProxyConfig(
      preset,
      model,
      separate.separateModelsForAxModels,
    ),
    customModels: settings.customModels ?? [],
  };
}

export async function prepareBrowserProviderContext(
  arg: requestDataArgument,
  model: ModelModeExtended,
) {
  const sql = await getSqlStorage();
  const [settings, preset] = await readProviderContextData(sql);

  return {
    prepared: prepareProviderExecutionContext(
      { ...arg, mode: model },
      buildExecutionContextOptions(preset, settings, model),
      (id) =>
        getModelInfo(id, {
          customModels: settings.customModels,
          preset,
        }),
    ),
    messageFormatting: buildMessageFormatting(preset),
  };
}
