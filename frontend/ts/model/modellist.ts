import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";

import {
  LLMFlags,
  LLMProvider,
  LLMFormat,
  LLMTokenizer,
  ProviderNames,
  OpenAIParameters,
  ClaudeParameters,
  type LLMModel,
  GPT5XHighParameters,
  applyGeminiThinkingLevel,
} from "./types";
import { OpenAIModels } from "./providers/openai";
import { AnthropicModels } from "./providers/anthropic";
import { GoogleModels } from "./providers/google";
import { fetchNative } from "../core/globalApi.svelte";
import { customV3ProviderMetaStore } from "../plugins/apiV3/providerStore";

// Re-export types for backwards compatibility
export {
  LLMFlags,
  LLMProvider,
  LLMFormat,
  LLMTokenizer,
  ProviderNames,
  OpenAIParameters,
  ClaudeParameters,
};
export type { LLMModel };

function makeDeepInfraModels(id: string[]): LLMModel[] {
  return id.map((id) => {
    return {
      id: "deepinfra_" + id,
      name: id,
      internalID: id,
      provider: LLMProvider.DeepInfra,
      format: LLMFormat.OpenAICompatible,
      parameters: [
        "frequency_penalty",
        "presence_penalty",
        "temperature",
        "top_p",
      ],
      flags: [
        LLMFlags.hasFirstSystemPrompt,
        LLMFlags.requiresAlternateRole,
        LLMFlags.mustStartWithUserInput,
        LLMFlags.hasPrefill,
        LLMFlags.deepSeekThinkingOutput,
        LLMFlags.hasStreaming,
      ],
      tokenizer: LLMTokenizer.DeepSeek,
      endpoint: "https://api.deepinfra.com/v1/openai/chat/completions",
      keyIdentifier: "deepinfra",
      recommended: true,
    } as LLMModel;
  });
}

