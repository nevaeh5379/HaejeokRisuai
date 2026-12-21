import { getLogger } from "@logtape/logtape";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "character"]);

/**
 * Scripting API definition for `getDescription`.
 * Returns the character's description when the id is a safe id, throwing
 * if the character is missing or is a group.
 *
 * `getDescription` 스크립팅 API 정의입니다.
 * id가 안전한 id인 경우 캐릭터의 설명을 반환하며, 캐릭터가 없거나 그룹인
 * 경우 예외를 발생시킵니다.
 */
export const getDescriptionApi: ScriptingApiDefinition = {
  name: "getDescription",
  /**
   * Creates the `getDescription` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `getDescription` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return (id: string) => {
      logger.debug("getDescription called: id={id}", { id, mode: ctx.mode });
      if (!ctx.safeIds.has(id)) {
        logger.debug("getDescription: permission denied");
        return;
      }
      const scriptingChar = ctx.getScriptingCharacter();
      if (!scriptingChar || scriptingChar.type === "group") {
        throw new Error("Character is a group");
      }

      return scriptingChar.desc;
    };
  },
};