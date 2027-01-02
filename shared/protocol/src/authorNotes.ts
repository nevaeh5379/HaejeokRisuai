import type { AuthorNoteFields } from "../domain/authorNote.ts";
import { Sha256 } from "@aws-crypto/sha256-js";

export const NO_AUTHOR_NOTE = "__none__";
export const EMPTY_AUTHOR_NOTE_HASH =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
/** Serialization rows only; never used as the runtime note object. */
export interface AuthorNoteRow extends AuthorNoteFields {
  /** Existing serialized/backend format; not part of the new domain contract. */
  contentHash: string;
}
export class AuthorNoteError extends Error {
  readonly code:
    | "missing"
    | "conflict"
    | "protected"
    | "unread"
    | "script-blocked"
    | "disposed";
  readonly noteId?: string;
  constructor(
    code:
      | "missing"
      | "conflict"
      | "protected"
      | "unread"
      | "script-blocked"
      | "disposed",
    noteId?: string,
  ) {
    super(`author-note:${code}${noteId ? `:${noteId}` : ""}`);
    this.code = code;
    this.noteId = noteId;
    this.name = "AuthorNoteError";
  }
}
export async function hashAuthorNote(content: string): Promise<string> {
  const hash = new Sha256();
  hash.update(new TextEncoder().encode(content));
  return Array.from(await hash.digest(), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
