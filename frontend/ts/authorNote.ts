import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import { getSqlStorage } from "./storage/sql/sqlStorageFactory";
import {
  AuthorNoteError,
  NO_AUTHOR_NOTE,
} from "@risuai/protocol/src/authorNotes.ts";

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
export async function readNote(
  chat: Pick<ChatFields, "note" | "globalAuthorNoteId">,
): Promise<string> {
  const source = NoteSource.get(chat);
  if (source.mode === "local") return chat.note ?? "";
  const storage = await getSqlStorage();
  try {
    const fields = await storage.authorNote.read(source.noteId);
    return fields.content;
  } catch (error) {
    if (error instanceof AuthorNoteError && error.code === "missing") return "";
    throw error;
  }
}
export function resolveNote(raw: string, templateDefault: string): string {
  return raw || templateDefault;
}
export async function materializeChatNote<
  T extends Pick<ChatFields, "note" | "globalAuthorNoteId">,
>(chat: T): Promise<Omit<T, "globalAuthorNoteId"> & { note: string }> {
  const note = await readNote(chat);
  const { globalAuthorNoteId: _removed, ...exported } = chat;
  return { ...exported, note };
}
