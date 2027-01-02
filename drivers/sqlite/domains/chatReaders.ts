import type { Selectable } from "kysely";
import type {
  LoreEntriesTable,
} from "../../../shared/protocol/tables/chat.ts";
import { chatAttributeValueRowSchema } from "../../common/rowSchemas.ts";
import type { ChatAttributeValueRow } from "../../common/relationalRows.ts";
import type { ChatRelationKey } from "../codecs/relationalCodec.ts";
import type {
  ChatBookmarkRow,
  ChatLoreRow,
  ChatMemoryRow,
  ChatModuleRow,
  ChatScriptStateRow,
  ChatSuggestionRow,
} from "../../common/relationalRows.ts";
import type { PostgresDomainContext } from "./shared.ts";

/** Row shape each chat relation reader resolves to. 각 채팅 관계 로더가 반환하는 행 형태. */
type ChatRelationReaderRow = {
  lore: ChatLoreRow;
  suggestions: ChatSuggestionRow;
  modules: ChatModuleRow;
  scriptState: ChatScriptStateRow;
  bookmarks: ChatBookmarkRow;
  memory: ChatMemoryRow;
};

/**
 * Shared chat relation, attribute, and active-branch loaders used by `ChatStorage` and `BranchStorage`.
 * `ChatStorage`와 `BranchStorage`에서 공유하는 채팅 관계·속성·활성 브랜치 로더다.
 */

export class ChatReaders {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  /**
   * Loader of every chat relation, keyed by the relation name in `CHAT_FIELD_STORAGE`.
   * `CHAT_FIELD_STORAGE`의 관계 이름을 키로 하는 모든 채팅 관계 로더 맵이다.
   */
  readonly chatRelationReaders: {
    [K in ChatRelationKey]: (id: string) => Promise<ChatRelationReaderRow[K][]>;
  } = {
    lore: (id: string) => this.readChatLore(id),
    suggestions: (id: string) => this.readChatSuggestions(id),
    modules: (id: string) => this.readChatModules(id),
    scriptState: (id: string) => this.readChatScriptState(id),
    bookmarks: (id: string) => this.readChatBookmarks(id),
    memory: (id: string) => this.readChatMemory(id),
  };

  /** Reads only the relations needed by the requested fields in one round trip. 요청 필드에 필요한 관계만 한 번의 조회로 읽는다. */
  async readChatRelations<K extends ChatRelationKey>(
    id: string,
    keys: readonly K[],
  ): Promise<Partial<{ [P in K]: ChatRelationReaderRow[P][] }>> {
    const entries = await Promise.all(
      keys.map(
        async (key) => [key, await this.chatRelationReaders[key](id)] as const,
      ),
    );

    const related: Partial<{ [P in K]: ChatRelationReaderRow[P][] }> = {};
    for (const [key, rows] of entries) {
      related[key] = rows;
    }
    return related;
  }

  async readChatAttributes(
    id: string,
    keys: readonly string[],
  ): Promise<ChatAttributeValueRow[]> {
    if (keys.length === 0) return [];
    const rows = await this.ctx.db
      .selectFrom("chat.attributes")
      .select(["key", "value"])
      .where("chat_id", "=", id)
      .where("key", "in", keys)
      .execute();
    return rows.map((row) => chatAttributeValueRowSchema.parse(row));
  }

  readChatLore(id: string): Promise<Selectable<LoreEntriesTable>[]> {
    return this.ctx.db
      .selectFrom("chat.lore_entries")
      .selectAll()
      .where("chat_id", "=", id)
      .orderBy("position", "asc")
      .execute();
  }

  readChatSuggestions(id: string) {
    return this.ctx.db
      .selectFrom("chat.suggestions")
      .selectAll()
      .where("chat_id", "=", id)
      .orderBy("position", "asc")
      .execute();
  }

  readChatModules(id: string) {
    return this.ctx.db
      .selectFrom("chat.modules")
      .selectAll()
      .where("chat_id", "=", id)
      .orderBy("position", "asc")
      .execute();
  }

  readChatScriptState(id: string) {
    return this.ctx.db
      .selectFrom("chat.script_state")
      .selectAll()
      .where("chat_id", "=", id)
      .execute();
  }

  readChatBookmarks(id: string) {
    return this.ctx.db
      .selectFrom("chat.bookmarks")
      .selectAll()
      .where("chat_id", "=", id)
      .orderBy("position", "asc")
      .execute();
  }

  readChatMemory(id: string) {
    return this.ctx.db
      .selectFrom("chat.memory")
      .selectAll()
      .where("chat_id", "=", id)
      .where("memory_type", "in", ["hypa-v2", "hypa-v3"])
      .execute();
  }

