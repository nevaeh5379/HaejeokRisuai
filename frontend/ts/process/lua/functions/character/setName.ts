import { getLogger } from "@logtape/logtape";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "character"]);

/**
 * Scripting API definition for `setName`.
 * Sets the character's name when the id is a safe id, throwing on invalid
 * data types.
 *
 * `setName` 스크립팅 API 정의.
 * id가 안전한 id인 경우 캐릭터의 이름을 설정하며, 잘못된 데이터 타입인 경우
 * 예외를 발생시킴.
 */
export const setNameApi: ScriptingApiDefinition = {
  name: "setName",
  /**
   * Creates the `setName` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `setName` 핸들러를 생성함.
   */
  create: (ctx) => {
    return (id: string, name: string) => {
      logger.debug("setName called: id={id}, nameLength={nameLength}", {
        id,
        nameLength: typeof name === "string" ? name.length : 0,
        mode: ctx.mode,
      });
      if (!ctx.safeIds.has(id)) {
        logger.debug("setName: permission denied");
        return;
      }
      if (typeof name !== "string") throw new Error("Invalid data type");
      const scriptingChar = ctx.markStoredScriptingCharacterDirty();
      if (scriptingChar) scriptingChar.name = name;
    };
  },
};