export const LLMModels: LLMModel[] = [
  ...OpenAIModels,
  ...AnthropicModels,
  // AWS Bedrock Claude models
  {
    name: "Claude 4.6 Opus v1",
    id: "anthropic.claude-opus-4-6-v1",
    provider: LLMProvider.AWS,
    format: LLMFormat.AWSBedrockClaude,
    flags: [
      LLMFlags.hasPrefill, // actually it doesn't, but leaving it for compatibility
      LLMFlags.hasImageInput,
      LLMFlags.hasFirstSystemPrompt,
      LLMFlags.claudeThinking,
    ],
    parameters: [...ClaudeParameters, "thinking_tokens"],
    tokenizer: LLMTokenizer.Claude,
  },
  {
    name: "Claude 4.5 Opus (20251101) v1",
    id: "anthropic.claude-opus-4-5-20251101-v1:0",
    provider: LLMProvider.AWS,
    format: LLMFormat.AWSBedrockClaude,
    flags: [
      LLMFlags.hasPrefill,
      LLMFlags.hasImageInput,
      LLMFlags.hasFirstSystemPrompt,
      LLMFlags.claudeThinking,
    ],
    parameters: [...ClaudeParameters, "thinking_tokens"],
    tokenizer: LLMTokenizer.Claude,
  },
  {
    name: "Claude 4.5 Sonnet (20250929) v1",
    id: "anthropic.claude-sonnet-4-5-20250929-v1:0",
    provider: LLMProvider.AWS,
    format: LLMFormat.AWSBedrockClaude,
    flags: [
      LLMFlags.hasPrefill,
      LLMFlags.hasImageInput,
      LLMFlags.hasFirstSystemPrompt,
      LLMFlags.claudeThinking,
    ],
    parameters: [...ClaudeParameters, "thinking_tokens"],
    tokenizer: LLMTokenizer.Claude,
  },
  {
    name: "Claude 4.1 Opus (20250805) v1",
    id: "anthropic.claude-opus-4-1-20250805-v1:0",
    provider: LLMProvider.AWS,
    format: LLMFormat.AWSBedrockClaude,
    flags: [
      LLMFlags.hasPrefill,
      LLMFlags.hasImageInput,
      LLMFlags.hasFirstSystemPrompt,
      LLMFlags.claudeThinking,
    ],
    parameters: [...ClaudeParameters, "thinking_tokens"],
    tokenizer: LLMTokenizer.Claude,
  },
  {
    name: "Claude 4 Opus (20250514) v1",
    id: "anthropic.claude-opus-4-20250514-v1:0",
    provider: LLMProvider.AWS,
    format: LLMFormat.AWSBedrockClaude,
    flags: [
      LLMFlags.hasPrefill,
      LLMFlags.hasImageInput,
      LLMFlags.hasFirstSystemPrompt,
      LLMFlags.claudeThinking,
    ],
    parameters: [...ClaudeParameters, "thinking_tokens"],
    tokenizer: LLMTokenizer.Claude,
  },
  {
    name: "Claude 4 Sonnet (20250514) v1",
    id: "anthropic.claude-sonnet-4-20250514-v1:0",
    provider: LLMProvider.AWS,
    format: LLMFormat.AWSBedrockClaude,
    flags: [
      LLMFlags.hasPrefill,
      LLMFlags.hasImageInput,
      LLMFlags.hasFirstSystemPrompt,
      LLMFlags.claudeThinking,
    ],
    parameters: [...ClaudeParameters, "thinking_tokens"],
    tokenizer: LLMTokenizer.Claude,
  },
  {
    name: "Claude 3.7 Sonnet (20250219) v1",
    id: "anthropic.claude-3-7-sonnet-20250219-v1:0",
    provider: LLMProvider.AWS,
    format: LLMFormat.AWSBedrockClaude,
    flags: [
      LLMFlags.hasPrefill,
      LLMFlags.hasImageInput,
      LLMFlags.hasFirstSystemPrompt,
      LLMFlags.claudeThinking,
    ],
    parameters: [...ClaudeParameters, "thinking_tokens"],
    tokenizer: LLMTokenizer.Claude,
  },
  {
    name: "Claude 3.5 Sonnet (20241022) v2",
    id: "anthropic.claude-3-5-sonnet-20241022-v2:0",
    provider: LLMProvider.AWS,
    format: LLMFormat.AWSBedrockClaude,
    flags: [
      LLMFlags.hasPrefill,
      LLMFlags.hasImageInput,
      LLMFlags.hasFirstSystemPrompt,
    ],
    parameters: ClaudeParameters,
    tokenizer: LLMTokenizer.Claude,
  },
  {
    name: "Claude 3.5 Sonnet (20240620) v1",
    id: "anthropic.claude-3-5-sonnet-20240620-v1:0",
    provider: LLMProvider.AWS,
    format: LLMFormat.AWSBedrockClaude,
    flags: [
      LLMFlags.hasPrefill,
      LLMFlags.hasImageInput,
      LLMFlags.hasFirstSystemPrompt,
    ],
    parameters: ClaudeParameters,
    tokenizer: LLMTokenizer.Claude,
  },
  {
    name: "Claude 3 Opus (20240229) v1",
    id: "anthropic.claude-3-opus-20240229-v1:0",
    provider: LLMProvider.AWS,
    format: LLMFormat.AWSBedrockClaude,
    flags: [
      LLMFlags.hasPrefill,
      LLMFlags.hasImageInput,
      LLMFlags.hasFirstSystemPrompt,
    ],
    parameters: ClaudeParameters,
    tokenizer: LLMTokenizer.Claude,
  },
  {
    name: "Claude 3 Sonnet (20240229) v1",
    id: "anthropic.claude-3-sonnet-20240229-v1:0",
    provider: LLMProvider.AWS,
    format: LLMFormat.AWSBedrockClaude,
    flags: [
      LLMFlags.hasPrefill,
      LLMFlags.hasImageInput,
      LLMFlags.hasFirstSystemPrompt,
    ],
    parameters: ClaudeParameters,
    tokenizer: LLMTokenizer.Claude,
  },
  // Other providers
  {
    name: "Ooba",
    id: "ooba",
    provider: LLMProvider.AsIs,
    format: LLMFormat.Ooba,
    flags: [LLMFlags.hasFirstSystemPrompt],
    recommended: true,
    parameters: [],
    tokenizer: LLMTokenizer.Llama,
  },
  {
    name: "Mancer",
    id: "mancer",
    provider: LLMProvider.AsIs,
    format: LLMFormat.OobaLegacy,
    flags: [LLMFlags.hasFirstSystemPrompt],
    parameters: [],
    tokenizer: LLMTokenizer.Llama,
  },
  {
    name: "OpenRouter",
    id: "openrouter",
    provider: LLMProvider.AsIs,
    format: LLMFormat.OpenAICompatible,
    flags: [
      LLMFlags.hasFullSystemPrompt,
      LLMFlags.hasImageInput,
      LLMFlags.hasStreaming,
    ],
    parameters: [
      "temperature",
      "top_p",
      "frequency_penalty",
      "presence_penalty",
      "repetition_penalty",
      "min_p",
      "top_a",
      "top_k",
    ],
    recommended: true,
    tokenizer: LLMTokenizer.Unknown,
  },
  // Mistral models
  {
    name: "Mistral Small Latest",
    id: "mistral-small-latest",
    shortName: "Mistral S",
    provider: LLMProvider.Mistral,
    format: LLMFormat.Mistral,
    flags: [
      LLMFlags.hasFirstSystemPrompt,
      LLMFlags.mustStartWithUserInput,
      LLMFlags.requiresAlternateRole,
    ],
    recommended: true,
    parameters: [
      "temperature",
      "presence_penalty",
      "frequency_penalty",
      "top_p",
    ],
    tokenizer: LLMTokenizer.Mistral,
  },
  {
    name: "Mistral Medium Latest",
    id: "mistral-medium-latest",
    shortName: "Mistral M",
    provider: LLMProvider.Mistral,
    format: LLMFormat.Mistral,
    flags: [
      LLMFlags.hasFirstSystemPrompt,
      LLMFlags.mustStartWithUserInput,
      LLMFlags.requiresAlternateRole,
    ],
    recommended: true,
    parameters: [
      "temperature",
      "presence_penalty",
      "frequency_penalty",
      "top_p",
    ],
    tokenizer: LLMTokenizer.Mistral,
  },
  {
    name: "Mistral Large 2411",
    id: "mistral-large-2411",
    shortName: "Mistral L 2411",
    provider: LLMProvider.Mistral,
    format: LLMFormat.Mistral,
    flags: [
      LLMFlags.hasFirstSystemPrompt,
      LLMFlags.mustStartWithUserInput,
      LLMFlags.requiresAlternateRole,
    ],
    parameters: [
      "temperature",
      "presence_penalty",
      "frequency_penalty",
      "top_p",
    ],
    tokenizer: LLMTokenizer.Mistral,
  },
  {
    name: "Mistral Nemo",
    id: "open-mistral-nemo",
    shortName: "Mistral Nemo",
    provider: LLMProvider.Mistral,
    format: LLMFormat.Mistral,
    flags: [
      LLMFlags.hasFirstSystemPrompt,
      LLMFlags.mustStartWithUserInput,
      LLMFlags.requiresAlternateRole,
    ],
    parameters: [
      "temperature",
      "presence_penalty",
      "frequency_penalty",
      "top_p",
    ],
    tokenizer: LLMTokenizer.Mistral,
  },
  {
    name: "Mistral Large Latest",
    id: "mistral-large-latest",
    shortName: "Mistral L",
    provider: LLMProvider.Mistral,
    format: LLMFormat.Mistral,
    flags: [
      LLMFlags.hasFirstSystemPrompt,
      LLMFlags.mustStartWithUserInput,
      LLMFlags.requiresAlternateRole,
    ],
    parameters: [
      "temperature",
      "presence_penalty",
      "frequency_penalty",
      "top_p",
    ],
    recommended: true,
    tokenizer: LLMTokenizer.Mistral,
  },
  // Google models
  ...GoogleModels,
  // Kobold
  {
    name: "Kobold",
    id: "kobold",
    provider: LLMProvider.AsIs,
    format: LLMFormat.Kobold,
    flags: [LLMFlags.hasFirstSystemPrompt],
    recommended: true,
    parameters: [
      "temperature",
      "top_p",
      "repetition_penalty",
      "top_k",
      "top_a",
    ],
    tokenizer: LLMTokenizer.Unknown,
  },
  // NovelList
  {
    name: "SuperTrin",
    id: "novellist",
    provider: LLMProvider.NovelList,
    format: LLMFormat.NovelList,
    flags: [],
    parameters: [],
    tokenizer: LLMTokenizer.NovelList,
  },
  {
    name: "Damsel",
    id: "novellist_damsel",
    provider: LLMProvider.NovelList,
    format: LLMFormat.NovelList,
    flags: [],
    parameters: [],
    tokenizer: LLMTokenizer.NovelList,
  },
  // Cohere
  {
    name: "Command R",
    id: "cohere-command-r",
    internalID: "command-r",
    provider: LLMProvider.Cohere,
    format: LLMFormat.Cohere,
    flags: [
      LLMFlags.hasFirstSystemPrompt,
      LLMFlags.requiresAlternateRole,
      LLMFlags.mustStartWithUserInput,
    ],
    recommended: true,
    parameters: [
      "temperature",
      "top_k",
      "top_p",
      "presence_penalty",
      "frequency_penalty",
    ],
    tokenizer: LLMTokenizer.Cohere,
  },
  {
    name: "Command R Plus",
    id: "cohere-command-r-plus",
    internalID: "command-r-plus",
    provider: LLMProvider.Cohere,
    format: LLMFormat.Cohere,
    flags: [
      LLMFlags.hasFirstSystemPrompt,
      LLMFlags.requiresAlternateRole,
      LLMFlags.mustStartWithUserInput,
    ],
    recommended: true,
    parameters: [
      "temperature",
      "top_k",
      "top_p",
      "presence_penalty",
      "frequency_penalty",
    ],
    tokenizer: LLMTokenizer.Cohere,
  },
  {
    name: "Command R 08-2024",
    id: "cohere-command-r-08-2024",
    internalID: "command-r-08-2024",
    provider: LLMProvider.Cohere,
    format: LLMFormat.Cohere,
    flags: [
      LLMFlags.hasFirstSystemPrompt,
      LLMFlags.requiresAlternateRole,
      LLMFlags.mustStartWithUserInput,
    ],
    parameters: [
      "temperature",
      "top_k",
      "top_p",
      "presence_penalty",
      "frequency_penalty",
    ],
    tokenizer: LLMTokenizer.Cohere,
  },
  {
    name: "Command R 03-2024",
    id: "cohere-command-r-03-2024",
    internalID: "command-r-03-2024",
    provider: LLMProvider.Cohere,
    format: LLMFormat.Cohere,
    flags: [
      LLMFlags.hasFirstSystemPrompt,
      LLMFlags.requiresAlternateRole,
      LLMFlags.mustStartWithUserInput,
    ],
    parameters: [
      "temperature",
      "top_k",
      "top_p",
      "presence_penalty",
      "frequency_penalty",
    ],
    tokenizer: LLMTokenizer.Cohere,
  },
  {
    name: "Command R Plus 08-2024",
    id: "cohere-command-r-plus-08-2024",
    internalID: "command-r-plus-08-2024",
    provider: LLMProvider.Cohere,
    format: LLMFormat.Cohere,
    flags: [
      LLMFlags.hasFirstSystemPrompt,
      LLMFlags.requiresAlternateRole,
      LLMFlags.mustStartWithUserInput,
    ],
    parameters: [
      "temperature",
      "top_k",
      "top_p",
      "presence_penalty",
      "frequency_penalty",
    ],
    tokenizer: LLMTokenizer.Cohere,
  },
  {
    name: "Command R Plus 04-2024",
    id: "cohere-command-r-plus-04-2024",
    internalID: "command-r-plus-04-2024",
    provider: LLMProvider.Cohere,
    format: LLMFormat.Cohere,
    flags: [
      LLMFlags.hasFirstSystemPrompt,
      LLMFlags.requiresAlternateRole,
      LLMFlags.mustStartWithUserInput,
    ],
    parameters: [
      "temperature",
      "top_k",
      "top_p",
      "presence_penalty",
      "frequency_penalty",
    ],
    tokenizer: LLMTokenizer.Cohere,
  },
  // NovelAI
  {
    name: "Clio",
    id: "novelai",
    provider: LLMProvider.NovelAI,
    format: LLMFormat.NovelAI,
    flags: [LLMFlags.hasFullSystemPrompt],
    recommended: true,
    parameters: [
      "temperature",
      "top_k",
      "top_p",
      "presence_penalty",
      "frequency_penalty",
    ],
    tokenizer: LLMTokenizer.NovelAI,
  },
  {
    name: "Kayra",
    id: "novelai_kayra",
    provider: LLMProvider.NovelAI,
    format: LLMFormat.NovelAI,
    flags: [LLMFlags.hasFullSystemPrompt],
    recommended: true,
    parameters: [
      "temperature",
      "top_k",
      "top_p",
      "presence_penalty",
      "frequency_penalty",
    ],
    tokenizer: LLMTokenizer.NovelAI,
  },
  // Ollama
  {
    id: "ollama-hosted",
    name: "Local",
    fullName: "Ollama Local",
    provider: LLMProvider.Ollama,
    format: LLMFormat.Ollama,
    flags: [LLMFlags.hasFullSystemPrompt, LLMFlags.hasStreaming],
    parameters: OpenAIParameters,
    tokenizer: LLMTokenizer.Unknown,
    recommended: true,
  },
  {
    id: "ollama-cloud",
    name: "Cloud",
    fullName: "Ollama Cloud",
    provider: LLMProvider.Ollama,
    format: LLMFormat.Ollama,
    flags: [LLMFlags.hasFullSystemPrompt, LLMFlags.hasStreaming],
    parameters: OpenAIParameters,
    tokenizer: LLMTokenizer.Unknown,
    recommended: true,
  },
  // WebLLM
  {
    id: "hf:::Xenova/opt-350m",
    name: "opt-350m",
    provider: LLMProvider.WebLLM,
    format: LLMFormat.WebLLM,
    flags: [LLMFlags.hasFullSystemPrompt],
    parameters: OpenAIParameters,
    tokenizer: LLMTokenizer.Local,
  },
  {
    id: "hf:::Xenova/tiny-random-mistral",
    name: "tiny-random-mistral",
    provider: LLMProvider.WebLLM,
    format: LLMFormat.WebLLM,
    flags: [LLMFlags.hasFullSystemPrompt],
    parameters: OpenAIParameters,
    tokenizer: LLMTokenizer.Local,
  },
  {
    id: "hf:::Xenova/gpt2-large-conversational",
    name: "gpt2-large-conversational",
    provider: LLMProvider.WebLLM,
    format: LLMFormat.WebLLM,
    flags: [LLMFlags.hasFullSystemPrompt],
    parameters: OpenAIParameters,
    tokenizer: LLMTokenizer.Local,
  },
  // DeepSeek
  {
    id: "deepseek-v4-pro",
    name: "DeepSeek V4 Pro",
    provider: LLMProvider.DeepSeek,
    format: LLMFormat.OpenAICompatible,
    flags: [
      LLMFlags.hasFirstSystemPrompt,
      LLMFlags.requiresAlternateRole,
      LLMFlags.mustStartWithUserInput,
      LLMFlags.hasPrefill,
      LLMFlags.deepSeekPrefix,
      LLMFlags.deepSeekThinkingInput,
      LLMFlags.deepSeekThinkingOutput,
      LLMFlags.deepSeekThinkingToggle,
      LLMFlags.hasStreaming,
    ],
    parameters: [
      "frequency_penalty",
      "presence_penalty",
      "temperature",
      "top_p",
    ],
    tokenizer: LLMTokenizer.DeepSeekV4,
    endpoint: "https://api.deepseek.com/beta/chat/completions",
    keyIdentifier: "deepseek",
    recommended: true,
  },
  {
    id: "deepseek-v4-flash",
    name: "DeepSeek V4 Flash",
    provider: LLMProvider.DeepSeek,
    format: LLMFormat.OpenAICompatible,
    flags: [
      LLMFlags.hasFirstSystemPrompt,
      LLMFlags.requiresAlternateRole,
      LLMFlags.mustStartWithUserInput,
      LLMFlags.hasPrefill,
      LLMFlags.deepSeekPrefix,
      LLMFlags.deepSeekThinkingInput,
      LLMFlags.deepSeekThinkingOutput,
      LLMFlags.deepSeekThinkingToggle,
      LLMFlags.hasStreaming,
    ],
    parameters: [
      "frequency_penalty",
      "presence_penalty",
      "temperature",
      "top_p",
    ],
    tokenizer: LLMTokenizer.DeepSeekV4,
    endpoint: "https://api.deepseek.com/beta/chat/completions",
    keyIdentifier: "deepseek",
    recommended: true,
  },
  {
    id: "deepseek-reasoner",
    name: "Deepseek Reasoner",
    provider: LLMProvider.DeepSeek,
    format: LLMFormat.OpenAICompatible,
    flags: [
      LLMFlags.hasFirstSystemPrompt,
      LLMFlags.requiresAlternateRole,
      LLMFlags.mustStartWithUserInput,
      LLMFlags.hasPrefill,
      LLMFlags.deepSeekPrefix,
      LLMFlags.deepSeekThinkingInput,
      LLMFlags.deepSeekThinkingOutput,
      LLMFlags.hasStreaming,
    ],
    parameters: [],
    tokenizer: LLMTokenizer.DeepSeek,
    endpoint: "https://api.deepseek.com/beta/chat/completions",
    keyIdentifier: "deepseek",
  },
  {
    id: "deepseek-chat",
    name: "Deepseek Chat",
    provider: LLMProvider.DeepSeek,
    format: LLMFormat.OpenAICompatible,
    flags: [
      LLMFlags.hasFirstSystemPrompt,
      LLMFlags.requiresAlternateRole,
      LLMFlags.mustStartWithUserInput,
      LLMFlags.hasPrefill,
      LLMFlags.deepSeekPrefix,
      LLMFlags.hasStreaming,
    ],
    parameters: [
      "frequency_penalty",
      "presence_penalty",
      "temperature",
      "top_p",
    ],
    tokenizer: LLMTokenizer.DeepSeek,
    endpoint: "https://api.deepseek.com/beta/chat/completions",
    keyIdentifier: "deepseek",
  },
  // DeepInfra
  ...makeDeepInfraModels([
    "deepseek-ai/DeepSeek-R1",
    "deepseek-ai/DeepSeek-R1-Distill-Llama-70B",
    "deepseek-ai/DeepSeek-V3",
    "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    "meta-llama/Llama-3.3-70B-Instruct",
    "microsoft/phi-4",
    "meta-llama/Meta-Llama-3.1-70B-Instruct",
    "meta-llama/Meta-Llama-3.1-8B-Instruct",
    "meta-llama/Meta-Llama-3.1-405B-Instruct",
    "Qwen/QwQ-32B-Preview",
    "meta-llama/Meta-Llama-3.1-8B-Instruct-Turbo",
    "meta-llama/Meta-Llama-3.1-70B-Instruct-Turbo",
    "Qwen/Qwen2.5-Coder-32B-Instruct",
    "nvidia/Llama-3.1-Nemotron-70B-Instruct",
    "Qwen/Qwen2.5-72B-Instruct",
    "meta-llama/Llama-3.2-90B-Vision-Instruct",
    "meta-llama/Llama-3.2-11B-Vision-Instruct",
    "microsoft/WizardLM-2-8x22B",
    "01-ai/Yi-34B-Chat",
    "Austism/chronos-hermes-13b-v2",
    "Gryphe/MythoMax-L2-13b",
    "Gryphe/MythoMax-L2-13b-turbo",
    "Sao10K/L3.3-70B-Euryale-v2.3",
    "Sao10K/L3.1-70B-Euryale-v2.2",
    "Sao10K/L3-70B-Euryale-v2.1",
    "google/gemma-2-27b-it",
    "google/gemma-2-9b-it",
  ]),
  // NanoGPT — single provider entry; model list fetched on demand via getNanoGPTModels()
  {
    id: "nanogpt",
    name: "NanoGPT",
    fullName: "NanoGPT",
    provider: LLMProvider.NanoGPT,
    format: LLMFormat.NanoGPT,
    flags: [
      LLMFlags.hasFullSystemPrompt,
      LLMFlags.hasImageInput,
      LLMFlags.hasStreaming,
      LLMFlags.OAICompletionTokens,
    ],
    parameters: OpenAIParameters,
    tokenizer: LLMTokenizer.Unknown,
    recommended: true,
  },
  // Plugin and Custom API
  {
    id: "custom",
    name: "Plugin Legacy",
    provider: LLMProvider.AsIs,
    format: LLMFormat.Plugin,
    flags: [LLMFlags.hasFullSystemPrompt],
    parameters: [
      "temperature",
      "top_p",
      "frequency_penalty",
      "presence_penalty",
      "repetition_penalty",
      "min_p",
      "top_a",
      "top_k",
      "thinking_tokens",
    ],
    tokenizer: LLMTokenizer.Unknown,
  },
  {
    id: "reverse_proxy",
    name: "Custom API",
    provider: LLMProvider.AsIs,
    format: LLMFormat.OpenAICompatible,
    flags: [LLMFlags.hasFullSystemPrompt, LLMFlags.hasStreaming],
    recommended: true,
    parameters: [
      "temperature",
      "top_p",
      "frequency_penalty",
      "presence_penalty",
      "repetition_penalty",
      "min_p",
      "top_a",
      "top_k",
      "thinking_tokens",
    ],
    tokenizer: LLMTokenizer.Unknown,
  },
  {
    id: "echo_model",
    name: "Echo",
    provider: LLMProvider.Echo,
    format: LLMFormat.Echo,
    flags: [LLMFlags.hasFullSystemPrompt],
    recommended: false,
    parameters: [],
    tokenizer: LLMTokenizer.Unknown,
  },
];

