import type { ChatState as Chat } from "@risuai/protocol/domain/database.ts";
import { type ChatTarget } from "./chatTarget";
import { getCharacterById, scheduleChatSave } from "src/ts/storage/sql/characterStorage.svelte";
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
  get(chat: Chat): NoteSelection {
    return chat.globalAuthorNoteId === undefined
      ? { mode: "local" }
      : { mode: "global", noteId: chat.globalAuthorNoteId || NO_AUTHOR_NOTE };
  }
  async set(target: ChatTarget, source: NoteSelection): Promise<void> {
    if (source.mode === "global") {
      const storage = await getSqlStorage();
      await storage.authorNote.load(source.noteId);
    }

    const chat = getCharacterById(target.characterId)!
      .chats.find((chat) => chat.id === target.chatId);
    if (source.mode === "local") delete chat.globalAuthorNoteId;
    else chat.globalAuthorNoteId = source.noteId;
    scheduleChatSave(target.chatId);
  }
}
export const NoteSource = NoteSourceService.instance;
export async function readNote(chat: Chat): Promise<string> {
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
export async function materializeChatNote(chat: Chat): Promise<Chat> {
  const note = await readNote(chat);
  const { globalAuthorNoteId: _removed, ...exported } = chat;
  return { ...exported, note };
}
