import { getLogger } from "@logtape/logtape";
import { requestChatData } from "../../../request/chatRequestOrchestrator";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "llm"]);

/**
 * Scripting API definition for `simpleLLM`.
 * Sends a single user prompt to the main chat model without streaming and
 * returns the success flag and the result as an object. The API is only
 * available for ids present in the context's low level id set.
 *
 * `simpleLLM` 스크립팅 API 정의.
 * 단일 사용자 프롬프트를 스트리밍 없이 메인 채팅 모델에 보내고 성공 여부와
 * 결과를 객체로 반환함. 이 API는 컨텍스트의 로우 레벨 ID 집합에 포함된
 * ID에 대해서만 사용 가능함.
 */
export const simpleLlmApi: ScriptingApiDefinition = {
  name: "simpleLLM",
  /**
   * Creates the `simpleLLM` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `simpleLLM` 핸들러를 생성함.
   */
  create: (ctx) => {
    return async (id: string, prompt: string) => {
      logger.debug("simpleLLM called: promptLength={promptLength}", {
        promptLength: typeof prompt === "string" ? prompt.length : 0,
        mode: ctx.mode,
      });
      if (!ctx.lowLevelIds.has(id)) {
        logger.debug("simpleLLM: permission denied");
        return;
      }

      if (ctx.state.messagesMutated) {
        await ctx.state.flushMessages?.();
      }

      const result = await requestChatData(
        {
          formated: [
            {
              role: "user",
              content: prompt,
            },
          ],
          bias: {},
          currentChar: ctx.getScriptingRequestCharacter(),
          triggerTarget: ctx.state.chatTarget,
          useStreaming: false,
          noMultiGen: true,
        },
        "model",
      );

      if (result.type === "fail") {
        return {
          success: false,
          result: "Error: " + result.result,
        };
      }

      if (result.type === "streaming" || result.type === "multiline") {
        return {
          success: false,
          result: result.result,
        };
      }

      return {
        success: true,
        result: result.result,
      };
    };
  },
};