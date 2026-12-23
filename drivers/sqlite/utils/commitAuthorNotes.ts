import { type Transaction } from "kysely";
import {
  AuthorNoteError,
  NO_AUTHOR_NOTE,
  type AuthorNoteOperation,
  type AuthorNoteRow,
} from "../../../shared/protocol/src/authorNotes.ts";
import type { PostgresDatabase } from "../kysely/type.ts";
import { appendAll } from "../kysely/commonHelpers.ts";
import * as authorNoteUtils from "./authorNote.ts";

/** Receipt of one author-note mutation. */
export type AuthorNoteReceipt = Pick<
  AuthorNoteRow,
  "id" | "contentHash" | "updatedAt"
>;

/** Updates the singleton author-note settings row. */
async function writeAuthorNoteSettings(
  trx: Transaction<PostgresDatabase>,
  allowScriptWrite: boolean,
): Promise<void> {
  await trx
    .updateTable("system.global_author_note_settings")
    .set({ allow_script_write: allowScriptWrite, updated_at: Date.now() })
    .where("singleton", "=", 1)
    .execute();
}

/** Applies a `settings` author-note operation. */
async function applySettingsOp(
  trx: Transaction<PostgresDatabase>,
  op: Extract<AuthorNoteOperation, { type: "settings" }>,
): Promise<AuthorNoteReceipt[]> {
  await writeAuthorNoteSettings(trx, op.allowScriptWrite);
  return [];
}

/** Applies a `create` author-note operation. */
async function applyCreateOp(
  trx: Transaction<PostgresDatabase>,
  op: Extract<AuthorNoteOperation, { type: "create" }>,
): Promise<AuthorNoteReceipt[]> {
  authorNoteUtils.assertMutableAuthorNoteId(op.id);
  const contentHash = await authorNoteUtils.computeContentHash(op.content);
  const updatedAt = Date.now();
  await trx
    .insertInto("system.global_author_notes")
    .values({
      id: op.id,
      name: op.name,
      content: op.content,
      content_hash: contentHash,
      updated_at: updatedAt,
    })
    .execute();
  return [{ id: op.id, contentHash, updatedAt }];
}

/** Applies a `rename` author-note operation. */
async function applyRenameOp(
  trx: Transaction<PostgresDatabase>,
  op: Extract<AuthorNoteOperation, { type: "rename" }>,
): Promise<AuthorNoteReceipt[]> {
  authorNoteUtils.assertMutableAuthorNoteId(op.id);
  const existing = await trx
    .selectFrom("system.global_author_notes")
    .select(["id", "content_hash"])
    .where("id", "=", op.id)
    .executeTakeFirst();
  if (!existing) throw new AuthorNoteError("missing", op.id);
  const updatedAt = Date.now();
  await trx
    .updateTable("system.global_author_notes")
    .set({ name: op.name, updated_at: updatedAt })
    .where("id", "=", op.id)
    .execute();
  return [{ id: op.id, contentHash: existing.content_hash, updatedAt }];
}

/** Rejects a content change when script writes are disabled. */
async function assertScriptWriteAllowed(
  trx: Transaction<PostgresDatabase>,
  op: Extract<AuthorNoteOperation, { type: "content" }>,
): Promise<void> {
  if (!op.script) return;
  const settings = await trx
    .selectFrom("system.global_author_note_settings")
    .select("allow_script_write")
    .where("singleton", "=", 1)
    .executeTakeFirst();
  if (!settings?.allow_script_write) {
    throw new AuthorNoteError("script-blocked", op.id);
  }
}

/** Applies a `content` author-note operation. */
async function applyContentOp(
  trx: Transaction<PostgresDatabase>,
  op: Extract<AuthorNoteOperation, { type: "content" }>,
): Promise<AuthorNoteReceipt[]> {
  authorNoteUtils.assertMutableAuthorNoteId(op.id);
  await assertScriptWriteAllowed(trx, op);
  const existing = await trx
    .selectFrom("system.global_author_notes")
    .select(["id", "content_hash"])
    .where("id", "=", op.id)
    .executeTakeFirst();
  if (!existing) throw new AuthorNoteError("missing", op.id);
  if (
    !op.force &&
    op.expectedHash !== null &&
    existing.content_hash !== op.expectedHash
  ) {
    throw new AuthorNoteError("conflict", op.id);
  }
  const contentHash = await authorNoteUtils.computeContentHash(op.content);
  const updatedAt = Date.now();
  await trx
    .updateTable("system.global_author_notes")
    .set({
      content: op.content,
      content_hash: contentHash,
      updated_at: updatedAt,
    })
    .where("id", "=", op.id)
    .execute();
  return [{ id: op.id, contentHash, updatedAt }];
}

/** Applies a `remove` author-note operation. */
async function applyRemoveOp(
  trx: Transaction<PostgresDatabase>,
  op: Extract<AuthorNoteOperation, { type: "remove" }>,
): Promise<AuthorNoteReceipt[]> {
  authorNoteUtils.assertMutableAuthorNoteId(op.id);
  await trx
    .deleteFrom("system.global_author_notes")
    .where("id", "=", op.id)
    .execute();
  return [];
}

/** Applies a `restore` author-note operation. */
async function applyRestoreOp(
  trx: Transaction<PostgresDatabase>,
  op: Extract<AuthorNoteOperation, { type: "restore" }>,
): Promise<AuthorNoteReceipt[]> {
  if (op.clear) {
    await trx
      .deleteFrom("system.global_author_notes")
      .where("id", "!=", NO_AUTHOR_NOTE)
      .execute();
  }
  const receipts: AuthorNoteReceipt[] = [];
  for (const row of op.rows) {
    if (row.id === NO_AUTHOR_NOTE) continue;
    const contentHash =
      row.contentHash ||
      (await authorNoteUtils.computeContentHash(row.content));
    const updatedAt = row.updatedAt || Date.now();
    await trx
      .insertInto("system.global_author_notes")
      .values({
        id: row.id,
        name: row.name,
        content: row.content,
        content_hash: contentHash,
        updated_at: updatedAt,
      })
      .onConflict((oc) =>
        oc.column("id").doUpdateSet({
          name: row.name,
          content: row.content,
          content_hash: contentHash,
          updated_at: updatedAt,
        }),
      )
      .execute();
    receipts.push({ id: row.id, contentHash, updatedAt });
  }
  await writeAuthorNoteSettings(trx, op.allowScriptWrite);
  return receipts;
}

/** Applies one author-note operation, returning its receipts. */
async function applyAuthorNoteOperation(
  trx: Transaction<PostgresDatabase>,
  op: AuthorNoteOperation,
): Promise<AuthorNoteReceipt[]> {
  switch (op.type) {
    case "settings":
      return applySettingsOp(trx, op);
    case "create":
      return applyCreateOp(trx, op);
    case "rename":
      return applyRenameOp(trx, op);
    case "content":
      return applyContentOp(trx, op);
    case "remove":
      return applyRemoveOp(trx, op);
    default:
      return applyRestoreOp(trx, op);
  }
}

/**
 * Applies the author-note operations of one commit in order.
 *
 * @param trx - Active database transaction.
 * @param ops - Author-note operations to apply.
 * @returns Receipts of the mutations, in operation order.
 */
export async function applyAuthorNoteOperations(
  trx: Transaction<PostgresDatabase>,
  ops: readonly AuthorNoteOperation[],
): Promise<AuthorNoteReceipt[]> {
  const receipts: AuthorNoteReceipt[] = [];
  for (const op of ops) {
    appendAll(receipts, await applyAuthorNoteOperation(trx, op));
  }
  return receipts;
}