for (const model of LLMModels) {
  model.shortName ??= model.name;
  model.internalID ??= model.id;
  model.fullName ??=
    model.provider !== LLMProvider.AsIs
      ? `${ProviderNames.get(model.provider) ?? ""} ${model.name}`.trim()
      : model.name;
}

for (const element of LLMModels) {
  if (
    element.provider === LLMProvider.OpenAI &&
    element.format === LLMFormat.OpenAICompatible
  ) {
    LLMModels.push({
      ...element,
      format: LLMFormat.OpenAIResponseAPI,
      flags: [...element.flags, LLMFlags.hasPrefill],
      id: `${element.id}-response-api`,
      name: `${element.name} (Response API)`,
      fullName: `${element.fullName ?? element.name} (Response API)`,
      recommended: false,
    });
  }

  if (element.provider === LLMProvider.GoogleCloud) {
    LLMModels.push({
      ...element,
      id: `${element.id}-vertex`,
      name: `${element.name} Vertex`,
      fullName: `${element.fullName ?? element.name} Vertex`,
      flags: [...element.flags],
      recommended: !!element.recommended,
      provider: LLMProvider.VertexAI,
      format: LLMFormat.VertexAIGemini,
    });
  }
}

const LLMModelsMap = new Map<string, LLMModel>();

