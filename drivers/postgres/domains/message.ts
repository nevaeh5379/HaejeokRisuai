import type { MessageCreate, MessageWrite, MessageRemoval } from "../../../shared/protocol/domain/storageWrites.ts";
import type { NodePostgresMessageSearchResult } from "../../../shared/protocol/databaseApi.ts";
import type { Message } from "../../../shared/protocol/domain/database.ts";
import type {
  MessageFields,
  MessageUpdate,
} from "../../../shared/protocol/domain/message.ts";
import type { SqlMessagePage } from "../../../shared/storage/src/sqlStorage.ts";
import * as messageFields from "../utils/messageFields.ts";
import * as messageUtils from "../utils/message.ts";
import { writeBatch,
  type ISqlStorageDomain,
  namespaceLogger,
  type PostgresDomainContext,
} from "./shared.ts";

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
   * Creates one message in a chat and links it to the active branch.
   * 채팅에 메시지 하나를 생성하고 활성 브랜치에 연결한다.
   */
  async create(chatId: string, message: MessageCreate): Promise<Message> {
    const startedAt = Date.now();
    messageLog.debug("message.create start", { chatId, role: message.role });
    const created = await messageFields.createMessage(
      this.ctx.db,
      chatId,
      message,
      this.ctx.setCurrentRevision,
    );
    messageLog.debug("message.create done", {
      chatId,
      id: created.chatId,
      ms: Date.now() - startedAt,
    });
    return created;
  }

  /** Saves positioned messages and detaches removals in the same transaction. 한 트랜잭션에서 위치가 지정된 메시지를 저장하고 삭제 대상의 연결을 끊는다. */
  async createMany(rows: readonly MessageWrite[], removals: readonly MessageRemoval[] = []): Promise<void> {
    if (rows.length + removals.length === 0) return;
    await writeBatch(this.ctx, "message:save", trx => messageUtils.writeMessages(trx, rows, removals));
  }

  /**
   * Deletes a message by ID.
   * ID로 메시지를 삭제한다.
   */
  async delete(id: string): Promise<void> {
    const startedAt = Date.now();
    messageLog.debug("message.delete start", { id });
    await messageFields.deleteMessageById(
      this.ctx.db,
      id,
      this.ctx.setCurrentRevision,
    );
    messageLog.debug("message.delete done", { id, ms: Date.now() - startedAt });
  }

  /**
   * Lists ordered active-branch message IDs for a chat.
   * 채팅의 활성 브랜치 메시지 ID 목록을 조회한다.
   */
  async list(chatId: string): Promise<string[]> {
    const startedAt = Date.now();
    messageLog.debug("message.list start", { chatId });
    const ids = await messageFields.listMessageIds(this.ctx.db, chatId);
    messageLog.debug("message.list done", {
      chatId,
      count: ids.length,
      ms: Date.now() - startedAt,
    });
    return ids;
  }

  /**
   * Reads requested fields for one message by ID.
   * ID로 단일 메시지의 요청 필드를 조회한다.
   */
  async read<K extends keyof MessageFields>(
    id: string,
    ...keys: [K, ...K[]]
  ): Promise<Pick<MessageFields, K>> {
    return messageFields.readMessage(this.ctx.db, id, keys);
  }

  /**
   * Reads requested fields for multiple messages in a batched query.
   * 여러 메시지의 요청 필드를 배치 쿼리로 조회한다.
   */
  async readMany<K extends keyof MessageFields>(
    ids: readonly string[],
    keys: readonly [K, ...K[]],
  ): Promise<Array<Pick<MessageFields, K>>> {
    return messageFields.readMessagesMany(this.ctx.db, ids, keys);
  }

  /**
   * Partially updates fields on an existing message by ID.
   * ID로 기존 메시지의 필드를 부분 수정한다.
   */
  async update<T extends MessageUpdate<T>>(id: string, patch: T, expectedRevision?: number): Promise<void> {
    const startedAt = Date.now();
    messageLog.debug("message.update start", { id });
    await messageFields.updateMessage(
      this.ctx.db,
      id,
      patch,
      { onRevision: this.ctx.setCurrentRevision, expectedRevision },
    );
    messageLog.debug("message.update done", { id, ms: Date.now() - startedAt });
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
    return messageUtils.pageMessages(this.ctx.db, chatId, before, limit);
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
    return messageUtils.searchMessages(this.ctx.db, query, scope, limit);
  }
}
