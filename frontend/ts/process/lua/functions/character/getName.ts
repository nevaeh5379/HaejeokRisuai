import { getLogger } from "@logtape/logtape";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "character"]);

/**
 * Scripting API definition for `getName`.
 * Returns the character's name, or an empty string if no character is available.
 *
 * `getName` 스크립팅 API 정의입니다.
 * 캐릭터의 이름을 반환하며, 사용 가능한 캐릭터가 없는 경우 빈 문자열을 반환합니다.
 */
export const getNameApi: ScriptingApiDefinition = {
  name: "getName",
  /**
   * Creates the `getName` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `getName` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return (id: string) => {
      logger.debug("getName called: id={id}", { id, mode: ctx.mode });
      return ctx.getScriptingCharacter()?.name ?? "";
    };
  },
};