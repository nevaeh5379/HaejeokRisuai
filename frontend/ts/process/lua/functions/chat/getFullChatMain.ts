import { getLogger } from "@logtape/logtape";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "chat"]);

/**
 * Scripting API definition for `getFullChatMain`.
 * Returns all chat messages as a JSON string, where each entry contains
 * the `role`, `data`, and `time` fields.
 *
 * `getFullChatMain` 스크립팅 API 정의.
 * 모든 채팅 메시지를 JSON 문자열로 반환하며, 각 항목은
 * `role`, `data`, `time` 필드를 포함함.
 */
export const getFullChatMainApi: ScriptingApiDefinition = {
  name: "getFullChatMain",
  /**
   * Creates the `getFullChatMain` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `getFullChatMain` 핸들러를 생성함.
   */
  create: (ctx) => {
    return () => {
      logger.debug("getFullChatMain called: length={length}", {
        length: ctx.state.chat?.message.length ?? 0,
        mode: ctx.mode,
      });
      const data = JSON.stringify(
        (ctx.state.chat?.message ?? []).map((v) => {
          return {
            role: v.role,
            data: v.data,
            time: v.time ?? 0,
            chatId: v.chatId,
          };
        }),
      );
      return data;
    };
  },
};