import { getLogger } from "@logtape/logtape";
import { requestChatData } from "../../../request/chatRequestOrchestrator";
import {
  expandLuaMultimodal,
  parseLuaOptions,
  parseLuaPrompt,
  parseLuaRequestOptions,
  serializeLuaLlmResult,
} from "./shared";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "llm"]);

/**
 * Scripting API definition for `LLMMain`.
 * Sends the given prompt to the main chat model and returns the result as a
 * JSON string. Supports multimodal inlay expansion and streaming through the
 * options string. The API is only available for ids present in the context's
 * low level id set.
 *
 * `LLMMain` 스크립팅 API 정의.
 * 주어진 프롬프트를 메인 채팅 모델에 보내고 결과를 JSON 문자열로 반환함.
 * 옵션 문자열을 통해 멀티모달 인레이 확장 및 스트리밍을 지원함.
 * 이 API는 컨텍스트의 로우 레벨 ID 집합에 포함된 ID에 대해서만
 * 사용 가능함.
 */
export const llmMainApi: ScriptingApiDefinition = {
  name: "LLMMain",
  /**
   * Creates the `LLMMain` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `LLMMain` 핸들러를 생성함.
   */
  create: (ctx) => {
    return async (
      id: string,
      promptStr: string,
      useMultimodal: boolean = false,
      optionsStr: string = "",
    ) => {
      logger.debug("LLMMain called: useMultimodal={useMultimodal}, promptLength={promptLength}", {
        useMultimodal,
        promptLength: promptStr.length,
        mode: ctx.mode,
      });
      const promptbody = parseLuaPrompt(promptStr);
      if (!ctx.lowLevelIds.has(id)) {
        logger.debug("LLMMain: permission denied");
        return;
      }

      if (useMultimodal) await expandLuaMultimodal(promptbody);

      const options = parseLuaOptions(optionsStr);
      const extra = parseLuaRequestOptions(options);
      if ("error" in extra) {
        return JSON.stringify({
          success: false,
          result: "Error: " + extra.error,
        });
      }
      const result = await requestChatData(
        {
          formated: promptbody,
          bias: {},
          currentChar: ctx.getScriptingRequestCharacter(),
          triggerTarget: ctx.state.chatTarget,
          useStreaming: options.streaming === true,
          forceStreaming: options.streaming === true,
          noMultiGen: true,
          ...extra.request,
        },
        "model",
      );
      return await serializeLuaLlmResult(result);
    };
  },
};