  readChatActiveBranch(id: string) {
    return this.ctx.db
      .selectFrom("chat.active_branches")
      .select("branch_id")
      .where("chat_id", "=", id)
      .executeTakeFirst();
  }

  /**
   * Batch-loads chat attributes grouped by `chat_id`.
   * 채팅 속성을 `chat_id`별로 묶어 배치 로드한다.
   */
  async readChatAttributesMany(
    ids: readonly string[],
    keys: readonly string[],
  ): Promise<Map<string, ChatAttributeValueRow[]>> {
    const map = new Map<string, ChatAttributeValueRow[]>();
    if (ids.length === 0 || keys.length === 0) return map;
    const rows = await this.ctx.db
      .selectFrom("chat.attributes")
      .select(["chat_id", "key", "value"])
      .where("chat_id", "in", ids)
      .where("key", "in", keys)
      .execute();
    for (const row of rows) {
      const list = map.get(row.chat_id) ?? [];
      list.push(chatAttributeValueRowSchema.parse(row));
      map.set(row.chat_id, list);
    }
    return map;
  }

  /** Batched raw readers for every chat relation filtered by `ids`. `ids`로 필터링한 모든 채팅 관계의 배치 로더. */
  private chatBatchReaders(ids: readonly string[]) {
    const readers: {
      [K in ChatRelationKey]: () => Promise<
        (ChatRelationReaderRow[K] & { chat_id: string })[]
      >;
    } = {
      lore: () =>
        this.ctx.db
          .selectFrom("chat.lore_entries")
          .selectAll()
          .where("chat_id", "in", ids)
          .orderBy("chat_id", "asc")
          .orderBy("position", "asc")
          .execute(),
      suggestions: () =>
        this.ctx.db
          .selectFrom("chat.suggestions")
          .selectAll()
          .where("chat_id", "in", ids)
          .orderBy("chat_id", "asc")
          .orderBy("position", "asc")
          .execute(),
      modules: () =>
        this.ctx.db
          .selectFrom("chat.modules")
          .selectAll()
          .where("chat_id", "in", ids)
          .orderBy("chat_id", "asc")
          .orderBy("position", "asc")
          .execute(),
      scriptState: () =>
        this.ctx.db
          .selectFrom("chat.script_state")
          .selectAll()
          .where("chat_id", "in", ids)
          .execute(),
      bookmarks: () =>
        this.ctx.db
          .selectFrom("chat.bookmarks")
          .selectAll()
          .where("chat_id", "in", ids)
          .orderBy("chat_id", "asc")
          .orderBy("position", "asc")
          .execute(),
      memory: () =>
        this.ctx.db
          .selectFrom("chat.memory")
          .selectAll()
          .where("chat_id", "in", ids)
          .where("memory_type", "in", ["hypa-v2", "hypa-v3"])
          .execute(),
    };
    return readers;
  }

  /**
   * Batch-loads requested chat relations grouped by `chat_id`.
   * 요청된 채팅 관계 테이블을 `chat_id`별로 묶어 배치 조회한다.
   */
  async readChatRelationsMany<K extends ChatRelationKey>(
    ids: readonly string[],
    keys: readonly K[],
  ): Promise<Map<string, Partial<{ [P in K]: ChatRelationReaderRow[P][] }>>> {
    const result = new Map<
      string,
      Partial<{ [P in K]: ChatRelationReaderRow[P][] }>
    >();
    if (ids.length === 0 || keys.length === 0) return result;

    const batchReaders = this.chatBatchReaders(ids);

    const entries = await Promise.all(
      keys.map(async (key) => [key, await batchReaders[key]()] as const),
    );

    for (const [key, rows] of entries) {
      for (const row of rows) {
        const chatId = row.chat_id;
        let entry = result.get(chatId);
        if (!entry) {
          entry = {};
          result.set(chatId, entry);
        }
        const list = entry[key] ?? [];
        list.push(row);
        entry[key] = list;
      }
    }
    return result;
  }

  /**
   * Batch-loads active branch IDs keyed by `chat_id`.
   * 활성 브랜치 ID를 `chat_id`별로 배치 조회한다.
   */
  async readChatActiveBranchesMany(
    ids: readonly string[],
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    if (ids.length === 0) return map;
    const rows = await this.ctx.db
      .selectFrom("chat.active_branches")
      .select(["chat_id", "branch_id"])
      .where("chat_id", "in", ids)
      .execute();
    for (const row of rows) {
      map.set(row.chat_id, row.branch_id);
    }
    return map;
  }
}
