import {
  createMessageFieldOps,
  type MessageFieldTables,
} from "../../common/writes/messageFields.ts";
import type { PostgresDatabase } from "../type.ts";
import {
  detachMessagesFromBranchGraph,
  ensureChatBranchGraph,
  linkIncomingMessagesToActiveBranches,
  loadActiveBranchMessageIds,
} from "./branch.ts";
import { beginRevision, lockStorageRevision } from "./revision.ts";

const postgresMessageFieldOps = createMessageFieldOps<PostgresDatabase>({
  pickTables: (db) => db.$pickTables<keyof MessageFieldTables>(),
  pickTrxTables: (trx) => trx.$pickTables<keyof MessageFieldTables>(),
  encodeBinary: (text) => Buffer.from(text, "utf16le"),
  decodeBinary: (bytes) => Buffer.from(bytes).toString("utf16le"),
  insertPromptItems: async (trx, chatId, messageId, items) => {
    await trx
      .insertInto("chat.message_prompt_items")
      .values(
        items.map((payload, position) => ({
          chat_id: chatId,
          message_id: messageId,
          position,
          payload,
        })),
      )
      .execute();
  },
  insertIllustrations: async (trx, chatId, messageId, value) => {
    await trx
      .insertInto("chat.message_attributes")
      .values({
        chat_id: chatId,
        message_id: messageId,
        key: "illustrations",
        value,
      })
      .execute();
  },
  insertContextBreakdown: async (trx, chatId, messageId, value) => {
    await trx
      .insertInto("chat.message_attributes")
      .values({
        chat_id: chatId,
        message_id: messageId,
        key: "generationInfo.contextBreakdown",
        value,
      })
      .execute();
  },
  lockStorageRevision,
  beginRevision,
  ensureChatBranchGraph,
  linkIncomingMessagesToActiveBranches,
  detachMessagesFromBranchGraph,
  loadActiveBranchMessageIds,
});

export const {
  createMessage,
  deleteMessageById,
  listMessageIds,
  readMessagesMany,
  readMessage,
  updateMessage,
} = postgresMessageFieldOps;
