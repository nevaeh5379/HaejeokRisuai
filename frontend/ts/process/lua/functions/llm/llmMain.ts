import { getLogger } from "@logtape/logtape";
import { getInlayAsset } from "../../../files/inlays";
import { requestChatData } from "../../../request/chatRequestOrchestrator";
import { collectLuaStreamText, parseLuaOptions } from "./shared";
import type { MultiModal, OpenAIChat } from "@risuai/chat-core/types.ts";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "llm"]);

/**
 * Scripting API definition for `LLMMain`.
 * Sends the given prompt to the main chat model and returns the result as a
 * JSON string. Supports multimodal inlay expansion and streaming through the
 * options string. The API is only available for ids present in the context's
 * low level id set.
 *
 * `LLMMain` 스크립팅 API 정의입니다.
 * 주어진 프롬프트를 메인 채팅 모델에 보내고 결과를 JSON 문자열로 반환합니다.
 * 옵션 문자열을 통해 멀티모달 인레이 확장 및 스트리밍을 지원합니다.
 * 이 API는 컨텍스트의 로우 레벨(low level) ID 집합에 포함된 ID에 대해서만
 * 사용할 수 있습니다.
 */
export const llmMainApi: ScriptingApiDefinition = {
  name: "LLMMain",
  /**
   * Creates the `LLMMain` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `LLMMain` 핸들러를 생성합니다.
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
        promptLength: promptStr?.length ?? 0,
        mode: ctx.mode,
      });
      const prompt: {
        role: string;
        content: string;
      }[] = JSON.parse(promptStr);
      if (!ctx.lowLevelIds.has(id)) {
        logger.debug("LLMMain: permission denied");
        return;
      }

      const promptbody: OpenAIChat[] = prompt.map((dict) => {
        let role: "system" | "user" | "assistant" = "assistant";
        switch (dict["role"]) {
          case "system":
          case "sys":
            role = "system";
            break;
          case "user":
            role = "user";
            break;
          case "assistant":
          case "bot":
          case "char": {
            role = "assistant";
            break;
          }
        }

        return {
          content: dict["content"] ?? "",
          role: role,
        };
      });

      if (useMultimodal) {
        for (const msg of promptbody) {
          const inlays: string[] = [];
          msg.content = msg.content.replace(
            /{{(inlay|inlayed|inlayeddata)::(.+?)}}/g,
            (match: string, p1: string, p2: string) => {
              if (msg.role === "assistant") {
                if (p2 && p1 === "inlayeddata") inlays.push(p2);
              } else if (p2) inlays.push(p2);

              return "";
            },
          );

          const multimodals: MultiModal[] = [];
          for (const inlay of inlays) {
            const inlayData = await getInlayAsset(inlay);
            if (inlayData) {
              multimodals.push({
                type: inlayData.type,
                base64: inlayData.data,
                width: inlayData.width,
                height: inlayData.height,
              });
            }
          }

          msg.multimodals =
            multimodals.length > 0 ? multimodals : undefined;
        }
      }

      const options = parseLuaOptions(optionsStr) as {
        streaming?: boolean;
      };
      const result = await requestChatData(
        {
          formated: promptbody,
          bias: {},
          currentChar: ctx.getScriptingRequestCharacter(),
          triggerTarget: ctx.state.chatTarget,
          useStreaming: options.streaming === true,
          forceStreaming: options.streaming === true,
          noMultiGen: true,
        },
        "model",
      );

      if (result.type === "fail") {
        return JSON.stringify({
          success: false,
          result: "Error: " + result.result,
        });
      }

      if (result.type === "streaming") {
        try {
          return JSON.stringify({
            success: true,
            result: await collectLuaStreamText(result.result),
          });
        } catch (error) {
          return JSON.stringify({
            success: false,
            result: "Error: " + error,
          });
        }
      }

      if (result.type === "multiline") {
        return JSON.stringify({
          success: false,
          result: result.result,
        });
      }

      return JSON.stringify({
        success: true,
        result: result.result,
      });
    };
  },
};