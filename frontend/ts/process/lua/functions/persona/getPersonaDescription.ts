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
 * `getPersonaDescription` 스크립팅 API 정의.
 * 현재 스크립팅 캐릭터와 채팅 대상 기준으로 매크로가 해석된 페르소나 설명
 * 프롬프트를 반환함.
 */
export const getPersonaDescriptionApi: ScriptingApiDefinition = {
  name: "getPersonaDescription",
  /**
   * Creates the `getPersonaDescription` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `getPersonaDescription` 핸들러를 생성함.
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