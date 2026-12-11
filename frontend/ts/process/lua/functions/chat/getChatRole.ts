import { getLogger } from "@logtape/logtape";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "chat"]);

/**
 * Scripting API definition for `getChatRole`.
 * Returns the role of the chat message at the given index,
 * or an empty string when the message does not exist.
 *
 * `getChatRole` 스크립팅 API 정의입니다.
 * 주어진 인덱스의 채팅 메시지의 역할을 반환하며,
 * 메시지가 없으면 빈 문자열을 반환합니다.
 */
export const getChatRoleApi: ScriptingApiDefinition = {
  name: "getChatRole",
  /**
   * Creates the `getChatRole` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `getChatRole` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return (id: string, index: number) => {
      logger.debug("getChatRole called: index={index}", { index, mode: ctx.mode });
      const chat = ctx.state.chat?.message.at(index);
      return chat?.role ?? "";
    };
  },
};