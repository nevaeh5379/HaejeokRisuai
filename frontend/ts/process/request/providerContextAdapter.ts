import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { prepareProviderExecutionContext } from "@risuai/chat-core/providerContext.ts";
import { getModelInfo, LLMFormat } from "../../model/modellist";

import type { requestDataArgument } from "./requestContracts";
import {
  getProviderModeOverride,
  resolveProviderRoleModelForMode,
} from "./providerRoleSettings";
import type { ModelModeExtended } from "./shared";

export async function prepareBrowserProviderContext(
  arg: requestDataArgument,
  model: ModelModeExtended,
) {
  const sql = await getSqlStorage();
  const activePreset = await sql.preset.active.get();
  const presetId =
    activePreset?.id ??
    (await sql.preset.list({ offset: 0, limit: 1 }))[0]?.id ??
    null;
  const presetKeys = [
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
  ] as const;
  const [settings, preset] = await Promise.all([
    sql.setting.getMany(["useStreaming", "genTime", "customModels"]),
    presetId
      ? sql.preset.read(presetId, ...presetKeys)
      : Promise.resolve(null),
  ]);
  const separateModelsForAxModels =
    preset?.seperateModelsForAxModels ?? false;
  const modeOverride = getProviderModeOverride(
    separateModelsForAxModels,
    preset?.providerModelOverrides,
    model,
  );
  const customProxyRequestModel = preset?.customProxyRequestModel ?? "";
  const customProxySubRequestModel =
    preset?.customProxySubRequestModel ?? customProxyRequestModel;

  return {
    prepared: prepareProviderExecutionContext(
      { ...arg, mode: model },
      {
        primaryModel: preset?.aiModel ?? "gemini-3-flash-preview",
        subModel: preset?.subModel ?? "gemini-3-flash-preview",
        separateModelsForAxModels,
        separateModels: preset?.seperateModels ?? {
          memory: "",
          emotion: "",
          translate: "",
          otherAx: "",
        },
        maxResponseTokens: preset?.maxResponse ?? 300,
        temperaturePercent: preset?.temperature ?? 80,
        useStreaming: settings.useStreaming ?? false,
        genTime: settings.genTime ?? 1,
        extractJson: preset?.extractJson ?? "",
        reverseProxy: {
          requestModel: resolveProviderRoleModelForMode(
            customProxyRequestModel,
            customProxySubRequestModel,
            model,
            modeOverride?.customProxyRequestModel,
          ),
          format: preset?.customAPIFormat ?? LLMFormat.OpenAICompatible,
          url: preset?.forceReplaceUrl ?? "",
          key: preset?.proxyKey ?? "",
        },
        customModels: settings.customModels ?? [],
      },
      getModelInfo,
    ),
    messageFormatting: {
      systemContentReplacement: preset?.systemContentReplacement ?? "",
      systemRoleReplacement: preset?.systemRoleReplacement ?? "user",
    },
  };
}
