import type {
  AuthorNoteFields,
  AuthorNoteUpdate,
} from "../../../shared/protocol/domain/authorNote.ts";
import { projectFields, withProperty } from "../../common/fieldProjection.ts";
import { authorNoteFieldsBase } from "../../common/projectionBases.ts";
import {
  AuthorNoteError,
  EMPTY_AUTHOR_NOTE_HASH,
  NO_AUTHOR_NOTE,
  hashAuthorNote,
} from "../../../shared/protocol/src/authorNotes.ts";
import { PostgresPayloadError } from "../../common/storageErrors.ts";

export type AuthorNoteListKey = "name" | "updatedAt";

export interface AuthorNoteListSelection {
  includeName: boolean;
  includeUpdatedAt: boolean;
}

/**
 * Rejects attempts to modify or delete the reserved NO_AUTHOR_NOTE entry.
 * Example usage:
 * assertMutableAuthorNoteId(id);
 */
export function assertMutableAuthorNoteId(id: string): void {
  if (id === NO_AUTHOR_NOTE) {
    throw new AuthorNoteError("protected", id);
  }
}

/**
 * Validates non-negative integer pagination bounds for author note list queries.
 * Example usage:
 * const { offset, limit } = validateListPagination(options);
 */
export function validateListPagination(options: {
  offset: number;
  limit: number;
}): { offset: number; limit: number } {
  if (!Number.isSafeInteger(options.offset) || options.offset < 0) {
    throw new PostgresPayloadError("offset must be a non-negative integer");
  }
  if (!Number.isSafeInteger(options.limit) || options.limit < 0) {
    throw new PostgresPayloadError("limit must be a non-negative integer");
  }
  return { offset: options.offset, limit: options.limit };
}

/**
 * Validates requested metadata keys for author note list queries.
 * Example usage:
 * const selection = validateListKeys(keys);
 */
export function validateListKeys(
  keys: readonly AuthorNoteListKey[],
): AuthorNoteListSelection {
  let includeName = false;
  let includeUpdatedAt = false;

  for (const key of keys) {
    switch (key) {
      case "name":
        includeName = true;
        break;
      case "updatedAt":
        includeUpdatedAt = true;
        break;
      default:
        throw new PostgresPayloadError(
          `Unsupported author note list key: ${String(key)}`,
        );
    }
  }

  return { includeName, includeUpdatedAt };
}

/**
 * Validates inputs for creating a global author note.
 * Example usage:
 * validateCreateInput(name, content);
 */
export function validateCreateInput(name: string, content: string): void {
  if (typeof name !== "string") {
    throw new PostgresPayloadError("name must be a string");
  }
  if (typeof content !== "string") {
    throw new PostgresPayloadError("content must be a string");
  }
}

/**
 * Validates an author note patch and returns whether any field is specified.
 * Example usage:
 * if (!validateUpdatePatch(patch)) return;
 */
export function validateUpdatePatch(patch: AuthorNoteUpdate): boolean {
  if (patch.name !== undefined && typeof patch.name !== "string") {
    throw new PostgresPayloadError("name must be a string");
  }
  if (patch.content !== undefined && typeof patch.content !== "string") {
    throw new PostgresPayloadError("content must be a string");
  }
  return patch.name !== undefined || patch.content !== undefined;
}

/**
 * Computes the SHA-256 hex digest stored in system.global_author_notes.content_hash.
 * Example usage:
 * const hash = await computeContentHash(content);
 */
export async function computeContentHash(content: string): Promise<string> {
  if (content === "") return EMPTY_AUTHOR_NOTE_HASH;
  return hashAuthorNote(content);
}

/**
 * Maps a global_author_notes row into domain AuthorNoteFields.
 * Example usage:
 * const fields = toAuthorNoteFields(row);
 */
export function toAuthorNoteFields(row: {
  id: string;
  name: string;
  content: string;
  updated_at: string | number;
}): AuthorNoteFields {
  const isReserved = row.id === NO_AUTHOR_NOTE;
  return {
    id: row.id,
    name: isReserved ? "" : row.name,
    content: isReserved ? "" : row.content,
    updatedAt: Number(row.updated_at),
  };
}

/**
 * Maps a projected global_author_notes row into a lightweight list item.
 * Example usage:
 * const item = toAuthorNoteListItem(row, selection);
 */
export function toAuthorNoteListItem<K extends AuthorNoteListKey>(
  row: {
    id: string;
    name?: string;
    updated_at?: string | number;
  },
  selection: AuthorNoteListSelection,
): Pick<AuthorNoteFields, K> & { id: string } {
  let item = withProperty(authorNoteFieldsBase(), "id", row.id);
  const keys: Array<keyof AuthorNoteFields> = ["id"];
  if (selection.includeName) {
    item = withProperty(
      item,
      "name",
      row.id === NO_AUTHOR_NOTE ? "" : (row.name ?? ""),
    );
    keys.push("name");
  }
  if (selection.includeUpdatedAt) {
    item = withProperty(item, "updatedAt", Number(row.updated_at));
    keys.push("updatedAt");
  }
  return projectFields(item, keys);
}
