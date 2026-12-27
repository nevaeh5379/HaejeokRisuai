import type {
  HypaV3Preset,
  HypaV3Settings,
} from "../../../../shared/protocol/domain/hypav3Preset.ts";

const DEFAULT_SETTINGS: HypaV3Settings = {
  summarizationPrompt: "",
  reSummarizationPrompt: "",
  memoryTokensRatio: 0.2,
  extraSummarizationRatio: 0,
  maxChatsPerSummary: 6,
  recentMemoryRatio: 0.4,
  similarMemoryRatio: 0.4,
  enableSimilarityCorrection: false,
  preserveOrphanedMemory: false,
  processRegexScript: false,
  doNotSummarizeUserMessage: false,
  summaryChunkSeparator: "\\n\\n",
  useExperimentalImpl: false,
  summarizationRequestsPerMinute: 20,
  summarizationMaxConcurrent: 1,
  embeddingRequestsPerMinute: 100,
  embeddingMaxConcurrent: 1,
  alwaysToggleOn: false,
  queryChatCount: 3,
};

/**
 * Applies string-valued preset overrides whose runtime type matches.
 * 런타임 타입이 일치하는 문자열형 프리셋 재정의값만 적용함.
 */
function applyStringOverrides(
  settings: HypaV3Settings,
  existingSettings: Partial<HypaV3Settings>,
): void {
  const summarizationPrompt = existingSettings.summarizationPrompt;
  if (typeof summarizationPrompt === "string") {
    settings.summarizationPrompt = summarizationPrompt;
  }
  const reSummarizationPrompt = existingSettings.reSummarizationPrompt;
  if (typeof reSummarizationPrompt === "string") {
    settings.reSummarizationPrompt = reSummarizationPrompt;
  }
  const summaryChunkSeparator = existingSettings.summaryChunkSeparator;
  if (typeof summaryChunkSeparator === "string") {
    settings.summaryChunkSeparator = summaryChunkSeparator;
  }
}

/**
 * Applies the first half of numeric preset overrides whose runtime type matches.
 * 런타임 타입이 일치하는 숫자형 프리셋 재정의값의 앞부분만 적용함.
 */
function applyNumericOverridesA(
  settings: HypaV3Settings,
  existingSettings: Partial<HypaV3Settings>,
): void {
  const memoryTokensRatio = existingSettings.memoryTokensRatio;
  if (typeof memoryTokensRatio === "number") {
    settings.memoryTokensRatio = memoryTokensRatio;
  }
  const extraSummarizationRatio = existingSettings.extraSummarizationRatio;
  if (typeof extraSummarizationRatio === "number") {
    settings.extraSummarizationRatio = extraSummarizationRatio;
  }
  const maxChatsPerSummary = existingSettings.maxChatsPerSummary;
  if (typeof maxChatsPerSummary === "number") {
    settings.maxChatsPerSummary = maxChatsPerSummary;
  }
  const recentMemoryRatio = existingSettings.recentMemoryRatio;
  if (typeof recentMemoryRatio === "number") {
    settings.recentMemoryRatio = recentMemoryRatio;
  }
  const similarMemoryRatio = existingSettings.similarMemoryRatio;
  if (typeof similarMemoryRatio === "number") {
    settings.similarMemoryRatio = similarMemoryRatio;
  }
}

/**
 * Applies the second half of numeric preset overrides whose runtime type matches.
 * 런타임 타입이 일치하는 숫자형 프리셋 재정의값의 뒷부분만 적용함.
 */
