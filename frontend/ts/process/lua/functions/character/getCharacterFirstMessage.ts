import { getLogger } from "@logtape/logtape";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "character"]);

/**
 * Scripting API definition for `getCharacterFirstMessage`.
 * Returns the character's first message, or an empty string if no character
 * is available.
 *
 * `getCharacterFirstMessage` 스크립팅 API 정의.
 * 캐릭터의 첫 메시지를 반환하며, 사용 가능한 캐릭터가 없는 경우 빈 문자열을
 * 반환함.
 */
export const getCharacterFirstMessageApi: ScriptingApiDefinition = {
  name: "getCharacterFirstMessage",
  /**
   * Creates the `getCharacterFirstMessage` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `getCharacterFirstMessage` 핸들러를 생성함.
   */
  create: (ctx) => {
    return (id: string, index?: number | null) => {
      logger.debug("getCharacterFirstMessage called: id={id}", {
        id,
        index,
        mode: ctx.mode,
      });
      const selchar = ctx.getScriptingCharacter();
      if (!selchar) return "";
      if (index === undefined || index === null || index === -1) {
        return selchar.firstMessage ?? "";
      }
      if ("alternateGreetings" in selchar && Array.isArray(selchar.alternateGreetings)) {
        return selchar.alternateGreetings[index] ?? "";
      }
      return "";
    };
  },
};