import {
  AuthorNoteError,
  hashAuthorNote,
} from "@risuai/protocol/src/authorNotes.ts";
import { applyAuthorNotes } from "@risuai/protocol/src/authorNoteSql.ts";
import { readNote, resolveNote } from "../../frontend/ts/authorNote";
import { setSqlStorageForTesting } from "../../frontend/ts/storage/sql/sqlStorageFactory";
import type { ChatState as Chat } from "@risuai/protocol/domain/database.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";

export async function probeAuthorNoteBrowser() {
  let failure: Error = new AuthorNoteError("missing", "deleted");
  setSqlStorageForTesting({
    authorNote: {
      read: async () => {
        throw failure;
      },
    },
    getRevision: () => 0,
  } as unknown as ISqlStorage);
  const chat = {
    note: "local retained",
    globalAuthorNoteId: "deleted",
  } as Chat;
  const missing = await readNote(chat);
  failure = new Error("SQL read failed");
  let sqlError = "";
  try {
    await readNote(chat);
  } catch (error) {
    sqlError = String(error);
  }
  let sharedErrorClass = false;
  try {
    await applyAuthorNotes(
      {
        dialect: "sqlite",
        query: async () => [],
        execute: async () => undefined,
      },
      [{ type: "remove", id: "deleted" }],
    );
  } catch (error) {
    sharedErrorClass = error instanceof AuthorNoteError;
  }
  setSqlStorageForTesting(null);
  return {
    missing,
    fallback: resolveNote(missing, "template default"),
    sqlError,
    sharedErrorClass,
    hash: await hashAuthorNote(""),
  };
}
