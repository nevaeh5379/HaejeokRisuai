import {
  LLMFlags,
  LLMProvider,
  LLMFormat,
  LLMTokenizer,
  ProviderNames,
  OpenAIParameters,
  type LLMModel,
} from "./types";
import { OpenAIModels } from "./providers/openai";
import { AnthropicModels } from "./providers/anthropic";
import { GoogleModels } from "./providers/google";
import { AwsBedrockClaudeModels } from "./modelCatalogAws";

function makeDeepInfraModels(id: string[]): LLMModel[] {
  return id.map((id): LLMModel => {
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
    };
  });
}

export const LLMModels: LLMModel[] = [
  ...OpenAIModels,
  ...AnthropicModels,
  ...AwsBedrockClaudeModels,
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

export const LLMModelsMap = new Map<string, LLMModel>();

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
