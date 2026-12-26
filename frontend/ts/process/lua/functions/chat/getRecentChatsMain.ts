import { getLogger } from "@logtape/logtape";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "chat"]);

/**
 * Scripting API definition for `getRecentChatsMain`.
 * Returns up to `count` most recent chat messages as a JSON string array,
 * where each entry contains the `role`, `data`, and `time` fields.
 *
 * `getRecentChatsMain` 스크립팅 API 정의.
 * 가장 최근의 채팅 메시지 최대 `count`개를 JSON 문자열 배열로 반환하며,
 * 각 항목은 `role`, `data`, `time` 필드를 포함함.
 */
export const getRecentChatsMainApi: ScriptingApiDefinition = {
  name: "getRecentChatsMain",
  /**
   * Creates the `getRecentChatsMain` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `getRecentChatsMain` 핸들러를 생성함.
   */
  create: (ctx) => {
    return (id: string, count: number) => {
      logger.debug("getRecentChatsMain called: count={count}", { count, mode: ctx.mode });
      const chats = ctx.state.chat?.message ?? [];
      const safeCount = Math.max(0, Math.floor(count || 0));
      const start = Math.max(0, chats.length - safeCount);
      return JSON.stringify(
        chats.slice(start).map((v) => ({
          role: v.role,
          data: v.data,
          time: v.time ?? 0,
          chatId: v.chatId,
        })),
      );
    };
  },
};