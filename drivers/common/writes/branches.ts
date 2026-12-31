import type {
  BranchGraphWrite,
  BranchLink,
} from "../../../shared/protocol/domain/storageWrites.ts";
import type { WriteTransaction } from "./records.ts";

/** Replaces graph metadata for the supplied chats. 전달한 채팅의 분기 그래프 메타데이터를 교체한다. */
export async function replaceGraphs(
  trx: WriteTransaction,
  input: BranchGraphWrite,
): Promise<void> {
  const ids = [...new Set(input.branches.map((row) => row.chatId))];
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    await trx
      .deleteFrom("chat.active_branches")
      .where("chat_id", "in", chunk)
      .execute();
    await trx
      .deleteFrom("chat.message_branch_links")
      .where("chat_id", "in", chunk)
      .execute();
    await trx
      .deleteFrom("chat.branches")
      .where("chat_id", "in", chunk)
      .execute();
  }
  for (let i = 0; i < input.branches.length; i += 128) {
    await trx
      .insertInto("chat.branches")
      .values(
        input.branches.slice(i, i + 128).map((row) => ({
          chat_id: row.chatId,
          id: row.id,
          parent_branch_id: row.parentBranchId,
          fork_message_id: row.forkMessageId,
          head_message_id: row.headMessageId,
          reason: row.reason,
          created_at: row.createdAt,
        })),
      )
      .execute();
  }
  for (let i = 0; i < input.activeBranches.length; i += 400) {
    await trx
      .insertInto("chat.active_branches")
      .values(
        input.activeBranches
          .slice(i, i + 400)
          .map((row) => ({ chat_id: row.chatId, branch_id: row.branchId })),
      )
      .onConflict((oc) =>
        oc
          .column("chat_id")
          .doUpdateSet((eb) => ({ branch_id: eb.ref("excluded.branch_id") })),
      )
      .execute();
  }
}

/** Writes ancestry without retaining the whole message graph. 전체 메시지 그래프를 보관하지 않고 상위 관계를 저장한다. */
export async function upsertLinks(
  trx: WriteTransaction,
  links: readonly BranchLink[],
): Promise<void> {
  for (let i = 0; i < links.length; i += 200) {
    await trx
      .insertInto("chat.message_branch_links")
      .values(
        links.slice(i, i + 200).map((row) => ({
          chat_id: row.chatId,
          message_id: row.messageId,
          parent_message_id: row.parentMessageId,
          origin_branch_id: row.originBranchId,
        })),
      )
      .onConflict((oc) =>
        oc.columns(["chat_id", "message_id"]).doUpdateSet((eb) => ({
          parent_message_id: eb.ref("excluded.parent_message_id"),
          origin_branch_id: eb.ref("excluded.origin_branch_id"),
        })),
      )
      .execute();
  }
}
