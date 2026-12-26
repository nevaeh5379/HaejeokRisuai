import { getLogger } from "@logtape/logtape";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "chat"]);

/**
 * Scripting API definition for `getCharacterLastMessage`.
 * Returns the data of the most recent message sent by the character.
 * If no character message exists, it falls back to the character's
 * first message.
 *
 * `getCharacterLastMessage` 스크립팅 API 정의.
 * 캐릭터가 보낸 가장 최근 메시지의 데이터를 반환함.
 * 캐릭터 메시지가 없는 경우 캐릭터의 첫 메시지로 대체함.
 */
export const getCharacterLastMessageApi: ScriptingApiDefinition = {
  name: "getCharacterLastMessage",
  /**
   * Creates the `getCharacterLastMessage` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `getCharacterLastMessage` 핸들러를 생성함.
   */
  create: (ctx) => {
    return () => {
      logger.debug("getCharacterLastMessage called", { mode: ctx.mode });
      const chat = ctx.state.chat;
      if (!chat) {
        logger.debug("getCharacterLastMessage: no chat available");
        return "";
      }

      const selchar = ctx.getScriptingCharacter();

      let pointer = chat.message.length - 1;
      while (pointer >= 0) {
        if (chat.message[pointer].role === "char") {
          const messageData = chat.message[pointer].data;
          return messageData;
        }
        pointer--;
      }

      const fmIndex = chat.fmIndex ?? -1;
      if (fmIndex === -1) {
        return selchar?.firstMessage ?? "";
      }
      if (
        selchar &&
        "alternateGreetings" in selchar &&
        Array.isArray(selchar.alternateGreetings)
      ) {
        return selchar.alternateGreetings[fmIndex] ?? "";
      }
      return "";
    };
  },
};