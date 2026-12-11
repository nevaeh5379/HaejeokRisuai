import type { ScriptingApiDefinition } from "../../types";

/**
 * Sets a chat variable value, but only when the character id is allowed
 * (present in the safe ids or edit display ids).
 * 캐릭터 id가 허용된 경우(안전한 id 목록 또는 편집 표시 id 목록에 포함된 경우)에만
 * 채팅 변수 값을 설정합니다.
 */
export const setChatVarApi: ScriptingApiDefinition = {
  name: "setChatVar",
  create: (ctx) => (id: string, key: string, value: string) => {
    if (!ctx.safeIds.has(id) && !ctx.editDisplayIds.has(id)) {
      return;
    }

    ctx.state.setVar?.(key, value);
  },
};