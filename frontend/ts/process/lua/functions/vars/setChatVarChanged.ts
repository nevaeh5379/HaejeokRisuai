import { getLogger } from "@logtape/logtape";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "vars"]);

/**
 * Sets a chat variable value and returns true only if the value actually
 * changed. Only allowed when the character id is in the safe ids or edit
 * display ids; otherwise it returns without changing anything.
 * 채팅 변수 값을 설정하고 값이 실제로 변경된 경우에만 true를 반환함.
 * 캐릭터 id가 안전한 id 목록 또는 편집 표시 id 목록에 있는 경우에만 허용되며,
 * 그 외에는 아무것도 변경하지 않고 반환함.
 */
export const setChatVarChangedApi: ScriptingApiDefinition = {
  name: "setChatVarChanged",
  create: (ctx) => (id: string, key: string, value: string) => {
    logger.debug("setChatVarChanged called: {key}", {
      key,
      valueLength: typeof value === "string" ? value.length : 0,
      mode: ctx.mode,
    });

    if (!ctx.safeIds.has(id) && !ctx.editDisplayIds.has(id)) {
      logger.debug("setChatVarChanged denied: id not allowed: {id}", {
        id,
        key,
        mode: ctx.mode,
      });
      return;
    }

    if (ctx.state.setVar?.(key, value) === true) return true;
  },
};