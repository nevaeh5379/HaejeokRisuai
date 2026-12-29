import { getLogger } from "@logtape/logtape";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "chat"]);

/**
 * Scripting API definition for `insertChat`.
 * Inserts a new message with the given role and value at the given index of
 * the current chat when the id is a safe id and a chat exists, marking the
 * messages as mutated.
 *
 * `insertChat` 스크립팅 API 정의.
 * id가 안전한 id이고 채팅이 존재하는 경우 주어진 역할과 값으로 새 메시지를
 * 현재 채팅의 주어진 인덱스에 삽입하며, 메시지가 변경되었음을 표시함.
 */
export const insertChatApi: ScriptingApiDefinition = {
  name: "insertChat",
  /**
   * Creates the `insertChat` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `insertChat` 핸들러를 생성함.
   */
  create: (ctx) => {
    return (id: string, index: number, role: string, value: string) => {
      logger.debug(
        "insertChat called: index={index}, role={role}, length={length}",
        {
          index,
          role,
          length: ctx.state.chat?.message.length ?? 0,
          mode: ctx.mode,
        },
      );
      if (!ctx.safeIds.has(id) || !ctx.state.chat) {
        logger.debug("insertChat: permission denied or no chat available");
        return;
      }

      const roleData: "user" | "char" = role === "user" ? "user" : "char";
      ctx.state.chat.message.splice(index, 0, {
        chatId: crypto.randomUUID(),
        illustrations: [],
        role: roleData,
        data: value,
        saying: "",
        time: Date.now(),
        generationInfo: {},
        promptInfo: {},
        name: "",
        otherUser: false,
        disabled: false,
        isComment: false,
      });
      ctx.state.messagesMutated = true;
    };
  },
};