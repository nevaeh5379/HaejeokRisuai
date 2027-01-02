import type { Logger } from "@logtape/logtape";
import type { Kysely, Transaction } from "kysely";
import type { NodePostgresMessageSearchResult } from "../../../shared/protocol/databaseApi.ts";
import type { Message } from "../../../shared/protocol/domain/database.ts";
import type {
  MessageFields,
  MessageUpdate,
} from "../../../shared/protocol/domain/message.ts";
import type {
  MessageCreate,
  MessageRemoval,
  MessageWrite,
} from "../../../shared/protocol/domain/storageWrites.ts";
import type {
  ISqlStorage,
  SqlMessagePage,
} from "../../../shared/storage/src/sqlStorage.ts";

/**
 * Driver-supplied message operations backing {@link CommonMessageStorage}.
 * {@link CommonMessageStorage}를 지원하는 드라이버별 메시지 연산 집합.
 */
export interface MessageDomainDriverOps<DB> {
  db: Kysely<DB>;
  log: Logger;
  setCurrentRevision(revision: number): void;
  writeBatch(
    action: string,
    run: (trx: Transaction<DB>) => Promise<void>,
  ): Promise<void>;
  createMessage(
    db: Kysely<DB>,
    chatId: string,
    message: MessageCreate,
    onRevision?: (rev: number) => void,
  ): Promise<Message>;
  writeMessages(
    trx: Transaction<DB>,
    rows: readonly MessageWrite[],
    removals: readonly MessageRemoval[],
  ): Promise<void>;
  deleteMessageById(
    db: Kysely<DB>,
    id: string,
    onRevision?: (rev: number) => void,
  ): Promise<void>;
  listMessageIds(db: Kysely<DB>, chatId: string): Promise<string[]>;
  readMessage<K extends keyof MessageFields>(
    db: Kysely<DB>,
    id: string,
    keys: readonly [K, ...K[]],
  ): Promise<Pick<MessageFields, K>>;
  readMessagesMany<K extends keyof MessageFields>(
    db: Kysely<DB>,
    ids: readonly string[],
    keys: readonly [K, ...K[]],
  ): Promise<Array<Pick<MessageFields, K>>>;
  updateMessage(
    db: Kysely<DB>,
    id: string,
    patch: MessageUpdate<MessageFields>,
    options: { onRevision: (rev: number) => void; expectedRevision?: number },
  ): Promise<void>;
  pageMessages(
    db: Kysely<DB>,
    chatId: string,
    before: number | undefined,
    limit: number,
  ): Promise<SqlMessagePage>;
  searchMessages(
    db: Kysely<DB>,
    query: string,
    scope?: "all" | "active" | "cold",
    limit?: number,
  ): Promise<NodePostgresMessageSearchResult[]>;
}

type MessageDomain = ISqlStorage["message"];

/**
 * Shared `ISqlStorage["message"]` domain implementation reused by PostgreSQL and SQLite drivers.
 * PostgreSQL과 SQLite 드라이버가 공용으로 사용하는 `ISqlStorage["message"]` 도메인 구현체.
 */
export class CommonMessageStorage<DB> implements MessageDomain {
  private readonly ops: MessageDomainDriverOps<DB>;

  constructor(ops: MessageDomainDriverOps<DB>) {
    this.ops = ops;
  }

  /**
   * Creates one message in a chat and links it to the active branch.
   * 채팅에 메시지 하나를 생성하고 활성 브랜치에 연결한다.
   */
  async create(chatId: string, message: MessageCreate): Promise<Message> {
    const startedAt = Date.now();
    this.ops.log.debug("message.create start", { chatId, role: message.role });
    const created = await this.ops.createMessage(
      this.ops.db,
      chatId,
      message,
      this.ops.setCurrentRevision,
    );
    this.ops.log.debug("message.create done", {
      chatId,
      id: created.chatId,
      ms: Date.now() - startedAt,
    });
    return created;
  }

  /**
   * Saves positioned messages and detaches removals in one transaction.
   * 한 트랜잭션에서 위치가 지정된 메시지를 저장하고 삭제 대상의 연결을 끊는다.
   */
  async createMany(
    rows: readonly MessageWrite[],
    removals: readonly MessageRemoval[] = [],
  ): Promise<void> {
    if (rows.length + removals.length === 0) return;
    await this.ops.writeBatch("message:save", (trx) =>
      this.ops.writeMessages(trx, rows, removals),
    );
  }

  /**
   * Deletes a message by ID.
   * ID로 메시지를 삭제한다.
   */
  async delete(id: string): Promise<void> {
    const startedAt = Date.now();
    this.ops.log.debug("message.delete start", { id });
    await this.ops.deleteMessageById(
      this.ops.db,
      id,
      this.ops.setCurrentRevision,
    );
    this.ops.log.debug("message.delete done", {
      id,
      ms: Date.now() - startedAt,
    });
  }

  /**
   * Lists ordered active-branch message IDs for a chat.
   * 채팅의 활성 브랜치 메시지 ID 목록을 조회한다.
   */
  async list(chatId: string): Promise<string[]> {
    const startedAt = Date.now();
    this.ops.log.debug("message.list start", { chatId });
    const ids = await this.ops.listMessageIds(this.ops.db, chatId);
    this.ops.log.debug("message.list done", {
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
    return this.ops.readMessage(this.ops.db, id, keys);
  }

  /**
   * Reads requested fields for multiple messages in a batched query.
   * 여러 메시지의 요청 필드를 배치 쿼리로 조회한다.
   */
  async readMany<K extends keyof MessageFields>(
    ids: readonly string[],
    keys: readonly [K, ...K[]],
  ): Promise<Array<Pick<MessageFields, K>>> {
    return this.ops.readMessagesMany(this.ops.db, ids, keys);
  }

  /**
   * Partially updates fields on an existing message by ID.
   * ID로 기존 메시지의 필드를 부분 수정한다.
   */
  async update<T extends MessageUpdate<T>>(
    id: string,
    patch: T,
    expectedRevision?: number,
  ): Promise<void> {
    const startedAt = Date.now();
    this.ops.log.debug("message.update start", { id });
    await this.ops.updateMessage(this.ops.db, id, patch, {
      onRevision: this.ops.setCurrentRevision,
      expectedRevision,
    });
    this.ops.log.debug("message.update done", {
      id,
      ms: Date.now() - startedAt,
    });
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
    return this.ops.pageMessages(this.ops.db, chatId, before, limit);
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
    return this.ops.searchMessages(this.ops.db, query, scope, limit);
  }
}