function indexLLMModels() {
  LLMModelsMap.clear();
  // first entry wins, to match what `LLMModels.find((m) => m.id === id)` returns.
  // "gpt-5" is registered twice, so a plain set() would silently switch the
  // model that getModelInfo resolves (name and internalID both change).
  for (const model of LLMModels) {
    if (!LLMModelsMap.has(model.id)) LLMModelsMap.set(model.id, model);
  }
}

indexLLMModels();

export async function registerModelDynamic() {
  const sql = await getSqlStorage();
  const settings = await sql.setting.getMany([
    "dynamicModelRegistry",
    "google",
    "claudeAPIKey",
    "openAIKey",
  ]);
  if (!settings.dynamicModelRegistry) return;

  //google
  try {
    if (settings.google?.accessToken) {
      const res = await fetchNative(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${settings.google.accessToken}`,
        {
          method: "GET",
        },
      );
      const json = await res.json();
      const models = json?.models || [];
      for (const model of models) {
        if (!model.supportedGenerationMethods?.includes("generateContent")) {
          continue;
        }

        const id = model.name.startsWith("models/")
          ? model.name.replace("models/", "")
          : model.name;
        const exists =
          LLMModelsMap.has("dynamic_google_" + id) ||
          LLMModels.some((m) => m.id === id || m.internalID === id);

        if (!exists) {
          const dynamicModel: LLMModel = {
            id: "dynamic_google_" + id,
            name: model.displayName || id,
            shortName: model.displayName || id,
            fullName: model.displayName || id,
            internalID: id,
            provider: LLMProvider.GoogleCloud,
            format: LLMFormat.GoogleCloud,
            flags: [
              LLMFlags.hasImageInput,
              LLMFlags.poolSupported,
              LLMFlags.hasAudioInput,
              LLMFlags.hasVideoInput,
              LLMFlags.hasStreaming,
              LLMFlags.requiresAlternateRole,
              LLMFlags.geminiThinking,
            ],
            parameters: [
              "thinking_tokens",
              "temperature",
              "top_k",
              "top_p",
              "presence_penalty",
              "frequency_penalty",
            ],
            tokenizer: LLMTokenizer.GoogleCloud,
          };
          LLMModels.push(dynamicModel);
          LLMModelsMap.set(dynamicModel.id, dynamicModel);
        }
      }
    }
  } catch (error) {
    console.error("Error fetching Google models", error);
  }

  //Anthropic
  try {
    if (settings.claudeAPIKey) {
      const res = await fetchNative("https://api.anthropic.com/v1/models", {
        method: "GET",
        headers: {
          "anthropic-version": "2023-06-01",
          "x-api-key": settings.claudeAPIKey,
        },
      });

      const json = await res.json();
      const models: {
        id: string;
        display_name: string;
      }[] = json?.data || [];

      for (const model of models) {
        const dynamicId = `dynamic_anthropic_${model.id}`;
        const exists =
          LLMModelsMap.has(dynamicId) ||
          LLMModels.some((m) => m.id === model.id || m.internalID === model.id);
        if (!exists) {
          const dynamicModel: LLMModel = {
            name: model.display_name || model.id,
            id: dynamicId,
            shortName: model.display_name || model.id,
            fullName: model.display_name || model.id,
            internalID: model.id,
            provider: LLMProvider.Anthropic,
            format: LLMFormat.Anthropic,
            flags: [
              LLMFlags.hasImageInput,
              LLMFlags.hasFirstSystemPrompt,
              LLMFlags.hasStreaming,
              LLMFlags.claudeThinking,
              LLMFlags.claudeAdaptiveThinking,
            ],
            parameters: [...ClaudeParameters, "thinking_tokens"],
            tokenizer: LLMTokenizer.Claude,
            recommended: true,
          };
          LLMModels.push(dynamicModel);
          LLMModelsMap.set(dynamicModel.id, dynamicModel);
        }
      }
    }
  } catch (error) {
    console.error("Error fetching Anthropic models", error);
  }

  try {
    if (settings.openAIKey) {
      const res = await fetchNative(`https://api.openai.com/v1/models`, {
        method: "GET",
        headers: {
          Authorization: "Bearer " + settings.openAIKey,
        },
      });
      const json = await res.json();
      if (!json.data) throw new Error("Invaild Openai Model Response");

      let i = 0;
      for (const model of json.data) {
        const exists =
          LLMModelsMap.has(model.id) ||
          LLMModels.some((m) => m.id === model.id || m.internalID === model.id);

        if (exists) continue;

        if (!model.id.startsWith("gpt-")) continue;

        i++;

        const a: LLMModel = {
          id: model.id,
          internalID: model.id,
          name: model.id,
          shortName: model.id,
          fullName: model.id,
          provider: LLMProvider.OpenAI,
          format: LLMFormat.OpenAICompatible,
          flags: [
            LLMFlags.hasStreaming,
            LLMFlags.OAICompletionTokens,
            LLMFlags.hasFullSystemPrompt,
            LLMFlags.hasImageInput,
            LLMFlags.DeveloperRole,
          ],
          parameters: GPT5XHighParameters,
          tokenizer: LLMTokenizer.tiktokenO200Base,
          recommended: i < 8,
        };

        const responseApiModel: LLMModel = {
          ...a,
          format: LLMFormat.OpenAIResponseAPI,
          flags: [...a.flags, LLMFlags.hasPrefill],
          id: `${a.id}-response-api`,
          name: `${a.name} (Response API)`,
          fullName: `${a.fullName ?? a.name} (Response API)`,
          recommended: false,
        };

        LLMModels.push(a, responseApiModel);
        LLMModelsMap.set(a.id, a);
        LLMModelsMap.set(responseApiModel.id, responseApiModel);
      }
    }
  } catch (error) {}
}

