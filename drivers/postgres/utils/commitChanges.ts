import { sql, type Kysely, type Transaction } from "kysely";
import type {
  NormalizedSqlCommit,
  SqlCommit,
  SqlCommitResult,
} from "../../../shared/protocol/src/sqlCommit.ts";
import { createSqlCommitValidator } from "../../../shared/protocol/src/sqlCommit.ts";
import {
  PostgresPayloadError,
  PostgresRevisionConflictError,
} from "../../common/storageErrors.ts";
import type { PostgresDatabase } from "../type.ts";
import {
  applyAuthorNoteOperations,
  type AuthorNoteReceipt,
} from "./commitAuthorNotes.ts";
import {
  applyCharacterCommit,
  applyChatCommit,
  applyMessageCommit,
  applyModuleCommit,
  applyPluginCommit,
  applyPluginStorage,
  applyPresetCommit,
  applyRootSettings,
  deleteAllDomainRows,
  linkCommitMessages,
  saveCommitMessages,
} from "./commitApply.ts";
import { beginRevision, lockStorageRevision } from "./revision.ts";

const validateSqlCommit = createSqlCommitValidator({
  PayloadError: PostgresPayloadError,
});

/** Applies the system-domain sections of one commit, returning note receipts. */
async function applySystemSections(
  trx: Transaction<PostgresDatabase>,
  commit: NormalizedSqlCommit,
): Promise<AuthorNoteReceipt[] | undefined> {
  if (commit.replaceAll) {
    await deleteAllDomainRows(trx);
  }
  await applyRootSettings(trx, commit);
  await applyPluginStorage(trx, commit);
  if (commit.presets) {
    await applyPresetCommit(trx, commit.presets);
  }
  if (commit.modules) {
    await applyModuleCommit(trx, commit.modules);
  }
  if (commit.plugins) {
    await applyPluginCommit(trx, commit.plugins);
  }
  if (commit.authorNotes && commit.authorNotes.length > 0) {
    return applyAuthorNoteOperations(trx, commit.authorNotes);
  }
  return undefined;
}

/**
 * Executes a revision-guarded atomic `SqlCommit` transaction.
 *
 * @param db - Kysely database instance.
 * @param rawCommit - Commit payload describing domain mutations.
 * @param onRevision - Optional callback invoked with the newly assigned storage revision.
 * @returns Commit result containing the new revision and any author-note receipts.
 */
export async function commitChanges(
  db: Kysely<PostgresDatabase>,
  rawCommit: SqlCommit,
  onRevision?: (rev: number) => void,
): Promise<SqlCommitResult> {
  const commit = validateSqlCommit(rawCommit);

  return db.transaction().execute(async (trx) => {
    const currentRevision = await lockStorageRevision(trx);
    if (!commit.replaceAll && commit.baseRevision !== currentRevision) {
      throw new PostgresRevisionConflictError(currentRevision);
    }

    const action = commit.action || (commit.replaceAll ? "replace" : "commit");
    const nextRevision = await beginRevision(trx, action);
    onRevision?.(nextRevision);

    const authorNoteReceipts = await applySystemSections(trx, commit);

    await applyCharacterCommit(trx, commit);
    await applyChatCommit(trx, commit);
    await applyMessageCommit(trx, commit);

    const savedMessages = await saveCommitMessages(trx, commit);
    await linkCommitMessages(trx, commit, savedMessages);

    await trx
      .updateTable("system.storage_meta")
      .set({ initialized: true, updated_at: sql`now()` })
      .where("singleton", "=", true)
      .execute();

    return {
      revision: nextRevision,
      ...(authorNoteReceipts ? { authorNotes: authorNoteReceipts } : {}),
    };
  });
}