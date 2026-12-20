export type ProviderModelMode =
  "model" | "submodel" | "memory" | "emotion" | "otherAx" | "translate";

export interface ProviderModelDescriptor {
  id: string;
  internalID?: string;
  format: number;
}

export interface ProviderRequestContextInput {
  mode: ProviderModelMode;
  staticModel?: string;
  maxTokens?: number;
  temperature?: number;
  forceStreaming?: boolean;
  useStreaming?: boolean;
  continue?: boolean;
  biasString?: [string, number][];
  noMultiGen?: boolean;
  extractJson?: string;
  blockPlugins?: boolean;
}

export interface ProviderExecutionSettings {
  primaryModel: string;
  subModel: string;
  separateModelsForAxModels: boolean;
  separateModels?: Partial<Record<ProviderModelMode, string>>;
  maxResponseTokens: number;
  temperaturePercent: number;
  useStreaming: boolean;
  genTime: number;
  extractJson?: string;
  reverseProxy?: {
    requestModel?: string;
    format?: number;
    url?: string;
    key?: string;
  };
  customModels?: Array<{
    id: string;
    url?: string;
    key?: string;
  }>;
}

export interface PreparedProviderExecutionContext<
  TModel extends ProviderModelDescriptor,
> {
  aiModel: string;
  modelInfo: TModel;
  maxTokens: number;
  temperature: number;
  useStreaming: boolean;
  continue: boolean;
  biasString: [string, number][];
  multiGen: boolean;
  extractJson?: string;
  customURL?: string;
  key?: string;
  pluginBlocked: boolean;
}

function resolveRequestModel(
  request: ProviderRequestContextInput,
  settings: ProviderExecutionSettings,
): string {
  let aiModel =
    request.staticModel ||
    (request.mode === "model" ? settings.primaryModel : settings.subModel);
  if (settings.separateModelsForAxModels && !request.staticModel) {
    const separateModel = settings.separateModels?.[request.mode];
    if (separateModel) aiModel = separateModel;
  }
  return aiModel;
}

function resolveReverseProxyOverrides(
  modelInfo: ProviderModelDescriptor,
  settings: ProviderExecutionSettings,
): { customURL?: string; key?: string } {
  modelInfo.internalID = settings.reverseProxy?.requestModel || "";
  modelInfo.format = settings.reverseProxy?.format ?? modelInfo.format;
  return {
    customURL: settings.reverseProxy?.url,
    key: settings.reverseProxy?.key,
  };
}

function resolveCustomModelOverrides(
  aiModel: string,
  settings: ProviderExecutionSettings,
): { customURL?: string; key?: string } {
  const customModel = settings.customModels?.find(
    (item) => item.id === aiModel,
  );
  return { customURL: customModel?.url, key: customModel?.key };
}

function allowsMultiGeneration(
  request: ProviderRequestContextInput,
  aiModel: string,
  settings: ProviderExecutionSettings,
): boolean {
  return (
    settings.genTime > 1 &&
    aiModel.startsWith("gpt") &&
    !request.continue &&
    !request.noMultiGen
  );
}

function resolveUseStreaming(
  request: ProviderRequestContextInput,
  settings: ProviderExecutionSettings,
): boolean {
  return request.forceStreaming
    ? true
    : Boolean(settings.useStreaming && request.useStreaming);
}

function prepareProviderExecutionContext<
  TModel extends ProviderModelDescriptor,
>(
  request: ProviderRequestContextInput,
  settings: ProviderExecutionSettings,
  resolveModelInfo: (id: string) => TModel,
): PreparedProviderExecutionContext<TModel> {
  const aiModel = resolveRequestModel(request, settings);
  const modelInfo: TModel = { ...resolveModelInfo(aiModel) };
  let customURL: string | undefined;
  let key: string | undefined;

  if (aiModel === "reverse_proxy") {
    const overrides = resolveReverseProxyOverrides(modelInfo, settings);
    customURL = overrides.customURL;
    key = overrides.key;
  } else if (aiModel.startsWith("xcustom:::")) {
    const overrides = resolveCustomModelOverrides(aiModel, settings);
    customURL = overrides.customURL;
    key = overrides.key;
  }

  return {
    aiModel,
    modelInfo,
    maxTokens: request.maxTokens ?? settings.maxResponseTokens,
    temperature: request.temperature ?? settings.temperaturePercent / 100,
    useStreaming: resolveUseStreaming(request, settings),
    continue: request.continue ?? false,
    biasString: request.biasString ?? [],
    multiGen: allowsMultiGeneration(request, aiModel, settings),
    extractJson: request.extractJson ?? settings.extractJson,
    customURL,
    key,
    pluginBlocked: Boolean(
      request.blockPlugins && modelInfo.id.startsWith("pluginmodel:::"),
    ),
  };
}

export { resolveRequestModel, prepareProviderExecutionContext };
