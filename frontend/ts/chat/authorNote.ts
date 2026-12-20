import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import { getCachedAuthorNote } from "../storage/sql/character/authorNoteCache.svelte";
import { NO_AUTHOR_NOTE } from "@risuai/protocol/src/authorNotes.ts";

export type NoteSelection =
  { mode: "local" } | { mode: "global"; noteId: string };
class NoteSourceService {
  private constructor() {}
  static readonly instance = new NoteSourceService();
  get(chat: Pick<ChatFields, "globalAuthorNoteId">): NoteSelection {
    return chat.globalAuthorNoteId === undefined
      ? { mode: "local" }
      : { mode: "global", noteId: chat.globalAuthorNoteId || NO_AUTHOR_NOTE };
  }
  async set(chatId: string, source: NoteSelection): Promise<void> {
    const storage = await getSqlStorage();
    if (source.mode === "global") {
      await storage.authorNote.load(source.noteId);
    }

    await storage.chat.update(chatId, {
      globalAuthorNoteId: source.mode === "local" ? undefined : source.noteId,
    });
  }
}
export const NoteSource = NoteSourceService.instance;
/**
 * Reads the effective author note content for a chat. Short-circuits local notes
 * and `NO_AUTHOR_NOTE`, and serves global notes through the read-through cache.
 * 채팅의 유효 저자 노트 내용을 읽습니다. 로컬 노트와 `NO_AUTHOR_NOTE`는 즉시
 * 반환하며, 글로벌 노드는 읽기 캐시를 통해 조회합니다.
 *
 * @param chat - Chat fields containing local note and global note ID. 로컬 노트와 글로벌 노트 ID를 포함한 채팅 필드입니다.
 * @returns Effective author note text. 유효 저자 노트 텍스트입니다.
 */
export async function readNote(
  chat: Pick<ChatFields, "note" | "globalAuthorNoteId">,
): Promise<string> {
  const source = NoteSource.get(chat);
  if (source.mode === "local") return chat.note;
  if (source.noteId === NO_AUTHOR_NOTE) return "";
  const { fields } = await getCachedAuthorNote(source.noteId);
  return fields?.content ?? "";
}
export function resolveNote(raw: string, templateDefault: string): string {
  return raw || templateDefault;
}
export async function materializeChatNote<
  T extends Pick<ChatFields, "note" | "globalAuthorNoteId">,
>(chat: T): Promise<Omit<T, "globalAuthorNoteId"> & { note: string }> {
  const note = await readNote(chat);
  const { globalAuthorNoteId, ...exported } = chat;
  void globalAuthorNoteId;
  return { ...exported, note };
}