declare global {
  var registerModelDynamic: () => Promise<void>;
}

//testing purpose only, not used in production
globalThis.registerModelDynamic = registerModelDynamic;

export interface ModelInfoContext {
  customModels?: SettingFields["customModels"];
  preset?: Pick<PresetFields, "enableCustomFlags" | "customFlags"> | null;
}

/**
 * Resolves model metadata synchronously from the static catalog and optional
 * caller-supplied custom model/preset context.
 * 정적 카탈로그와 호출자가 전달한 사용자 정의 모델/프리셋 컨텍스트로 모델 메타데이터를 동기 조회합니다.
 *
 * @param id - Model identifier to resolve. 조회할 모델 식별자입니다.
 * @param context - Optional custom models and active preset flags. 선택적 사용자 정의 모델 및 활성 프리셋 플래그입니다.
 * @returns Resolved model metadata. 조회된 모델 메타데이터입니다.
 */
export function getModelInfo(
  id?: string | null,
  context?: ModelInfoContext,
): LLMModel {
  return applyGeminiThinkingLevel(resolveModelInfo(id, context));
}

/**
 * Resolves model metadata while reading custom models and active preset flags
 * directly from SQL storage.
 * SQL 저장소에서 사용자 정의 모델과 활성 프리셋 플래그를 직접 읽어 모델 메타데이터를 조회합니다.
 *
 * @param id - Model identifier to resolve. 조회할 모델 식별자입니다.
 * @returns Resolved model metadata. 조회된 모델 메타데이터입니다.
 */
