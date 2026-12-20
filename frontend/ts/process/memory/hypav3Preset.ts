import type {
  HypaV3Preset,
  HypaV3Settings,
} from "../../../../shared/protocol/domain/hypav3Preset.ts";

export function createHypaV3Preset(
  name = "New Preset",
  existingSettings: Partial<HypaV3Settings> = {},
): HypaV3Preset {
  const settings: HypaV3Settings = {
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

  if (
    existingSettings &&
    typeof existingSettings === "object" &&
    !Array.isArray(existingSettings)
  ) {
    for (const key of Object.keys(existingSettings) as (keyof HypaV3Settings)[]) {
      const value = existingSettings[key];
      const settingKey = key;
      if (
        settingKey in settings &&
        typeof value === typeof settings[settingKey]
      ) {
        Object.assign(settings, { [settingKey]: value });
      }
    }
  }

  return { name, settings };
}
