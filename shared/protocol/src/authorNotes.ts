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
export type AuthorNoteMetadata = Omit<AuthorNoteRow, "content" | "contentHash">;
export type AuthorNoteOperation =
  | { type: "create"; id: string; name: string; content: string }
  | { type: "rename"; id: string; name: string }
  | {
      type: "content";
      id: string;
      content: string;
      expectedHash: string | null;
      force?: boolean;
      script?: boolean;
    }
  | { type: "remove"; id: string }
  | { type: "settings"; allowScriptWrite: boolean }
  | {
      type: "restore";
      rows: AuthorNoteRow[];
      allowScriptWrite: boolean;
      clear?: boolean;
    };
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
function property(value: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

function parseSettingsOperation(raw: object): AuthorNoteOperation {
  const allowScriptWrite = property(raw, "allowScriptWrite");
  if (typeof allowScriptWrite !== "boolean") {
    throw new Error("Invalid author note setting");
  }
  return { type: "settings", allowScriptWrite };
}

function restoreRowFields(entry: object) {
  const id = property(entry, "id");
  const name = property(entry, "name");
  const content = property(entry, "content");
  const contentHash = property(entry, "contentHash");
  const updatedAt = property(entry, "updatedAt");
  if (
    typeof id !== "string" ||
    !id ||
    id.length > 128 ||
    typeof name !== "string" ||
    typeof content !== "string" ||
    typeof contentHash !== "string" ||
    typeof updatedAt !== "number"
  ) {
    return null;
  }
  return { id, name, content, contentHash, updatedAt };
}

function parseRestoreRow(
  entry: unknown,
  ids: Set<string>,
): AuthorNoteRow {
  if (!entry || typeof entry !== "object") {
    throw new Error("Invalid author note restore row");
  }
  const fields = restoreRowFields(entry);
  if (
    !fields ||
    !Number.isSafeInteger(fields.updatedAt) ||
    fields.updatedAt < 0 ||
    ids.has(fields.id)
  ) {
    throw new Error("Invalid author note restore row");
  }
  ids.add(fields.id);
  return fields;
}

function parseRestoreOperation(raw: object): AuthorNoteOperation {
  const rows = property(raw, "rows");
  const allowScriptWrite = property(raw, "allowScriptWrite");
  if (!Array.isArray(rows) || typeof allowScriptWrite !== "boolean") {
    throw new Error("Invalid author note restore");
  }
  const ids = new Set<string>();
  return {
    type: "restore",
    rows: rows.map((entry) => parseRestoreRow(entry, ids)),
    allowScriptWrite,
    clear: property(raw, "clear") === false ? false : true,
  };
}

function parseCreateOrRename(
  raw: object,
  id: string,
  type: "create" | "rename",
): AuthorNoteOperation {
  const name = property(raw, "name");
  if (typeof name !== "string") {
    throw new Error(`Invalid author note ${type}`);
  }
  if (type === "rename") return { type, id, name };
  const content = property(raw, "content");
  if (typeof content !== "string") {
    throw new Error("Invalid author note create");
  }
  return { type, id, name, content };
}

function optionalBoolean(raw: object, key: string): boolean | undefined {
  const value = property(raw, key);
  if (value !== undefined && typeof value !== "boolean") {
    throw new Error("Invalid author note content");
  }
  return value;
}

function parseContentOperation(
  raw: object,
  id: string,
): AuthorNoteOperation {
  const content = property(raw, "content");
  const expectedHash = property(raw, "expectedHash");
  if (
    typeof content !== "string" ||
    (expectedHash !== null &&
      (typeof expectedHash !== "string" ||
        !/^[a-f0-9]{64}$/.test(expectedHash)))
  ) {
    throw new Error("Invalid author note content");
  }
  return {
    type: "content",
    id,
    content,
    expectedHash: typeof expectedHash === "string" ? expectedHash : null,
    force: optionalBoolean(raw, "force"),
    script: optionalBoolean(raw, "script"),
  };
}

function parseIdOperation(raw: object, id: string): AuthorNoteOperation {
  const type = property(raw, "type");
  if (type === "remove") return { type: "remove", id };
  if (type === "create" || type === "rename") {
    return parseCreateOrRename(raw, id, type);
  }
  if (type === "content") return parseContentOperation(raw, id);
  throw new Error("Unknown author note operation");
}

function parseAuthorNoteOperation(raw: unknown): AuthorNoteOperation {
  if (!raw || typeof raw !== "object") {
    throw new Error("Invalid author note operation");
  }
  const type = property(raw, "type");
  if (type === "settings") return parseSettingsOperation(raw);
  if (type === "restore") return parseRestoreOperation(raw);

  const id = property(raw, "id");
  if (typeof id !== "string" || !id || id.length > 128) {
    throw new Error("Invalid author note id");
  }
  if (id === NO_AUTHOR_NOTE) {
    throw new AuthorNoteError("protected", id);
  }
  return parseIdOperation(raw, id);
}

export function parseAuthorNoteOperations(
  value: unknown,
): AuthorNoteOperation[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error("authorNotes must be an array");
  return value.map(parseAuthorNoteOperation);
}
