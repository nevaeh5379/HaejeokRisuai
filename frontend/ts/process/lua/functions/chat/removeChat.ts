import { getLogger } from "@logtape/logtape";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "chat"]);

/**
 * Scripting API definition for `removeChat`.
 * Removes the message at the given index from the current chat when the id
 * is a safe id and a chat exists, marking the messages as mutated only when
 * a message was actually removed.
 *
 * `removeChat` 스크립팅 API 정의.
 * id가 안전한 id이고 채팅이 존재하는 경우 현재 채팅에서 주어진 인덱스의 메시지를
 * 제거하며, 실제로 메시지가 제거된 경우에만 메시지가 변경되었음을 표시함.
 */
export const removeChatApi: ScriptingApiDefinition = {
  name: "removeChat",
  /**
   * Creates the `removeChat` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `removeChat` 핸들러를 생성함.
   */
  create: (ctx) => {
    return (id: string, index: number) => {
      logger.debug("removeChat called: index={index}, length={length}", {
        index,
        length: ctx.state.chat?.message.length ?? 0,
        mode: ctx.mode,
      });
      if (!ctx.safeIds.has(id) || !ctx.state.chat) {
        logger.debug("removeChat: permission denied or no chat available");
        return;
      }

      if (ctx.state.chat.message.splice(index, 1).length > 0) {
        ctx.state.messagesMutated = true;
        ctx.state.scheduleFlushMessages?.();
      }
    };
  },
};