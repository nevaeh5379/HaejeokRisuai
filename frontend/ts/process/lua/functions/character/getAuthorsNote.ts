import { getLogger } from "@logtape/logtape";
import { NoteSource } from "../../../../chat/authorNote";
import type { ScriptingApiDefinition } from "../../types";

const logger = getLogger(["haejeok", "lua", "character"]);

/**
 * Scripting API definition for `getAuthorsNote`.
 * Returns the author's note content, using the chat-local note when the note
 * source is local and the raw global note otherwise.
 *
 * `getAuthorsNote` 스크립팅 API 정의입니다.
 * 저자의 노트 내용을 반환하며, 노트 소스가 로컬인 경우 채팅 로컬 노트를
 * 사용하고 그 외의 경우 원본 글로벌 노트를 사용합니다.
 */
export const getAuthorsNoteApi: ScriptingApiDefinition = {
  name: "getAuthorsNote",
  /**
   * Creates the `getAuthorsNote` handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 `getAuthorsNote` 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return (id: string) => {
      logger.debug("getAuthorsNote called: id={id}", { id, mode: ctx.mode });
      const chat = ctx.state.chat;
      if (!chat) return "";
      return NoteSource.get(chat).mode === "local"
        ? (chat.note ?? "")
        : (ctx.state.authorNoteRaw ?? "");
    };
  },
};