export async function getModelInfoAsync(
  id?: string | null,
): Promise<LLMModel> {
  const sql = await getSqlStorage();
  const [customModels, preset] = await Promise.all([
    sql.setting.get("customModels"),
    (async () => {
      const active = await sql.preset.active.get();
      const targetId =
        active?.id ?? (await sql.preset.list({ offset: 0, limit: 1 }))[0]?.id ?? null;
      if (!targetId) return null;
      const fields = await sql.preset.read(
        targetId,
        "enableCustomFlags",
        "customFlags",
      );
      return { ...fields, id: targetId };
    })(),
  ]);
  return getModelInfo(id, { customModels, preset });
}

function resolveModelInfo(
  id?: string | null,
  context?: ModelInfoContext,
): LLMModel {
  if (!id) {
    return {
      id: "",
      name: "Unknown",
      shortName: "Unknown",
      fullName: "Unknown",
      internalID: "",
      provider: LLMProvider.AsIs,
      format: LLMFormat.OpenAICompatible,
      flags: [],
      parameters: OpenAIParameters,
      tokenizer: LLMTokenizer.Unknown,
    };
  }

  let found = LLMModelsMap.get(id);
  if (!found) {
    found = LLMModels.find((model) => model.id === id);
    if (found) LLMModelsMap.set(id, found);
  }

  if (found) {
    if (context?.preset?.enableCustomFlags) {
      return {
        ...found,
        flags: context.preset.customFlags ?? found.flags,
      };
    }

    return { ...found };
  }

  if (id.startsWith("hf:::")) {
    const withoutPrefix = id.replace("hf:::", "");
    return {
      id,
      name: withoutPrefix,
      shortName: withoutPrefix,
      fullName: withoutPrefix,
      internalID: withoutPrefix,
      provider: LLMProvider.WebLLM,
      format: LLMFormat.WebLLM,
      flags: [],
      parameters: OpenAIParameters,
      tokenizer: LLMTokenizer.Local,
    };
  }
  if (id.startsWith("horde:::")) {
    const withoutPrefix = id.replace("horde:::", "");
    return {
      id,
      name: withoutPrefix,
      shortName: withoutPrefix,
      fullName: withoutPrefix,
      internalID: withoutPrefix,
      provider: LLMProvider.Horde,
      format: LLMFormat.Horde,
      flags: [],
      parameters: OpenAIParameters,
      tokenizer: LLMTokenizer.Unknown,
    };
  }
  if (id.startsWith("xcustom:::")) {
    const customModels = context?.customModels || [];
    const found = customModels.find((model) => model.id === id);
    if (found) {
      return {
        id: found.id,
        name: found.name,
        shortName: found.name,
        fullName: found.name,
        internalID: found.internalId || found.name || found.id,
        provider: LLMProvider.AsIs,
        format: found.format,
        flags: found.flags,
        parameters: [
          "temperature",
          "top_p",
          "frequency_penalty",
          "presence_penalty",
          "repetition_penalty",
          "min_p",
          "top_a",
          "top_k",
          "thinking_tokens",
        ],
        tokenizer: found.tokenizer,
      };
    }
  }

  if (id.startsWith("pluginmodel:::")) {
    const pluginModel = customV3ProviderMetaStore.find(
      (model) => model.id === id,
    );
    if (pluginModel) return pluginModel;
  }

  return {
    id,
    name: id,
    shortName: id,
    fullName: id,
    internalID: id,
    provider: LLMProvider.AsIs,
    format: LLMFormat.OpenAICompatible,
    flags: [],
    parameters: OpenAIParameters,
    tokenizer: LLMTokenizer.Unknown,
  };
}

