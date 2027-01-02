import {
  createMessageFieldOps,
  type MessageFieldTables,
} from "../../common/writes/messageFields.ts";
import {
  decodeUtf16LeBytes,
  encodeUtf16LeBytes,
} from "../kysely/binaryEncoding.ts";
import type { PostgresDatabase } from "../kysely/type.ts";
import {
  detachMessagesFromBranchGraph,
  ensureChatBranchGraph,
  linkIncomingMessagesToActiveBranches,
  loadActiveBranchMessageIds,
} from "./branch.ts";
import { beginRevision, lockStorageRevision } from "./revision.ts";

const sqliteMessageFieldOps = createMessageFieldOps<PostgresDatabase>({
  pickTables: (db) => db.$pickTables<keyof MessageFieldTables>(),
  pickTrxTables: (trx) => trx.$pickTables<keyof MessageFieldTables>(),
  encodeBinary: encodeUtf16LeBytes,
  decodeBinary: decodeUtf16LeBytes,
  insertPromptItems: async (trx, chatId, messageId, items) => {
    await trx
      .insertInto("chat.message_prompt_items")
      .values(
        items.map((item, position) => ({
          chat_id: chatId,
          message_id: messageId,
          position,
          payload: JSON.stringify(item),
        })),
      )
      .execute();
  },
  insertIllustrations: async (trx, chatId, messageId, illustrations) => {
    await trx
      .insertInto("chat.message_attributes")
      .values({
        chat_id: chatId,
        message_id: messageId,
        key: "illustrations",
        value: JSON.stringify(illustrations),
      })
      .execute();
  },
  insertContextBreakdown: async (trx, chatId, messageId, breakdown) => {
    await trx
      .insertInto("chat.message_attributes")
      .values({
        chat_id: chatId,
        message_id: messageId,
        key: "generationInfo.contextBreakdown",
        value: JSON.stringify(breakdown),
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
} = sqliteMessageFieldOps;
