import { getLogger } from "@logtape/logtape";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "vars"]);

/**
 * Gets the value of a chat variable by its key.
 * 키를 통해 채팅 변수의 값을 가져옵니다.
 */
export const getChatVarApi: ScriptingApiDefinition = {
  name: "getChatVar",
  create: (ctx) => (id: string, key: string) => {
    logger.debug("getChatVar called: {key}", { key, mode: ctx.mode });

    return ctx.state.getVar?.(key) ?? "";
  },
};