import { getLogger } from "@logtape/logtape";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "chat"]);

/**
 * Scripting API definition for `getChatMain`.
 * Returns the chat message at the given index as a JSON string containing
 * the `role`, `data`, and `time` fields, or `null` when the index is missing.
 *
 * `getChatMain` 스크립팅 API 정의.
 * 주어진 인덱스의 채팅 메시지를 `role`, `data`, `time` 필드를 담은
 * JSON 문자열로 반환하며, 인덱스가 없으면 `null`을 반환함.
 */
export const getChatMainApi: ScriptingApiDefinition = {
  name: "getChatMain",
  /**
   * Creates the `getChatMain` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `getChatMain` 핸들러를 생성함.
   */
  create: (ctx) => {
    return (id: string, index: number) => {
      logger.debug("getChatMain called: index={index}", { index, mode: ctx.mode });
      const chat = ctx.state.chat?.message.at(index);
      if (!chat) {
        logger.debug("getChatMain: index not found", { index });
        return JSON.stringify(null);
      }

      const data = {
        role: chat.role,
        data: chat.data,
        time: chat.time ?? 0,
        chatId: chat.chatId,
      };
      return JSON.stringify(data);
    };
  },
};