import { CommonMessageStorage } from "../../common/domains/message.ts";
import type { PostgresDatabase } from "../type.ts";
import * as messageFields from "../utils/messageFields.ts";
import * as messageUtils from "../utils/message.ts";
import {
  writeBatch,
  namespaceLogger,
  type PostgresDomainContext,
} from "./shared.ts";

const messageLog = namespaceLogger("message");

/**
 * PostgreSQL `ISqlStorage["message"]` implementation.
 * PostgreSQL `ISqlStorage["message"]` 구현체다.
 */
export class MessageStorage extends CommonMessageStorage<PostgresDatabase> {
  constructor(ctx: PostgresDomainContext) {
    super({
      db: ctx.db,
      log: messageLog,
      setCurrentRevision: ctx.setCurrentRevision,
      writeBatch: (action, run) => writeBatch(ctx, action, run),
      createMessage: messageFields.createMessage,
      writeMessages: messageUtils.writeMessages,
      deleteMessageById: messageFields.deleteMessageById,
      listMessageIds: messageFields.listMessageIds,
      readMessage: messageFields.readMessage,
      readMessagesMany: messageFields.readMessagesMany,
      updateMessage: messageFields.updateMessage,
      pageMessages: messageUtils.pageMessages,
      searchMessages: messageUtils.searchMessages,
    });
  }
}
