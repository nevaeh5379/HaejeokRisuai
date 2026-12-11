import { getLogger } from "@logtape/logtape";
import { getGlobalChatVar } from "../../../../parser/chatVar.svelte";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "vars"]);

/**
 * Gets the value of a global variable, resolved from request-level,
 * local chat-level, then app-wide global variables.
 * 전역 변수의 값을 요청 수준, 로컬 채팅 수준, 그리고 앱 전체 전역 변수
 * 순서로 해석하여 가져옵니다.
 */
export const getGlobalVarApi: ScriptingApiDefinition = {
  name: "getGlobalVar",
  create: (ctx) => (id: string, key: string) => {
    logger.debug("getGlobalVar called: {key}", { key, mode: ctx.mode });

    return getGlobalChatVar(key, ctx.state.chatTarget);
  },
};