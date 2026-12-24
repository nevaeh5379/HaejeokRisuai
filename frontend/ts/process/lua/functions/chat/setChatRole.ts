import { getLogger } from "@logtape/logtape";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "chat"]);

/**
 * Scripting API definition for `setChatRole`.
 * Sets the role of the chat message at the given index to `user` or `char`
 * when the id is a safe id and the message exists, marking the messages as
 * mutated.
 *
 * `setChatRole` 스크립팅 API 정의.
 * id가 안전한 id이고 메시지가 존재하는 경우 주어진 인덱스의 채팅 메시지 역할을
 * `user` 또는 `char`로 설정하며, 메시지가 변경되었음을 표시함.
 */
export const setChatRoleApi: ScriptingApiDefinition = {
  name: "setChatRole",
  /**
   * Creates the `setChatRole` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `setChatRole` 핸들러를 생성함.
   */
  create: (ctx) => {
    return (id: string, index: number, value: string) => {
      logger.debug("setChatRole called: index={index}, role={role}", {
        index,
        role: value,
        mode: ctx.mode,
      });
      if (!ctx.safeIds.has(id)) {
        logger.debug("setChatRole: permission denied");
        return;
      }

      const message = ctx.state.chat?.message.at(index);
      if (message) {
        message.role = value === "user" ? "user" : "char";
        ctx.state.messagesMutated = true;
        ctx.state.scheduleFlushMessages?.();
      }
    };
  },
};