import type { ScriptingApiDefinition } from "../../types";

/**
 * Scripting API definition for `cutChat`.
 * Cuts the current chat message list down to the given `[start, end)` slice
 * range when the id is a safe id and a chat exists, marking the messages as
 * mutated.
 *
 * `cutChat` 스크립팅 API 정의입니다.
 * id가 안전한 id이고 채팅이 존재하는 경우 현재 채팅 메시지 목록을
 * 주어진 `[start, end)` 슬라이스 범위로 자르며, 메시지가 변경되었음을 표시합니다.
 */
export const cutChatApi: ScriptingApiDefinition = {
  name: "cutChat",
  /**
   * Creates the `cutChat` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `cutChat` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return (id: string, start: number, end: number) => {
      if (!ctx.safeIds.has(id) || !ctx.state.chat) return;

      ctx.state.chat.message = ctx.state.chat.message.slice(start, end);
      ctx.state.messagesMutated = true;
    };
  },
};