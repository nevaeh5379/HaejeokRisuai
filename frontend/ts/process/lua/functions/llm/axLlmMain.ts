import { getLogger } from "@logtape/logtape";
import { getModules } from "../../../modules/modules";
import { requestChatData } from "../../../request/chatRequestOrchestrator";
import {
  expandLuaMultimodal,
  parseLuaOptions,
  parseLuaPrompt,
  parseLuaRequestOptions,
  serializeLuaLlmResult,
} from "./shared";
import type { ScriptingApiContext, ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "llm"]);

type AxMode = "emotion" | "memory" | "otherAx" | "submodel" | "translate";

/**
 * Resolves a validated auxiliary LLM mode.
 * 검증된 보조 LLM 모드를 결정함.
 *
 * @param mode - Requested mode string. 요청된 모드 문자열.
 * @returns Validated mode, or null when unsupported. 검증된 모드 지원되지 않으면 null.
 */
function resolveAxMode(mode: string): AxMode | null {
  switch (mode) {
    case "emotion":
    case "memory":
    case "otherAx":
    case "submodel":
    case "translate":
      return mode;
    default:
      return null;
  }
}


/**
 * Resolves the sandbox owner module referenced by the scripting state.
 * 스크립팅 상태가 참조하는 샌드박스 소유 모듈을 결정함.
 *
 * @param ctx - Scripting API context. 스크립팅 API 컨텍스트.
 * @returns Owner module, or undefined when no sandbox owner is set. 소유 모듈 샌드박스 소유자가 없으면 undefined.
 */
async function resolveSandboxOwner(ctx: ScriptingApiContext) {
  const ownerId = ctx.state.sandboxOwnerModuleId;
  if (!ownerId) return undefined;
  const modules = await getModules(
    ctx.getScriptingRequestCharacter(),
    [ownerId],
    ctx.state.chat,
  );
  return modules[0];
}

/**
 * Scripting API definition for `axLLMMain`.
 * Runs an auxiliary (ax) LLM request such as emotion, memory, translation,
 * or submodel generation against the given prompt and returns the result as a
 * JSON string. Supports multimodal inlay expansion and streaming through the
 * options string, and resolves the sandbox owner module for submodel usage.
 * The API is only available for ids present in the context's low level id set.
 *
 * `axLLMMain` 스크립팅 API 정의.
 * 주어진 프롬프트에 대해 감정, 기억, 번역 또는 서브모델 생성과 같은 보조(ax)
 * LLM 요청을 실행하고 결과를 JSON 문자열로 반환함. 옵션 문자열을 통해
 * 멀티모달 인레이 확장 및 스트리밍을 지원하며, 서브모델 사용을 위해 샌드박스
 * 소유 모듈을 결정함. 이 API는 컨텍스트의 로우 레벨 ID 집합에 포함된 ID에
 * 대해서만 사용 가능함.
 */
export const axLlmMainApi: ScriptingApiDefinition = {
  name: "axLLMMain",
  /**
   * Creates the `axLLMMain` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `axLLMMain` 핸들러를 생성함.
   */
  create: (ctx) => {
    return async (
      id: string,
      promptStr: string,
      useMultimodal: boolean = false,
      optionsStr: string = "",
    ) => {
      logger.debug("axLLMMain called: useMultimodal={useMultimodal}, promptLength={promptLength}", {
        useMultimodal,
        promptLength: promptStr.length,
        mode: ctx.mode,
      });
      const promptbody = parseLuaPrompt(promptStr);
      if (!ctx.lowLevelIds.has(id)) {
        logger.debug("axLLMMain: permission denied");
        return;
      }

      if (useMultimodal) await expandLuaMultimodal(promptbody);

      const options = parseLuaOptions(optionsStr);
      const requestedMode = options.mode ?? "otherAx";
      const mode = resolveAxMode(requestedMode);
      if (!mode) {
        return JSON.stringify({
          result: "Error: Invalid axLLM mode: " + requestedMode,
          success: false,
        });
      }

      const extra = parseLuaRequestOptions(options);
      if ("error" in extra) {
        return JSON.stringify({
          success: false,
          result: "Error: " + extra.error,
        });
      }

      const sandboxOwner = await resolveSandboxOwner(ctx);
      const result = await requestChatData(
        {
          formated: promptbody,
          bias: {},
          currentChar: ctx.getScriptingRequestCharacter(),
          triggerTarget: ctx.state.chatTarget,
          useStreaming: options.streaming === true,
          forceStreaming: options.streaming === true,
          noMultiGen: true,
          staticModel: sandboxOwner?.subModel ?? ctx.state.subModel,
          sourceModuleId: ctx.state.sourceModuleId,
          moduleSandboxOwnerId: sandboxOwner?.id,
          moduleSandboxGroupId: ctx.state.sandboxGroupId,
          ...extra.request,
        },
        mode,
      );
      return await serializeLuaLlmResult(result);
    };
  },
};
