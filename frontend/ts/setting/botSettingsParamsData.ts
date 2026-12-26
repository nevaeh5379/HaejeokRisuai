/**
 * Bot Settings - Parameters Tab Data
 *
 * Data-driven definition for BotSettings Parameters tab (submenu === 1).
 * Contains standard parameter settings like context size, temperature, etc.
 */

import type { SettingItem } from "./types";
import { LLMFlags, resolveClaudeThinkingType } from "../model/types";

/**
 * Basic parameter settings that are always visible
 */
export const basicParameterItems: SettingItem[] = [
  {
    id: "params.maxContext",
    type: "number",
    labelKey: "maxContextSize",
    bindKey: "maxContext",
    options: { min: 0 },
    keywords: ["context", "size", "token", "limit"],
  },
  {
    id: "params.maxResponse",
    type: "number",
    labelKey: "maxResponseSize",
    bindKey: "maxResponse",
    options: { min: 0, max: 2048 },
    keywords: ["response", "size", "output", "length"],
  },
];

/**
 * Seed setting - only for certain models
 */
export const seedSetting: SettingItem = {
  id: "params.seed",
  type: "number",
  labelKey: "seed",
  bindKey: "generationSeed",
  condition: (ctx) =>
    ctx.preset.aiModel.startsWith("gpt") ||
    ctx.preset.aiModel === "reverse_proxy" ||
    ctx.preset.aiModel === "openrouter",
  keywords: ["seed", "random", "deterministic"],
};

/**
 * Temperature and common sampling parameters
 */
export const samplingParameterItems: SettingItem[] = [
  {
    id: "params.temperature",
    type: "slider",
    labelKey: "temperature",
    helpKey: "tempature",
    bindKey: "temperature",
    condition: (ctx) => ctx.modelInfo.parameters.includes("temperature"),
    options: {
      min: 0,
      max: 200,
      multiple: 0.01,
      fixed: 2,
      disableable: true,
    },
    keywords: ["temperature", "creativity", "randomness"],
  },
];

/**
 * OpenAI-style penalty parameters
 * These are conditionally shown based on modelInfo.parameters
 */
export const penaltyParameterItems: SettingItem[] = [
  {
    id: "params.frequencyPenalty",
    type: "slider",
    labelKey: "frequencyPenalty",
    bindKey: "frequencyPenalty",
    condition: (ctx) => ctx.modelInfo.parameters.includes("frequency_penalty"),
    options: {
      min: 0,
      max: 200,
      multiple: 0.01,
      fixed: 2,
      disableable: true,
    },
    keywords: ["frequency", "penalty", "repetition"],
  },
  {
    id: "params.presencePenalty",
    type: "slider",
    labelKey: "presensePenalty",
    bindKey: "PresensePenalty",
    condition: (ctx) => ctx.modelInfo.parameters.includes("presence_penalty"),
    options: {
      min: 0,
      max: 200,
      multiple: 0.01,
      fixed: 2,
      disableable: true,
    },
    keywords: ["presence", "penalty"],
  },
  {
    id: "params.topP",
    type: "slider",
    fallbackLabel: "Top P",
    bindKey: "top_p",
    condition: (ctx) => ctx.modelInfo.parameters.includes("top_p"),
    options: {
      min: 0,
      max: 1,
      step: 0.01,
      fixed: 2,
      disableable: true,
    },
    keywords: ["top", "p", "nucleus", "sampling"],
  },
];

/**
 * Model-specific parameters that depend on modelInfo.parameters
 */