export interface GetModelListGroup {
  providerName: string;
  models: LLMModel[];
}

export function getModelList(arg?: {
  recommendedOnly?: boolean;
  groupedByProvider?: false;
}): LLMModel[];
export function getModelList(arg: {
  recommendedOnly?: boolean;
  groupedByProvider: true;
}): GetModelListGroup[];
export function getModelList(
  arg: {
    recommendedOnly?: boolean;
    groupedByProvider?: boolean;
  } = {},
): LLMModel[] | GetModelListGroup[] {
  const models = arg.recommendedOnly
    ? LLMModels.filter((model) => model.recommended)
    : LLMModels;
  const pluginGroup: GetModelListGroup = {
    providerName: "Plugins",
    models: customV3ProviderMetaStore,
  };

  if (arg.groupedByProvider) {
    const group: GetModelListGroup[] = [];
    const groupMap = new Map<string, GetModelListGroup>();
    for (const model of models) {
      if (
        model.provider === LLMProvider.AsIs ||
        model.provider === LLMProvider.NanoGPT
      ) {
        group.push({
          providerName: "@as-is",
          models: [model],
        });
        continue;
      }

      const providerName = ProviderNames.get(model.provider) || "Unknown";
      let targetGroup = groupMap.get(providerName);
      if (!targetGroup) {
        targetGroup = {
          providerName,
          models: [],
        };
        groupMap.set(providerName, targetGroup);
        group.push(targetGroup);
      }
      targetGroup.models.push(model);
    }

    if (pluginGroup.models.length > 0) group.push(pluginGroup);

    return group;
  } else {
    const result = models === LLMModels ? [...models] : models;
    for (const model of pluginGroup.models) result.push(model);

    return result;
  }
}
