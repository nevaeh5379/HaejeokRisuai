import { getLogger } from "@logtape/logtape";
import { getUserName } from "../../../../util/util";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "persona"]);

/**
 * Scripting API definition for `getPersonaName`.
 * Returns the persona's name for the current chat target.
 *
 * `getPersonaName` 스크립팅 API 정의입니다.
 * 현재 채팅 targetType 대한 페르소나의 이름을 반환합니다.
 */
export const getPersonaNameApi: ScriptingApiDefinition = {
  name: "getPersonaName",
  /**
   * Creates the `getPersonaName` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `getPersonaName` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return (id: string) => {
      logger.debug("getPersonaName called: id={id}", { id, mode: ctx.mode });
      return getUserName(ctx.state.chatTarget);
    };
  },
};