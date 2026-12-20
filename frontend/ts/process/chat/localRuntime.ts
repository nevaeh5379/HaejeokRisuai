import { v4 } from "uuid";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type { ChatModelResponse } from "@risuai/chat-core/types.ts";
import type { ChatTokenizer } from "../../tokenizer/tokenizer";
import {
  registerDurableGenerationContext,
  unregisterDurableGenerationContext,
} from "../../network/durableModelJobs";
import { requestChatData } from "../request/chatRequestOrchestrator";
import type { ChatGenerationRuntime } from "@risuai/chat-core/generation.ts";
import {
  PRESET_SETTING_KEYS,
  createPresetSettings,
} from "@risuai/protocol/domain/presetSchema.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { getSqlStorage } from "../../storage/sql/sqlStorageFactory";

async function loadRuntimePresetSettings(sql: ISqlStorage) {
  const active = await sql.preset.active.get();
  let targetId = active?.id ?? null;
  if (!targetId) {
    const first = await sql.preset.list({ offset: 0, limit: 1 });
    targetId = first[0]?.id ?? null;
  }
  if (!targetId) return createPresetSettings();
  const raw = await sql.preset.read(
    targetId,
    "id",
    "position",
    "name",
    "image",
    ...PRESET_SETTING_KEYS,
  );
  return createPresetSettings(raw);
}

/**
 * Creates a local chat generation runtime with settings loaded directly from SQL storage.
 * SQL 저장소에서 설정을 직접 읽어 로컬 채팅 생성 런타임을 만듭니다.
 *
 * @param tokenizer - Tokenizer used for prompt token accounting. 프롬프트 토큰 계산에 사용할 토크나이저입니다.
 * @returns A runtime bound to a snapshot of the current generation settings. 현재 생성 설정 스냅샷에 연결된 런타임입니다.
 */
export async function createLocalChatGenerationRuntime(
  tokenizer: ChatTokenizer,
): Promise<ChatGenerationRuntime<character, ChatModelResponse>> {
  const sql = await getSqlStorage();
  const [presetSettings, rememberToolUsage, modelSettings] = await Promise.all([
    loadRuntimePresetSettings(sql),
    sql.setting.get("rememberToolUsage"),
    sql.setting.getMany([
      "reverseProxyOobaMode",
      "nanogptRequestModelName",
      "nanogptRequestModel",
      "nanogptUseSubscriptionEndpoint",
      "ollamaCloudModelName",
      "ollamaCloudModel",
      "ollamaModelName",
      "ollamaModel",
    ]),
  ]);
  const generationSettings = {
    maxResponseTokens: presetSettings.maxResponse,
    imageResponse: presetSettings.outputImageModal,
    rememberToolUsage: rememberToolUsage ?? true,
  };
  const getGenerationModel = (name?: string): string => {
    const resolvedName = name ?? presetSettings.aiModel ?? "";
    switch (resolvedName) {
      case "reverse_proxy":
        return (
          "custom-" +
          (modelSettings.reverseProxyOobaMode
            ? "ooba"
            : (presetSettings.customProxyRequestModel ?? ""))
        );
      case "openrouter":
        return "openrouter-" + (presetSettings.openrouterRequestModel ?? "");
      case "nanogpt": {
        const modelLabel =
          modelSettings.nanogptRequestModelName ||
          modelSettings.nanogptRequestModel ||
          "";
        return (
          "NanoGPT " +
          modelLabel +
          (modelSettings.nanogptUseSubscriptionEndpoint ? " [SUB]" : "")
        );
      }
      case "ollama-hosted":
      case "ollama-cloud": {
        const modelLabel =
          resolvedName === "ollama-cloud"
            ? modelSettings.ollamaCloudModelName ||
              modelSettings.ollamaCloudModel ||
              ""
            : modelSettings.ollamaModelName || modelSettings.ollamaModel || "";
        return `Ollama ${resolvedName === "ollama-cloud" ? "Cloud" : "Local"} ${modelLabel}`;
      }
      default:
        return resolvedName;
    }
  };

  return {
    tokenizeChatsDetailed: (chats) => tokenizer.tokenizeChatsDetailed(chats),
    getGenerationSettings: () => generationSettings,
    createGenerationId: v4,
    getGenerationModel,
    requestModel: (request, signal) =>
      requestChatData(request, "model", signal),
    registerGenerationContext: registerDurableGenerationContext,
    unregisterGenerationContext: unregisterDurableGenerationContext,
  };
}
