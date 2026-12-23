import { type Kysely, type Transaction } from "kysely";
import {
  recomputeSqliteLastMessageTime,
  setSqliteWriteGuard,
  sqliteNow,
  type SqliteWriteBatchController,
} from "../kysely/sqlHelpers.ts";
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
import type { PostgresDatabase } from "../kysely/type.ts";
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
 * Collects unique chat IDs whose `last_message_time` may change during a commit.
 * 커밋 중 `last_message_time`이 바뀔 수 있는 고유 채팅 ID를 수집한다.
 *
 * @param commit - Validated commit payload. 검증된 커밋 페이로드.
 * @returns Deduplicated chat IDs. 중복 제거된 채팅 ID 목록.
 */
function collectTouchedMessageChatIds(commit: NormalizedSqlCommit): string[] {
  const ids = new Set<string>();
  for (const chat of commit.chats) ids.add(chat.id);
  for (const msg of commit.messages) ids.add(msg.chatId);
  for (const del of commit.messageDeletes ?? []) ids.add(del.chatId);
  for (const manifest of commit.messageManifests) ids.add(manifest.chatId);
  return [...ids];
}

/**
 * Executes a revision-guarded atomic `SqlCommit` transaction.
 *
 * @param db - Kysely database instance.
 * @param rawCommit - Commit payload describing domain mutations.
 * @param onRevision - Optional callback invoked with the newly assigned storage revision.
 * @param batchController - Optional SQLite write batch controller for bulk write coalescing.
 * @returns Commit result containing the new revision and any author-note receipts.
 */
export async function commitChanges(
  db: Kysely<PostgresDatabase>,
  rawCommit: SqlCommit,
  onRevision?: (rev: number) => void,
  batchController?: SqliteWriteBatchController,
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

    const runWrites = async (): Promise<AuthorNoteReceipt[] | undefined> => {
      const receipts = await applySystemSections(trx, commit);

      await applyCharacterCommit(trx, commit);
      await applyChatCommit(trx, commit);

      const touchedChatIds = collectTouchedMessageChatIds(commit);
      const shouldGuardMessages =
        commit.replaceAll ||
        commit.messages.length > 0 ||
        (commit.messageDeletes?.length ?? 0) > 0 ||
        commit.messageManifests.length > 0;

      if (shouldGuardMessages) {
        await setSqliteWriteGuard(trx, "last_message_time", true);
        try {
          await applyMessageCommit(trx, commit);
          const savedMessages = await saveCommitMessages(trx, commit);
          await linkCommitMessages(trx, commit, savedMessages);
          await recomputeSqliteLastMessageTime(trx, touchedChatIds);
        } finally {
          await setSqliteWriteGuard(trx, "last_message_time", false);
        }
      } else {
        await applyMessageCommit(trx, commit);
        const savedMessages = await saveCommitMessages(trx, commit);
        await linkCommitMessages(trx, commit, savedMessages);
      }

      await trx
        .updateTable("system.storage_meta")
        .set({ initialized: true, updated_at: sqliteNow() })
        .where("singleton", "=", true)
        .execute();

      return receipts;
    };

    const authorNoteReceipts = batchController
      ? await batchController.withBatchedWrites(runWrites)
      : await runWrites();

    return {
      revision: nextRevision,
      ...(authorNoteReceipts ? { authorNotes: authorNoteReceipts } : {}),
    };
  });
}