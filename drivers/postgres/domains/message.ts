import type { NodePostgresMessageSearchResult } from "../../../shared/protocol/databaseApi.ts";
import type { Message } from "../../../shared/protocol/domain/database.ts";
import type { SqlCommitResult } from "../../../shared/protocol/src/sqlCommit.ts";
import type {
  SqlMessagePage,
} from "../../../shared/storage/src/sqlStorage.ts";
import * as messageUtils from "../utils/message.ts";
import { type ISqlStorageDomain, namespaceLogger, type PostgresDomainContext } from "./shared.ts";

const messageLog = namespaceLogger("message");

/**
 * PostgreSQL `ISqlStorage["message"]` implementation.
 * PostgreSQL `ISqlStorage["message"]` 구현체다.
 */

export class MessageStorage implements ISqlStorageDomain<"message"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  /**
   * Saves one message through the revision-guarded commit path.
   * 리비전 검증 커밋 경로로 메시지 하나를 저장한다.
   */
  async save(
      chatId: string,
      message: Message & { position: number },
    ): Promise<SqlCommitResult> {
    const startedAt = Date.now();
    messageLog.debug("message.save start", {
      chatId,
      position: message.position,
      role: message.role,
      dataLength: message.data.length,
    });
    const result = await messageUtils.saveMessage(
      this.ctx.db,
      chatId,
      message,
      this.ctx.setCurrentRevision,
    );
    messageLog.debug("message.save done", {
      chatId,
      position: message.position,
      revision: result.revision,
      ms: Date.now() - startedAt,
    });
    return result;
  }

  /**
   * Deletes a message by ID.
   * ID로 메시지를 삭제한다.
   */
  async delete(
      chatId: string,
      messageId: string,
    ): Promise<SqlCommitResult> {
    const startedAt = Date.now();
    messageLog.debug("message.delete start", { chatId, messageId });
    const result = await messageUtils.deleteMessage(
      this.ctx.db,
      chatId,
      messageId,
      this.ctx.setCurrentRevision,
    );
    messageLog.debug("message.delete done", {
      chatId,
      messageId,
      revision: result.revision,
      ms: Date.now() - startedAt,
    });
    return result;
  }

  /**
   * Lists messages for a chat.
   * 채팅의 메시지를 조회한다.
   */
  async list(
      chatId: string,
      options?: { mode?: "full" | "generation" },
    ): Promise<Message[]> {
    const startedAt = Date.now();
    messageLog.debug("message.list start", {
      chatId,
      mode: options?.mode ?? null,
    });
    const messages = await messageUtils.listMessages(
      this.ctx.db,
      chatId,
      options,
    );
    messageLog.debug("message.list done", {
      chatId,
      count: messages.length,
      ms: Date.now() - startedAt,
    });
    return messages;
  }

  /**
   * Lists active-branch messages for multiple chats in a single batched pass.
   * 여러 채팅의 활성 브랜치 메시지를 단일 배치 조회로 불러온다.
   *
   * @param chatIds - Chat IDs to load messages for. 메시지를 조회할 채팅 ID 목록.
   * @param options - Optional hydration mode. 선택적 하이드레이션 모드.
   * @returns Record mapping each chat ID to its ordered active-branch messages. 채팅 ID별 활성 브랜치 메시지 배열 맵.
   */
  async listMany(
      chatIds: readonly string[],
      options?: { mode?: "full" | "generation" },
    ): Promise<Record<string, Message[]>> {
    const startedAt = Date.now();
    messageLog.debug("message.listMany start", {
      chatCount: chatIds.length,
      mode: options?.mode ?? null,
    });
    const messagesByChat = await messageUtils.listMessagesMany(
      this.ctx.db,
      chatIds,
      options,
    );
    let totalMessages = 0;
    for (const list of Object.values(messagesByChat)) {
      totalMessages += list.length;
    }
    messageLog.debug("message.listMany done", {
      chatCount: chatIds.length,
      totalMessages,
      ms: Date.now() - startedAt,
    });
    return messagesByChat;
  }

  /**
   * Fetches a paginated slice of messages.
   * 메시지의 페이지네이션 구간을 조회한다.
   */
  async page(
      chatId: string,
      before: number | undefined,
      limit: number,
    ): Promise<SqlMessagePage> {
    const startedAt = Date.now();
    messageLog.debug("message.page start", {
      chatId,
      before: before ?? null,
      limit,
    });
    const page = await messageUtils.pageMessages(
      this.ctx.db,
      chatId,
      before,
      limit,
    );
    messageLog.debug("message.page done", {
      chatId,
      count: page.messages.length,
      total: page.total,
      hasMore: page.hasMore,
      ms: Date.now() - startedAt,
    });
    return page;
  }

  /**
   * Searches message text across scopes.
   * 범위 내에서 메시지 텍스트를 검색한다.
   */
  async search(
      query: string,
      scope?: "all" | "active" | "cold",
      limit?: number,
    ): Promise<NodePostgresMessageSearchResult[]> {
    const startedAt = Date.now();
    messageLog.debug("message.search start", {
      queryLength: query.length,
      scope: scope ?? null,
      limit: limit ?? null,
    });
    const results = await messageUtils.searchMessages(
      this.ctx.db,
      query,
      scope,
      limit,
    );
    messageLog.debug("message.search done", {
      count: results.length,
      ms: Date.now() - startedAt,
    });
    return results;
  }

}
