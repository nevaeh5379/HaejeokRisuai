import { getLogger } from "@logtape/logtape";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "chat"]);

/**
 * Scripting API definition for `getChatLength`.
 * Returns the number of messages in the current chat,
 * or 0 when there is no chat.
 *
 * `getChatLength` 스크립팅 API 정의입니다.
 * 현재 채팅의 메시지 개수를 반환하며, 채팅이 없으면 0을 반환합니다.
 */
export const getChatLengthApi: ScriptingApiDefinition = {
  name: "getChatLength",
  /**
   * Creates the `getChatLength` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `getChatLength` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return (id: string) => {
      logger.debug("getChatLength called", { mode: ctx.mode });
      return ctx.state.chat?.message.length ?? 0;
    };
  },
};