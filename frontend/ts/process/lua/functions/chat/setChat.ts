import { getLogger } from "@logtape/logtape";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "chat"]);

/**
 * Scripting API definition for `setChat`.
 * Replaces the data of the chat message at the given index when the id is
 * a safe id and the value actually changes, marking the messages as mutated.
 *
 * `setChat` 스크립팅 API 정의.
 * id가 안전한 id이고 값이 실제로 변경되는 경우 주어진 인덱스의 채팅 메시지
 * 데이터를 교체하며, 메시지가 변경되었음을 표시함.
 */
export const setChatApi: ScriptingApiDefinition = {
  name: "setChat",
  /**
   * Creates the `setChat` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `setChat` 핸들러를 생성함.
   */
  create: (ctx) => {
    return (id: string, index: number, value: string) => {
      logger.debug("setChat called: index={index}, length={length}", {
        index,
        length: typeof value === "string" ? value.length : 0,
        mode: ctx.mode,
      });
      if (!ctx.safeIds.has(id)) {
        logger.debug("setChat: permission denied");
        return;
      }

      const message = ctx.state.chat?.message.at(index);
      if (message) {
        const newValue = value;
        if (message.data !== newValue) {
          message.data = newValue;
          ctx.state.messagesMutated = true;
          ctx.state.scheduleFlushMessages?.();
        }
      }
    };
  },
};