export const modelSpecificParameterItems: SettingItem[] = [
  {
    id: "params.thinkingType",
    type: "segmented",
    labelKey: "thinkingType",
    bindKey: "thinkingType",
    condition: (ctx) =>
      ctx.modelInfo.flags.includes(LLMFlags.claudeThinking) ||
      ctx.modelInfo.flags.includes(LLMFlags.claudeAdaptiveThinking),
    options: {
      segmentOptions: [
        { value: "off", label: "Off" },
        {
          value: "budget",
          label: "Budget (Manual Tokens)",
          condition: (ctx) =>
            ctx.modelInfo.flags.includes(LLMFlags.claudeThinking),
        },
        {
          value: "adaptive",
          label: "Adaptive",
          condition: (ctx) =>
            ctx.modelInfo.flags.includes(LLMFlags.claudeAdaptiveThinking),
        },
      ],
    },
    keywords: ["thinking", "type", "mode", "adaptive", "budget"],
  },
  {
    id: "params.deepseekThinkingType",
    type: "segmented",
    fallbackLabel: "Thinking Mode",
    bindKey: "deepseekThinkingType",
    condition: (ctx) =>
      ctx.modelInfo.flags.includes(LLMFlags.deepSeekThinkingToggle),
    options: {
      segmentOptions: [
        { value: "off", label: "Off" },
        { value: "enabled", label: "Enabled" },
      ],
    },
    keywords: ["thinking", "type", "mode", "deepseek", "reasoning"],
  },
  {
    id: "params.thinkingTokens",
    type: "slider",
    labelKey: "thinkingTokens",
    bindKey: "thinkingTokens",
    condition: (ctx) =>
      ctx.modelInfo.parameters.includes("thinking_tokens") &&
      resolveClaudeThinkingType(
        ctx.modelInfo.flags,
        ctx.preset.thinkingType,
      ) === "budget",
    options: {
      min: -1,
      max: 64000,
      step: 200,
      disableable: true,
    },
    keywords: ["thinking", "tokens", "reasoning"],
  },
  {
    id: "params.adaptiveThinkingEffort",
    type: "segmented",
    labelKey: "adaptiveThinkingEffort",
    bindKey: "adaptiveThinkingEffort",
    condition: (ctx) =>
      ctx.modelInfo.flags.includes(LLMFlags.claudeAdaptiveThinking) &&
      resolveClaudeThinkingType(
        ctx.modelInfo.flags,
        ctx.preset.thinkingType,
      ) === "adaptive",
    options: {
      segmentOptions: [
        { value: "low", label: "Low" },
        { value: "medium", label: "Medium" },
        { value: "high", label: "High" },
        {
          value: "xhigh",
          label: "XHigh",
          condition: (ctx) =>
            ctx.modelInfo.flags.includes(LLMFlags.claudeXHighEffort),
        },
        { value: "max", label: "Max" },
      ],
    },
    keywords: ["adaptive", "thinking", "effort"],
  },
  {
    id: "params.deepseekReasoningEffort",
    type: "segmented",
    fallbackLabel: "Reasoning Effort",
    bindKey: "deepseekReasoningEffort",
    condition: (ctx) =>
      ctx.modelInfo.flags.includes(LLMFlags.deepSeekThinkingToggle) &&
      ctx.preset.deepseekThinkingType === "enabled",
    options: {
      segmentOptions: [
        { value: "low", label: "Low" },
        { value: "high", label: "High" },
        { value: "max", label: "Max" },
      ],
    },
    keywords: ["deepseek", "reasoning", "effort"],
  },
  {
    id: "params.topK",
    type: "slider",
    fallbackLabel: "Top K",
    bindKey: "top_k",
    condition: (ctx) => ctx.modelInfo.parameters.includes("top_k"),
    options: {
      min: 0,
      max: 100,
      step: 1,
      disableable: true,
    },
    keywords: ["top", "k", "sampling"],
  },
  {
    id: "params.minP",
    type: "slider",
    fallbackLabel: "Min P",
    bindKey: "min_p",
    condition: (ctx) => ctx.modelInfo.parameters.includes("min_p"),
    options: {
      min: 0,
      max: 1,
      step: 0.01,
      fixed: 2,
      disableable: true,
    },
    keywords: ["min", "p", "sampling"],
  },
  {
    id: "params.topA",
    type: "slider",
    fallbackLabel: "Top A",
    bindKey: "top_a",
    condition: (ctx) => ctx.modelInfo.parameters.includes("top_a"),
    options: {
      min: 0,
      max: 1,
      step: 0.01,
      fixed: 2,
      disableable: true,
    },
    keywords: ["top", "a", "sampling"],
  },
  {
    id: "params.repetitionPenalty",
    type: "slider",
    fallbackLabel: "Repetition penalty",
    bindKey: "repetition_penalty",
    condition: (ctx) => ctx.modelInfo.parameters.includes("repetition_penalty"),
    options: {
      min: 0,
      max: 2,
      step: 0.01,
      fixed: 2,
      disableable: true,
    },
    keywords: ["repetition", "penalty"],
  },
  {
    id: "params.reasoningEffort",
    type: "segmented",
    fallbackLabel: "Reasoning Effort",
    bindKey: "reasonEffort",
    condition: (ctx) =>
      ctx.modelInfo.parameters.includes("reasoning_effort") ||
      ctx.modelInfo.parameters.includes("reasoning_effort_min_medium") ||
      ctx.modelInfo.parameters.includes("reasoning_effort_none") ||
      ctx.modelInfo.parameters.includes("reasoning_effort_xhigh") ||
      ctx.modelInfo.parameters.includes("reasoning_effort_max"),
    options: {
      segmentOptions: [
        {
          value: -1,
          label: "Minimal",
          condition: (ctx) =>
            !ctx.modelInfo.parameters.includes("reasoning_effort_none") &&
            !ctx.modelInfo.parameters.includes("reasoning_effort_min_medium"),
        },
        {
          value: -1,
          label: "None",
          condition: (ctx) =>
            ctx.modelInfo.parameters.includes("reasoning_effort_none"),
        },
        {
          value: 0,
          label: "Low",
          condition: (ctx) =>
            !ctx.modelInfo.parameters.includes("reasoning_effort_min_medium"),
        },
        { value: 1, label: "Medium" },
        { value: 2, label: "High" },
        {
          value: 3,
          label: "XHigh",
          condition: (ctx) =>
            ctx.modelInfo.parameters.includes("reasoning_effort_xhigh"),
        },
        {
          value: 4,
          label: "Max",
          condition: (ctx) =>
            ctx.modelInfo.parameters.includes("reasoning_effort_max"),
        },
      ],
    },
    keywords: ["reasoning", "effort", "xhigh", "max"],
  },
  {
    id: "params.verbosity",
    type: "segmented",
    fallbackLabel: "Verbosity",
    bindKey: "verbosity",
    condition: (ctx) => ctx.modelInfo.parameters.includes("verbosity"),
    options: {
      segmentOptions: [
        { value: 0, label: "Low" },
        { value: 1, label: "Medium" },
        { value: 2, label: "High" },
      ],
    },
    keywords: ["verbosity", "length"],
  },
];

