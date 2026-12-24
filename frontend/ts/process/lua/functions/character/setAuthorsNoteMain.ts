import { getLogger } from "@logtape/logtape";
import { AuthorNoteError } from "@risuai/protocol/src/authorNotes.ts";
import { activeSelection } from "../../../../storage/sql/activeSelection.svelte";
import { alertToast } from "../../../../gui/alert";
import { NoteSource } from "../../../../chat/authorNote";
import { getSqlStorage } from "../../../../storage/sql/sqlStorageFactory";
import * as m from "src/paraglide/messages";
import type { ScriptingApiDefinition, ScriptingEngineState } from "../../types";

const logger = getLogger(["haejeok", "lua", "character"]);

type AuthorNoteStorage = Awaited<ReturnType<typeof getSqlStorage>>;

/**
 * Loads and caches the global author note handle for the current execution.
 * 현재 실행을 위한 전역 저자 노트 핸들을 불러와 캐시함.
 *
 * @param state - Scripting state holding the cached note. 캐시된 노트를 보관하는 스크립팅 상태.
 * @param storage - SQL storage used to load the note. 노트를 불러올 SQL 저장소.
 * @param noteId - Note identifier from the chat source. 채팅 소스의 노트 식별자.
 * @returns The cached note handle, or null when missing. 캐시된 노트 핸들 없으면 null.
 */
async function resolveAuthorNote(
  state: ScriptingEngineState,
  storage: AuthorNoteStorage,
  noteId: string,
): Promise<ScriptingEngineState["authorNote"]> {
  let note = state.authorNote;
  if (note !== undefined && note?.id === noteId) return note;
  try {
    note = await storage.authorNote.load(noteId);
  } catch (error) {
    if (error instanceof AuthorNoteError && error.code === "missing") {
      note = null;
    } else {
      throw error;
    }
  }
  state.authorNote = note;
  return note;
}

/**
 * Writes updated content to the resolved global author note.
 * 해석된 전역 저자 노트에 갱신된 내용을 기록함.
 *
 * @param state - Scripting state receiving the raw note content. 원본 노트 내용을 받는 스크립팅 상태.
 * @param note - Author note handle to update. 갱신할 저자 노트 핸들.
 * @param content - New note content. 새 노트 내용.
 * @returns True when the write succeeds. 쓰기가 성공하면 true.
 */
async function writeGlobalAuthorNote(
  state: ScriptingEngineState,
  note: NonNullable<ScriptingEngineState["authorNote"]>,
  content: string,
): Promise<boolean> {
  try {
    await note.update({ content });
    state.authorNoteRaw = content;
    return true;
  } catch (error) {
    if (!(error instanceof AuthorNoteError)) throw error;
    alertToast(m.globalAuthorNote_scriptConflict());
    return false;
  }
}

/**
 * Scripting API definition for the author's note setter (`setAuthorsNoteMain`).
 * Updates the chat-local note or the global author's note depending on the note
 * source, respecting safe ids, edit display ids, and write permissions.
 *
 * 저자 노트 설정기(`setAuthorsNoteMain`)용 스크립팅 API 정의.
 * 노트 소스에 따라 채팅 로컬 노트 또는 글로벌 저자 노트를 갱신하며,
 * 안전한 id, 편집 표시 id, 쓰기 권한을 존중함.
 */
export const setAuthorsNoteMainApi: ScriptingApiDefinition = {
  name: "setAuthorsNoteMain",
  /**
   * Creates the author's note setter handler bound to the given scripting context.
   * 주어진 스크립팅 컨텍스트에 바인딩된 저자 노트 설정기 핸들러를 생성함.
   */
  create: (ctx) => {
    return async (id: string, content: string) => {
      logger.debug("setAuthorsNoteMain called: length={length}", {
        length: typeof content === "string" ? content.length : 0,
        mode: ctx.mode,
      });
      if (!ctx.safeIds.has(id) || typeof content !== "string") {
        logger.debug("setAuthorsNoteMain: permission denied or invalid input");
        return false;
      }
      const chat = ctx.state.chat;
      if (!chat) return false;
      const source = NoteSource.get(chat);
      if (source.mode === "local") {
        chat.note = content;
        ctx.state.chatFieldsMutated = true;
        const chatId = chat.id || activeSelection.chatId;
        if (chatId) {
          const storage = await getSqlStorage();
          await storage.chat.update(chatId, { note: content });
        }
        return true;
      }
      if (ctx.editDisplayIds.has(id)) {
        logger.debug("setAuthorsNoteMain: edit display id denied");
        return false;
      }
      const storage = await getSqlStorage();
      if (!(await storage.authorNote.scriptWrite.get())) {
        logger.debug("setAuthorsNoteMain: script write permission denied");
        alertToast(m.globalAuthorNote_scriptBlocked());
        return false;
      }
      const note = await resolveAuthorNote(ctx.state, storage, source.noteId);
      if (!note || note.id === "__none__") return false;
      return await writeGlobalAuthorNote(ctx.state, note, content);
    };
  },
};
