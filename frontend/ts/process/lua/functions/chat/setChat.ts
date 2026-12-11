import type { ScriptingApiDefinition } from "../../types";

/**
 * Scripting API definition for `setChat`.
 * Replaces the data of the chat message at the given index when the id is
 * a safe id and the value actually changes, marking the messages as mutated.
 *
 * `setChat` 스크립팅 API 정의입니다.
 * id가 안전한 id이고 값이 실제로 변경되는 경우 주어진 인덱스의 채팅 메시지
 * 데이터를 교체하며, 메시지가 변경되었음을 표시합니다.
 */
export const setChatApi: ScriptingApiDefinition = {
  name: "setChat",
  /**
   * Creates the `setChat` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `setChat` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return (id: string, index: number, value: string) => {
      if (!ctx.safeIds.has(id)) return;

      const message = ctx.state.chat?.message?.at(index);
      if (message) {
        const newValue = value ?? "";
        if (message.data !== newValue) {
          message.data = newValue;
          ctx.state.messagesMutated = true;
        }
      }
    };
  },
};