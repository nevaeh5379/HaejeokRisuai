import type { ScriptingApiDefinition } from "../../types";

/**
 * Scripting API definition for `stopChat`.
 * Stops the current chat sending/generation when the given id is a safe id.
 *
 * `stopChat` 스크립팅 API 정의입니다.
 * 주어진 id가 안전한 id인 경우 현재 채팅 전송/생성을 중지합니다.
 */
export const stopChatApi: ScriptingApiDefinition = {
  name: "stopChat",
  /**
   * Creates the `stopChat` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `stopChat` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return (id: string) => {
      if (!ctx.safeIds.has(id)) return;

      ctx.state.stopSending = true;
    };
  },
};