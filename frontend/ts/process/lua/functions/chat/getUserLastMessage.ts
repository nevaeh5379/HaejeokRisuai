import { getLogger } from "@logtape/logtape";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "chat"]);

/**
 * Scripting API definition for `getUserLastMessage`.
 * Returns the data of the most recent message sent by the user,
 * or an empty string when no user message exists.
 *
 * `getUserLastMessage` 스크립팅 API 정의입니다.
 * 사용자가 보낸 가장 최근 메시지의 데이터를 반환하며,
 * 사용자 메시지가 없으면 빈 문자열을 반환합니다.
 */
export const getUserLastMessageApi: ScriptingApiDefinition = {
  name: "getUserLastMessage",
  /**
   * Creates the `getUserLastMessage` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `getUserLastMessage` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return (id: string) => {
      logger.debug("getUserLastMessage called", { mode: ctx.mode });
      const chat = ctx.state.chat;
      if (!chat) {
        logger.debug("getUserLastMessage: no chat available");
        return "";
      }

      let pointer = chat.message.length - 1;
      while (pointer >= 0) {
        if (chat.message[pointer].role === "user") {
          const messageData = chat.message[pointer].data;
          return messageData;
        }
        pointer--;
      }

      return "";
    };
  },
};