function applyNumericOverridesB(
  settings: HypaV3Settings,
  existingSettings: Partial<HypaV3Settings>,
): void {
  const summarizationRequestsPerMinute = existingSettings.summarizationRequestsPerMinute;
  if (typeof summarizationRequestsPerMinute === "number") {
    settings.summarizationRequestsPerMinute = summarizationRequestsPerMinute;
  }
  const summarizationMaxConcurrent = existingSettings.summarizationMaxConcurrent;
  if (typeof summarizationMaxConcurrent === "number") {
    settings.summarizationMaxConcurrent = summarizationMaxConcurrent;
  }
  const embeddingRequestsPerMinute = existingSettings.embeddingRequestsPerMinute;
  if (typeof embeddingRequestsPerMinute === "number") {
    settings.embeddingRequestsPerMinute = embeddingRequestsPerMinute;
  }
  const embeddingMaxConcurrent = existingSettings.embeddingMaxConcurrent;
  if (typeof embeddingMaxConcurrent === "number") {
    settings.embeddingMaxConcurrent = embeddingMaxConcurrent;
  }
  const queryChatCount = existingSettings.queryChatCount;
  if (typeof queryChatCount === "number") {
    settings.queryChatCount = queryChatCount;
  }
}

/**
 * Applies boolean-valued preset overrides whose runtime type matches.
 * 런타임 타입이 일치하는 불리언형 프리셋 재정의값만 적용함.
 */
function applyBooleanOverrides(
  settings: HypaV3Settings,
  existingSettings: Partial<HypaV3Settings>,
): void {
  const enableSimilarityCorrection = existingSettings.enableSimilarityCorrection;
  if (typeof enableSimilarityCorrection === "boolean") {
    settings.enableSimilarityCorrection = enableSimilarityCorrection;
  }
  const preserveOrphanedMemory = existingSettings.preserveOrphanedMemory;
  if (typeof preserveOrphanedMemory === "boolean") {
    settings.preserveOrphanedMemory = preserveOrphanedMemory;
  }
  const processRegexScript = existingSettings.processRegexScript;
  if (typeof processRegexScript === "boolean") {
    settings.processRegexScript = processRegexScript;
  }
  const doNotSummarizeUserMessage = existingSettings.doNotSummarizeUserMessage;
  if (typeof doNotSummarizeUserMessage === "boolean") {
    settings.doNotSummarizeUserMessage = doNotSummarizeUserMessage;
  }
  const useExperimentalImpl = existingSettings.useExperimentalImpl;
  if (typeof useExperimentalImpl === "boolean") {
    settings.useExperimentalImpl = useExperimentalImpl;
  }
  const alwaysToggleOn = existingSettings.alwaysToggleOn;
  if (typeof alwaysToggleOn === "boolean") {
    settings.alwaysToggleOn = alwaysToggleOn;
  }
}

/**
 * Applies each override whose runtime type matches the default value's type,
 * mirroring the legacy Object.assign-based merge without dynamic key writes.
 * 각 재정의값의 런타임 타입이 기본값의 타입과 일치할 때만 적용하며,
 * 동적 키 쓰기를 쓰지 않는 기존의 Object.assign 기반 병합을 그대로 따름.
 */
function applyMatchingOverrides(
  settings: HypaV3Settings,
  existingSettings: Partial<HypaV3Settings>,
): void {
  applyStringOverrides(settings, existingSettings);
  applyNumericOverridesA(settings, existingSettings);
  applyNumericOverridesB(settings, existingSettings);
  applyBooleanOverrides(settings, existingSettings);
}

export function normalizeMemoryRatios(settings: HypaV3Settings) {
  const recentMemoryRatio = Math.max(0, Math.min(1, settings.recentMemoryRatio));
  const similar = Math.max(0, settings.similarMemoryRatio);
  const similarMemoryRatio = recentMemoryRatio + similar > 1 ? 1 - recentMemoryRatio : similar;
  if (recentMemoryRatio === settings.recentMemoryRatio && similarMemoryRatio === settings.similarMemoryRatio) {
    return settings;
  }
  return { ...settings, recentMemoryRatio, similarMemoryRatio };
}

export function createHypaV3Preset(
  name = "New Preset",
  existingSettings: Partial<HypaV3Settings> = {},
): HypaV3Preset {
  const settings: HypaV3Settings = { ...DEFAULT_SETTINGS };
  applyMatchingOverrides(settings, existingSettings);

  return { name, settings: normalizeMemoryRatios(settings) };
}