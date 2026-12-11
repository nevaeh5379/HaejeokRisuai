import { AuthorNoteError } from "@risuai/protocol/src/authorNotes.ts";
import { updateActiveChat } from "src/ts/storage/sql/activeCharacter.svelte";
import { alertToast } from "../../../../alert";
import { NoteSource } from "../../../../authorNote";
import { getSqlStorage } from "../../../../storage/sql/sqlStorageFactory";
import { language } from "../../../../../lang";
import type { ScriptingApiDefinition } from "../../types";

/**
 * Scripting API definition for the author's note setter (`setAuthorsNoteMain`).
 * Updates the chat-local note or the global author's note depending on the note
 * source, respecting safe ids, edit display ids, and write permissions.
 *
 * 저자 노트 설정기(`setAuthorsNoteMain`)용 스크립팅 API 정의입니다.
 * 노트 소스에 따라 채팅 로컬 노트 또는 글로벌 저자 노트를 갱신하며,
 * 안전한 id, 편집 표시 id, 쓰기 권한을 존중합니다.
 */
export const setAuthorsNoteMainApi: ScriptingApiDefinition = {
  name: "setAuthorsNoteMain",
  /**
   * Creates the author's note setter handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 저자 노트 설정기 핸들러를 생성합니다.
   */
  create: (ctx) => {
    return async (id: string, content: string) => {
      if (!ctx.safeIds.has(id) || typeof content !== "string") {
        return false;
      }
      const chat = ctx.state.chat;
      if (!chat) return false;
      const source = NoteSource.get(chat);
      if (source.mode === "local") {
        chat.note = content;
        void updateActiveChat({ note: content });
        return true;
      }
      if (ctx.editDisplayIds.has(id)) return false;
      const storage = await getSqlStorage();
      if (!(await storage.authorNote.scriptWrite.get())) {
        alertToast(language.globalAuthorNote.scriptBlocked);
        return false;
      }
      let note = ctx.state.authorNote;
      if (note === undefined || note?.id !== source.noteId) {
        try {
          note = await storage.authorNote.load(source.noteId);
        } catch (error) {
          if (error instanceof AuthorNoteError && error.code === "missing") {
            note = null;
          } else throw error;
        }
        ctx.state.authorNote = note;
      }
      if (!note || note.id === "__none__") return false;
      try {
        await note.update({ content });
        ctx.state.authorNoteRaw = content;
        return true;
      } catch (error) {
        if (!(error instanceof AuthorNoteError)) throw error;
        alertToast(language.globalAuthorNote.scriptConflict);
        return false;
      }
    };
  },
};