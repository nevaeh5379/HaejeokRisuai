import { getLogger } from "@logtape/logtape";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "chat"]);

/**
 * Scripting API definition for `cutChat`.
 * Cuts the current chat message list down to the given `[start, end)` slice
 * range when the id is a safe id and a chat exists, marking the messages as
 * mutated.
 *
 * `cutChat` 스크립팅 API 정의.
 * id가 안전한 id이고 채팅이 존재하는 경우 현재 채팅 메시지 목록을
 * 주어진 `[start, end)` 슬라이스 범위로 자르며, 메시지가 변경되었음을 표시함.
 */
export const cutChatApi: ScriptingApiDefinition = {
  name: "cutChat",
  /**
   * Creates the `cutChat` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `cutChat` 핸들러를 생성함.
   */
  create: (ctx) => {
    return (id: string, start: number, end: number) => {
      logger.debug("cutChat called: start={start}, end={end}, length={length}", {
        start,
        end,
        length: ctx.state.chat?.message.length ?? 0,
        mode: ctx.mode,
      });
      if (!ctx.safeIds.has(id) || !ctx.state.chat) {
        logger.debug("cutChat: permission denied or no chat available");
        return;
      }

      ctx.state.chat.message = ctx.state.chat.message.slice(start, end);
      ctx.state.messagesMutated = true;
      ctx.state.scheduleFlushMessages?.();
    };
  },
};