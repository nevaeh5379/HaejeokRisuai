import { getLogger } from "@logtape/logtape";
import { getUserName } from "../../../../util/util";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "persona"]);

/**
 * Scripting API definition for `getPersonaName`.
 * Returns the persona's name for the current chat target.
 *
 * `getPersonaName` 스크립팅 API 정의.
 * 현재 채팅 대상의 페르소나 이름을 반환함.
 */
export const getPersonaNameApi: ScriptingApiDefinition = {
  name: "getPersonaName",
  /**
   * Creates the `getPersonaName` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `getPersonaName` 핸들러를 생성함.
   */
  create: (ctx) => {
    return (id: string) => {
      logger.debug("getPersonaName called: id={id}", { id, mode: ctx.mode });
      return getUserName(ctx.state.chatTarget);
    };
  },
};