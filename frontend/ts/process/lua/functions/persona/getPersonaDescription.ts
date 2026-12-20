import { getLogger } from "@logtape/logtape";
import { getPersonaPrompt } from "../../../../util/util";
import { risuChatParser } from "../../../../parser/parser.svelte";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "persona"]);

/**
 * Scripting API definition for `getPersonaDescription`.
 * Returns the persona description prompt with macros parsed against the
 * current scripting character and chat target.
 *
 * `getPersonaDescription` 스크립팅 API 정의입니다.
 * 현재 스크립팅 캐릭터와 채팅 targetType 대해 매크가 해석된 페르소나 설명
 * 프롬프트를 반환합니다.
 */
export const getPersonaDescriptionApi: ScriptingApiDefinition = {
  name: "getPersonaDescription",
  /**
   * Creates the `getPersonaDescription` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `getPersonaDescription` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return async (id: string) => {
      logger.debug("getPersonaDescription called: id={id}", {
        id,
        mode: ctx.mode,
      });
      const scriptingChar = ctx.getScriptingCharacter();
      const personaPrompt = await getPersonaPrompt(ctx.state.chatTarget);
      return risuChatParser(personaPrompt, {
        chara: scriptingChar,
        chatTarget: ctx.state.chatTarget,
      });
    };
  },
};