/**
 * All basic parameter items combined for Parameters tab
 * Order: maxContext, maxResponse, seed, thinkingType, thinkingTokens, adaptiveThinkingEffort, temperature, topK, minP, topA, repetitionPenalty, reasoningEffort, verbosity, topP, frequencyPenalty, presencePenalty
 */
/**
 * Selects items by id, preserving the given order and skipping missing ids.
 * 지정된 순서를 유지하며 id로 항목을 선택하고, 없는 id는 건너뜁니다.
 */
function pickItemsByIds(
  items: SettingItem[],
  ids: readonly string[],
): SettingItem[] {
  const result: SettingItem[] = [];
  for (const id of ids) {
    const found = items.find((item) => item.id === id);
    if (found) result.push(found);
  }
  return result;
}

export const allBasicParameterItems: SettingItem[] = [
  // Basic settings (always shown)
  ...basicParameterItems,
  seedSetting,

  // Model-specific sampling parameters (in user-specified order)
  ...pickItemsByIds(modelSpecificParameterItems, [
    "params.thinkingType",
    "params.deepseekThinkingType",
    "params.thinkingTokens",
    "params.adaptiveThinkingEffort",
    "params.deepseekReasoningEffort",
  ]),
  ...samplingParameterItems, // temperature
  ...pickItemsByIds(modelSpecificParameterItems, [
    "params.topK",
    "params.minP",
    "params.topA",
    "params.repetitionPenalty",
    "params.reasoningEffort",
    "params.verbosity",
  ]),
  ...pickItemsByIds(penaltyParameterItems, [
    "params.topP",
    "params.frequencyPenalty",
    "params.presencePenalty",
  ]),
  // NOTE: separateParametersItem is now handled via custom component below
];

/**
 * Separate Parameters section (custom component)
 */
export const separateParametersItem: SettingItem = {
  id: "params.separateParameters",
  type: "custom",
  componentId: "SeparateParametersSection",
  keywords: ["separate", "parameters", "memory", "emotion", "translate"],
};
