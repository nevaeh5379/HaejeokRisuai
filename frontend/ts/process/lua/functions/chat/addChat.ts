import type { ScriptingApiDefinition } from "../../types";

/**
 * Scripting API definition for `addChat`.
 * Appends a new message with the given role and value to the end of the
 * current chat when the id is a safe id and a chat exists, marking the
 * messages as mutated.
 *
 * `addChat` 스크립팅 API 정의입니다.
 * id가 안전한 id이고 채팅이 존재하는 경우 주어진 역할과 값으로 새 메시지를
 * 현재 채팅의 끝에 추가하며, 메시지가 변경되었음을 표시합니다.
 */
export const addChatApi: ScriptingApiDefinition = {
  name: "addChat",
  /**
   * Creates the `addChat` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `addChat` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return (id: string, role: string, value: string) => {
      if (!ctx.safeIds.has(id) || !ctx.state.chat) return;

      const roleData: "user" | "char" = role === "user" ? "user" : "char";
      ctx.state.chat.message.push({
        role: roleData,
        data: value ?? "",
      });
      ctx.state.messagesMutated = true;
    };
  },
};