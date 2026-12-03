import { activePreset } from "src/ts/storage/sql/presetStorage.svelte";
import { appSettings } from "src/ts/storage/sql/settingsStorage.svelte";
import { prepareProviderExecutionContext } from "@risuai/chat-core/providerContext.ts";
import { getModelInfo } from "../../model/modellist";

import type { requestDataArgument } from "./requestContracts";
import {
  getProviderModeOverride,
  resolveProviderRoleModel,
  resolveProviderRoleModelForMode,
} from "./providerRoleSettings";
import type { ModelModeExtended } from "./shared";

export function prepareBrowserProviderContext(
  arg: requestDataArgument,
  model: ModelModeExtended,
) {
  const db = appSettings;
  const modeOverride = getProviderModeOverride(
    activePreset.seperateModelsForAxModels,
    activePreset.providerModelOverrides,
    model,
  );

  return {
    prepared: prepareProviderExecutionContext(
      { ...arg, mode: model },
      {
        primaryModel: activePreset.aiModel,
        subModel: activePreset.subModel,
        separateModelsForAxModels: activePreset.seperateModelsForAxModels,
        separateModels: activePreset.seperateModels,
        maxResponseTokens: activePreset.maxResponse,
        temperaturePercent: activePreset.temperature,
        useStreaming: db.useStreaming,
        genTime: db.genTime,
        extractJson: activePreset.extractJson,
        reverseProxy: {
          requestModel: resolveProviderRoleModelForMode(
            activePreset.customProxyRequestModel,
            activePreset.customProxySubRequestModel,
            model,
            modeOverride?.customProxyRequestModel,
          ),
          format: activePreset.customAPIFormat,
          url: activePreset.forceReplaceUrl,
          key: activePreset.proxyKey,
        },
        customModels: db.customModels,
      },
      getModelInfo,
    ),
    messageFormatting: {
      systemContentReplacement: activePreset.systemContentReplacement,
      systemRoleReplacement: activePreset.systemRoleReplacement,
    },
  };
}
