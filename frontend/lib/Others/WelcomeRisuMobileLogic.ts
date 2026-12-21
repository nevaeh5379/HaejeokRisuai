import { getModelInfo, LLMProvider } from "src/ts/model/modellist";

/**
 * Resolves the common provider family for a model.
 * 모델의 공통 제공자 계열을 결정합니다.
 *
 * @param modelId - Selected model identifier. 선택된 모델 식별자입니다.
 * @returns Provider id for common families, otherwise null. 공통 계열의 제공자 ID, 아니면 null입니다.
 */
function resolveCoreProvider(modelId: string): string | null {
  const info = getModelInfo(modelId);
  if (info.provider === LLMProvider.Anthropic) return "claude";
  if (info.provider === LLMProvider.AWS) return "claude";
  if (info.provider === LLMProvider.OpenAI) return "openai";
  if (info.provider === LLMProvider.GoogleCloud) return "gemini";
  if (info.provider === LLMProvider.VertexAI) return "gemini";
  return null;
}

/**
 * Resolves the provider id for a quick-picked model.
 * 빠른 선택 모델의 제공자 ID를 결정합니다.
 *
 * @param modelId - Selected model identifier. 선택된 모델 식별자입니다.
 * @returns Provider id when recognized, otherwise null. 인식되면 제공자 ID, 아니면 null입니다.
 */
export function resolveQuickModelProvider(modelId: string): string | null {
  const core = resolveCoreProvider(modelId);
  if (core) return core;
  if (modelId.startsWith("openrouter")) return "openrouter";
  const info = getModelInfo(modelId);
  if (info.id.startsWith("openrouter")) return "openrouter";
  return null;
}

/**
 * Resolves the provider id for a browser-picked model.
 * 모델 브라우저에서 선택한 모델의 제공자 ID를 결정합니다.
 *
 * @param modelId - Selected model identifier. 선택된 모델 식별자입니다.
 * @returns Provider id when recognized, otherwise null. 인식되면 제공자 ID, 아니면 null입니다.
 */
export function resolveBrowserModelProvider(modelId: string): string | null {
  const quick = resolveQuickModelProvider(modelId);
  if (quick) return quick;
  const info = getModelInfo(modelId);
  if (info.format === 11) return "openrouter";
  if (info.provider === LLMProvider.Ollama) return "ollama";
  if (info.provider === LLMProvider.Horde) return "horde";
  return null;
}
