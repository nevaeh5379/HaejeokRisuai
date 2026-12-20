import { sql, type Selectable } from "kysely";
import { randomUUID } from "node:crypto";
import {
  Chat,
  type ChatFields,
  type ChatFolder,
  type ChatFolderUpdate,
  type ChatUpdate,
} from "../../../shared/protocol/domain/chat.ts";
import type {
  RecentChat,
  SqlChatListItem,
} from "../../../shared/storage/src/sqlStorage.ts";
import type { JsonObject, JsonValue } from "../../../shared/protocol/json.ts";
import type { ChatsTable } from "../../../shared/protocol/tables/chat.ts";
import { chatPatch } from "../patch/chat/index.ts";
import { CHAT_RELATIONS } from "../patch/chat/relation.ts";
import { containsNul } from "../relationalCodec.ts";
import * as chat from "../utils/chat.ts";
import { typedKeys } from "../utils/keys.ts";
import * as messageUtils from "../utils/message.ts";
import { beginRevision, lockStorageRevision } from "../utils/revision.ts";
import type { ChatReaders } from "./chatReaders.ts";
import { type ISqlStorageDomain,
  insertBatched,
  namespaceLogger,
  type PostgresDomainContext,
} from "./shared.ts";

const chatLog = namespaceLogger("chat");

function canonicalizeRelationValue(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
      try {
        return canonicalizeRelationValue(JSON.parse(trimmed));
      } catch {
        return value;
      }
    }
    return value;
  }
  if (Array.isArray(value)) return value.map(canonicalizeRelationValue);
  if (typeof value === "object") {
    const sorted: JsonObject = {};
    for (const key of Object.keys(value as JsonObject).sort()) {
      sorted[key] = canonicalizeRelationValue(
        (value as JsonObject)[key],
      ) as JsonValue;
    }
    return sorted;
  }
  return value;
}

/**
 * Compares existing relation table rows with incoming insertable rows to skip
 * no-op delete+insert cycles that would otherwise pollute `system.audit_log`.
 * 기존 관계 테이블 행과 새로 들어온 삽입 대상 행을 비교하여, `system.audit_log`를
 * 오염시키는 무변경 삭제+삽입 사이클을 건너뜁니다.
 *
 * @param existingRows - Rows currently stored in PostgreSQL. 현재 PostgreSQL에 저장된 행들입니다.
 * @param nextRows - Candidate replacement rows. 교체 후보 행들입니다.
 * @returns `true` when both row sets are equivalent. 두 행 집합이 동등하면 `true`입니다.
 */
function sameRelationRows(
  existingRows: readonly JsonObject[],
  nextRows: readonly JsonObject[],
): boolean {
  if (existingRows.length !== nextRows.length) return false;
  if (existingRows.length === 0) return true;
  const existingKeys = existingRows
    .map((row) => JSON.stringify(canonicalizeRelationValue(row)))
    .sort();
  const nextKeys = nextRows
    .map((row) => JSON.stringify(canonicalizeRelationValue(row)))
    .sort();
  for (let i = 0; i < existingKeys.length; i++) {
    if (existingKeys[i] !== nextKeys[i]) return false;
  }
  return true;
}

/**
 * PostgreSQL `ChatStorage` implementation conforming to `ISqlStorage["chat"]`.
 * `ISqlStorage["chat"]` 계약을 구현하는 PostgreSQL `ChatStorage` 클래스입니다.
 */

export class ChatStorage implements ISqlStorageDomain<"chat"> {
  private readonly ctx: PostgresDomainContext;
  private readonly readers: ChatReaders;

  constructor(ctx: PostgresDomainContext, readers: ChatReaders) {
    this.ctx = ctx;
    this.readers = readers;
  }


  /**
   * Creates a handle without querying or checking existence
   */
  ref(id: string): Chat {
    return new Chat(
      id,
      (...keys) => this.read(id, ...keys),
      (patch) => this.update(id, patch),
    );
  }

  /**
   * Checks existence and returns a handle; rejects for a missing chat
   */
  async load(id: string): Promise<Chat> {
    const startedAt = Date.now();
    chatLog.debug("chat.load start", { id });
    const row = await this.ctx.db
      .selectFrom("chat.chats")
      .select("id")
      .where("id", "=", id)
      .executeTakeFirst();
    if (!row) {
      throw new Error(`Chat not found: ${id}`);
    }
    chatLog.debug("chat.load done", { id, ms: Date.now() - startedAt });
    return this.ref(id);
  }

  /**
   * Reads only requested fields; does not hydrate messages or unrelated large fields
   * TODO: Implement projection query for chat columns
   */
  async read<K extends keyof ChatFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<ChatFields, K>> {
    const startedAt = Date.now();
    chatLog.debug("chat.read start", { id, keys });
    const plan = chat.planChatRead(keys);

    const row = (await this.ctx.db
      .selectFrom("chat.chats")
      .select(plan.columns)
      .where("chat.chats.id", "=", id)
      .executeTakeFirst()) satisfies
      Partial<Selectable<ChatsTable>> | undefined;

    if (row === undefined) {
      throw new Error(`Chat not found: ${id}`);
    }

    const attributes = await this.readers.readChatAttributes(
      id,
      plan.attributeKeys,
    );
    const related = await this.readers.readChatRelations(id, plan.relationKeys);
    const activeBranch = plan.needsActiveBranch
      ? await this.readers.readChatActiveBranch(id)
      : undefined;

    const rebuilt = chat.rebuild(row, keys, {
      ...related,
      attributes,
      activeBranchId: activeBranch?.branch_id,
    });

    chatLog.debug("chat.read done", {
      id,
      keys,
      ms: Date.now() - startedAt,
    });
    return rebuilt;
  }

  /**
   * Reads requested fields for multiple chats in batched queries; missing IDs are omitted.
   * 여러 채팅의 요청 필드를 배치 쿼리로 조회하며, 존재하지 않는 ID는 생략합니다.
   *
   * @param ids - Chat IDs to read. 조회할 채팅 ID 목록입니다.
   * @param keys - Chat fields to project. 조회할 채팅 필드 키 목록입니다.
   * @returns Projected chat records ordered by requested IDs. 요청 ID 순서의 채팅 필드 목록입니다.
   */
  async readMany<K extends keyof ChatFields>(
      ids: readonly string[],
      keys: readonly [K, ...K[]],
    ): Promise<Array<Pick<ChatFields, K> & { id: string }>> {
    const startedAt = Date.now();
    const uniqueIds = [
      ...new Set(ids.filter((id) => typeof id === "string" && id.length > 0)),
    ];
    chatLog.debug("chat.readMany start", {
      count: uniqueIds.length,
      keys,
    });
    if (uniqueIds.length === 0) {
      chatLog.debug("chat.readMany done", { count: 0, ms: 0 });
      return [];
    }

    const plan = chat.planChatRead(keys);
    const rows = await this.ctx.db
      .selectFrom("chat.chats")
      .select(plan.columns)
      .where("chat.chats.id", "in", uniqueIds)
      .execute();

    if (rows.length === 0) {
      chatLog.debug("chat.readMany done", {
        count: 0,
        ms: Date.now() - startedAt,
      });
      return [];
    }

    const foundIds = rows.map((row) => String(row.id));
    const [attributesByChat, relationsByChat, activeBranchByChat] =
      await Promise.all([
        this.readers.readChatAttributesMany(foundIds, plan.attributeKeys),
        this.readers.readChatRelationsMany(foundIds, plan.relationKeys),
        plan.needsActiveBranch
          ? this.readers.readChatActiveBranchesMany(foundIds)
          : Promise.resolve(new Map<string, string>()),
      ]);

    const byId = new Map<string, Pick<ChatFields, K> & { id: string }>();
    for (const row of rows) {
      const chatId = String(row.id);
      const rebuilt = chat.rebuild(row, keys, {
        ...relationsByChat.get(chatId),
        attributes: attributesByChat.get(chatId) ?? [],
        activeBranchId: activeBranchByChat.get(chatId),
      });
      byId.set(chatId, { ...rebuilt, id: chatId });
    }

    const ordered: Array<Pick<ChatFields, K> & { id: string }> = [];
    for (const id of uniqueIds) {
      const item = byId.get(id);
      if (item) ordered.push(item);
    }

    chatLog.debug("chat.readMany done", {
      count: ordered.length,
      ms: Date.now() - startedAt,
    });
    return ordered;
  }

  /**
   * Atomic patch: omitted fields survive; supplied collections replace only that field
   */
  async update(id: string, patch: ChatUpdate): Promise<void> {
    const startedAt = Date.now();
    chatLog.debug("chat.update start", {
      id,
      patchKeys: Object.keys(patch),
    });
    // undefined는 생략된 필드로 취급합니다. 모든 필드가 undefined인 경우 건너 뜁니다.
    if (Object.values(patch).every((value) => value === undefined)) {
      chatLog.debug("chat.update skipped: empty patch", { id });
      return;
    }

    if (containsNul(patch)) {
      throw new Error("includes \\0.");
    }
    await this.ctx.db.transaction().execute(async (trx) => {
      await lockStorageRevision(trx);
      if (!(await chat.exists(id, trx))) {
        throw new Error(`Chat not found: ${id}`);
      }

      const encoded = chatPatch(id, patch);
      await beginRevision(trx, "chat:update");
      if (Object.keys(encoded.columns).length > 0) {
        await chat.updateColumns(id, encoded.columns, trx);
      }
      const relationsKeys = typedKeys(encoded.relations);

      for (const key of relationsKeys) {
        if (key === "hypaV2Data" || key === "hypaV3Data") {
          const memoryRows = encoded.relations[key];
          if (!memoryRows) continue;
          await trx
            .insertInto("chat.memory")
            .values(memoryRows)
            .onConflict((oc) =>
              oc
                .columns(["chat_id", "memory_type"])
                .doUpdateSet((eb) => ({
                  payload: eb.ref("excluded.payload"),
                }))
                .where((eb) =>
                  eb(
                    eb.ref("chat.memory.payload"),
                    "is distinct from",
                    eb.ref("excluded.payload"),
                  ),
                ),
            )
            .execute();
          continue;
        }

        const rows = encoded.relations[key];
        if (!rows) continue;

        const { table } = CHAT_RELATIONS[key];
        const existingRows = await trx
          .selectFrom(table)
          .selectAll()
          .where("chat_id", "=", id)
          .execute();
        if (sameRelationRows(existingRows as JsonObject[], rows)) {
          continue;
        }
        if (existingRows.length > 0) {
          await trx.deleteFrom(table).where("chat_id", "=", id).execute();
        }
        if (rows.length > 0) {
          await insertBatched(trx, table, rows);
        }
      }

      if (encoded.attributes.length) {
        await trx
          .insertInto("chat.attributes")
          .values(encoded.attributes)
          .onConflict((oc) =>
            oc
              .columns(["chat_id", "key"])
              .doUpdateSet((eb) => ({ value: eb.ref("excluded.value") }))
              .where((eb) =>
                eb(
                  eb.ref("chat.attributes.value"),
                  "is distinct from",
                  eb.ref("excluded.value"),
                ),
              ),
          )
          .execute();
      }
    });
    chatLog.debug("chat.update done", {
      id,
      ms: Date.now() - startedAt,
    });
  }

  /**
   * Count chats for a character
   */
  async count(characterId: string): Promise<number> {
    const startedAt = Date.now();
    chatLog.debug("chat.count start", { characterId });
    const result = await this.ctx.db
      .selectFrom("chat.chats")
      .select((eb) => eb.fn.countAll<string>().as("count"))
      .where("character_id", "=", characterId)
      .executeTakeFirstOrThrow();
    const count = Number(result.count);
    chatLog.debug("chat.count done", {
      characterId,
      count,
      ms: Date.now() - startedAt,
    });
    return count;
  }

  /**
   * Bounded range ordered by position then ID
   * TODO: Implement paged chat list query
   */
  async list(
      characterId: string,
      options?: { offset?: number; limit?: number },
    ): Promise<SqlChatListItem[]> {
    const startedAt = Date.now();
    chatLog.debug("chat.list start", {
      characterId,
      offset: options?.offset ?? null,
      limit: options?.limit ?? null,
    });
    let sql = this.ctx.db
      .selectFrom("chat.chats")
      .select([
        "chat.chats.id",
        "chat.chats.position",
        "chat.chats.name",
        "chat.chats.folder_id",
        "chat.chats.last_message_time",
      ])
      .where("chat.chats.character_id", "=", characterId)
      .orderBy("chat.chats.position", "asc");

    if (options) {
      if (options.offset) {
        sql = sql.offset(options.offset);
      }

      if (options.limit) {
        sql = sql.limit(options.limit);
      }
    }

    const rows = await sql.execute();
    chatLog.debug("chat.list done", {
      characterId,
      count: rows.length,
      ms: Date.now() - startedAt,
    });
    return rows.map((row) => ({
      id: row.id,
      position: row.position,
      name: row.name ?? "",
      folderId: row.folder_id ?? undefined,
      lastDate:
        row.last_message_time == null
          ? undefined
          : Number(row.last_message_time),
    }));
  }

  /**
   * Appends if position is omitted; parent and initial chat state are persisted atomically
   */
  async create(
      characterId: string,
      name: string,
      position?: number,
    ): Promise<Chat> {
    const startedAt = Date.now();
    chatLog.debug("chat.create start", {
      characterId,
      name,
      position: position ?? null,
    });
    const id = randomUUID();
    await this.ctx.db.transaction().execute(async (trx) => {
      await beginRevision(trx, "chat:create");
      const maxPosition = await chat.position.max(characterId, trx);
      if (position !== undefined && maxPosition === -1) {
        throw new Error("position has value. but maxPosition's -1.");
      }

      if (position !== undefined) {
        await trx
          .updateTable("chat.chats")
          .set((eb) => ({
            position: eb("chat.chats.position", "+", 1),
          }))
          .where("chat.chats.character_id", "=", characterId)
          .where("chat.chats.position", ">=", position)
          .executeTakeFirstOrThrow();
      }

      await trx
        .insertInto("chat.chats")
        .values({
          id: id,
          character_id: characterId,
          position: position ?? maxPosition + 1,
          name: name,
          note: "",
          sd_data: null,
          supa_memory_data: null,
          last_memory: null,
          is_streaming: null,
          streaming_optimization_mode: null,
          bound_persona_id: null,
          first_message_index: null,
          folder_id: null,
          last_message_time: null,
          updated_at: sql`now()`,
        })
        .executeTakeFirstOrThrow();
    });

    chatLog.debug("chat.create done", {
      id,
      characterId,
      ms: Date.now() - startedAt,
    });
    return this.ref(id);
  }

  /**
   * Deletes the chat and its owned records atomically; rejects for a missing chat
   */
  async delete(id: string): Promise<void> {
    const startedAt = Date.now();
    chatLog.debug("chat.delete start", { id });
    await this.ctx.db.transaction().execute(async (trx) => {
      await beginRevision(trx, "chat:delete");

      const result = await trx
        .deleteFrom("chat.chats")
        .where("id", "=", id)
        .executeTakeFirst();

      if (result.numDeletedRows === 0n) {
        throw new Error(`Chat not found: ${id}`);
      }
    });
    chatLog.debug("chat.delete done", { id, ms: Date.now() - startedAt });
  }

  /**
   * Moves within the same character, updating affected sibling positions atomically
   */
  async move(id: string, position: number): Promise<void> {
    if (!Number.isInteger(position) || position < 0) {
      throw new Error("Invalid position: must be a non-negative integer");
    }
    const startedAt = Date.now();
    chatLog.debug("chat.move start", { id, position });

    await this.ctx.db.transaction().execute(async (trx) => {
      await lockStorageRevision(trx);

      const current = await trx
        .selectFrom("chat.chats")
        .select(["character_id", "position"])
        .where("id", "=", id)
        .executeTakeFirst();
      if (!current) throw new Error(`Chat not found: ${id}`);

      const maxPosition = await chat.position.max(current.character_id, trx);
      if (position > maxPosition) {
        throw new Error(`Invalid position: must not exceed ${maxPosition}`);
      }
      if (position === current.position) {
        chatLog.warn(
          "chat.move: chat is already at the requested position; skipping move.",
          { id, position },
        );
        return;
      }

      await beginRevision(trx, "chat:move");
      await trx
        .updateTable("chat.chats")
        .set((eb) => ({
          position: eb
            .case()
            .when("id", "=", id)
            .then(position)
            .else(eb("position", "+", position < current.position ? 1 : -1))
            .end(),
        }))
        .where("character_id", "=", current.character_id)
        .where("position", ">=", Math.min(current.position, position))
        .where("position", "<=", Math.max(current.position, position))
        .execute();
    });
    chatLog.debug("chat.move done", {
      id,
      position,
      ms: Date.now() - startedAt,
    });
  }

  /**
   * Lightweight feed; activeChatId pins the opened chat ahead of the limit
   */
  async listRecent(
      limit?: number,
      activeChatId?: string,
    ): Promise<RecentChat[]> {
    const startedAt = Date.now();
    chatLog.debug("chat.listRecent start", {
      limit: limit ?? null,
      activeChatId: activeChatId ?? null,
    });
    const recent = await messageUtils.listRecentChats(
      this.ctx.db,
      limit,
      activeChatId,
    );
    chatLog.debug("chat.listRecent done", {
      count: recent.length,
      ms: Date.now() - startedAt,
    });
    return recent;
  }

  readonly position = {
    /**
     * @param id character id.
     * @return value max position. or -1 if character has no any chats.
     */
    max: async (id: string): Promise<number> => {
      const startedAt = Date.now();
      chatLog.debug("chat.position.max start", { id });
      const max = await this.ctx.db
        .transaction()
        .execute<number>((trx) => chat.position.max(id, trx));
      chatLog.debug("chat.position.max done", {
        id,
        max,
        ms: Date.now() - startedAt,
      });
      return max;
    },
  };

  readonly folder = {
    list: async (characterId: string): Promise<ChatFolder[]> => {
      const startedAt = Date.now();
      chatLog.debug("chat.folder.list start", { characterId });
      const rows = await this.ctx.db
        .selectFrom("character.chat_folders")
        .select(["folder_id", "name", "color", "folded"])
        .where("character_id", "=", characterId)
        .orderBy("position", "asc")
        .execute();
      const folders: ChatFolder[] = rows.map((row) => ({
        id: row.folder_id,
        ...(row.name === null ? {} : { name: row.name }),
        ...(row.color === null ? {} : { color: row.color }),
        folded: row.folded,
      }));
      chatLog.debug("chat.folder.list done", {
        characterId,
        count: folders.length,
        ms: Date.now() - startedAt,
      });
      return folders;
    },

    create: async (
      characterId: string,
      name: string,
      position?: number,
    ): Promise<ChatFolder> => {
      if (
        position !== undefined &&
        (!Number.isInteger(position) || position < 0)
      ) {
        throw new Error("Invalid position: must be a non-negative integer");
      }
      if (containsNul(name)) {
        throw new Error("includes \\0.");
      }
      const startedAt = Date.now();
      chatLog.debug("chat.folder.create start", {
        characterId,
        name,
        position: position ?? null,
      });
      const id = randomUUID();
      const created: ChatFolder = {
        id,
        name,
        folded: false,
      };

      await this.ctx.db.transaction().execute(async (trx) => {
        await lockStorageRevision(trx);
        const existing = await trx
          .selectFrom("character.chat_folders")
          .select(["folder_id", "name", "color", "folded"])
          .where("character_id", "=", characterId)
          .orderBy("position", "asc")
          .execute();

        if (position !== undefined && position > existing.length) {
          throw new Error(
            `Invalid position: must not exceed ${existing.length}`,
          );
        }

        await beginRevision(trx, "chat:folder:create");
        const insertAt = position ?? existing.length;
        if (insertAt === existing.length) {
          await trx
            .insertInto("character.chat_folders")
            .values({
              character_id: characterId,
              position: insertAt,
              folder_id: id,
              name,
              color: null,
              folded: false,
            })
            .executeTakeFirstOrThrow();
        } else {
          const next = [...existing];
          next.splice(insertAt, 0, {
            folder_id: id,
            name,
            color: null,
            folded: false,
          });
          await trx
            .deleteFrom("character.chat_folders")
            .where("character_id", "=", characterId)
            .execute();
          await trx
            .insertInto("character.chat_folders")
            .values(
              next.map((row, idx) => ({
                character_id: characterId,
                position: idx,
                folder_id: row.folder_id,
                name: row.name,
                color: row.color,
                folded: row.folded,
              })),
            )
            .execute();
        }
      });

      chatLog.debug("chat.folder.create done", {
        characterId,
        id,
        ms: Date.now() - startedAt,
      });
      return created;
    },

    update: async (
      characterId: string,
      folderId: string,
      patch: ChatFolderUpdate,
    ): Promise<void> => {
      if (containsNul(patch)) {
        throw new Error("includes \\0.");
      }
      const updates: {
        folder_id?: string;
        name?: string | null;
        color?: string | null;
        folded?: boolean;
      } = {};
      if (patch.id !== undefined) updates.folder_id = patch.id;
      if ("name" in patch) updates.name = patch.name ?? null;
      if ("color" in patch) updates.color = patch.color ?? null;
      if (patch.folded !== undefined) updates.folded = patch.folded;
      if (Object.keys(updates).length === 0) return;

      const startedAt = Date.now();
      chatLog.debug("chat.folder.update start", { characterId, folderId });

      await this.ctx.db.transaction().execute(async (trx) => {
        await lockStorageRevision(trx);
        await beginRevision(trx, "chat:folder:update");
        const result = await trx
          .updateTable("character.chat_folders")
          .set(updates)
          .where("character_id", "=", characterId)
          .where("folder_id", "=", folderId)
          .executeTakeFirst();
        if (result.numUpdatedRows === 0n) {
          throw new Error(
            `Chat folder not found: ${characterId}/${folderId}`,
          );
        }
        if (patch.id !== undefined && patch.id !== folderId) {
          await trx
            .updateTable("chat.chats")
            .set({ folder_id: patch.id, updated_at: sql`now()` })
            .where("character_id", "=", characterId)
            .where("folder_id", "=", folderId)
            .execute();
        }
      });

      chatLog.debug("chat.folder.update done", {
        characterId,
        folderId,
        ms: Date.now() - startedAt,
      });
    },

    delete: async (characterId: string, folderId: string): Promise<void> => {
      const startedAt = Date.now();
      chatLog.debug("chat.folder.delete start", { characterId, folderId });

      await this.ctx.db.transaction().execute(async (trx) => {
        await lockStorageRevision(trx);
        const existing = await trx
          .selectFrom("character.chat_folders")
          .select(["folder_id", "name", "color", "folded"])
          .where("character_id", "=", characterId)
          .orderBy("position", "asc")
          .execute();

        const targetIdx = existing.findIndex(
          (row) => row.folder_id === folderId,
        );
        if (targetIdx === -1) {
          throw new Error(
            `Chat folder not found: ${characterId}/${folderId}`,
          );
        }

        await beginRevision(trx, "chat:folder:delete");
        const remaining = existing.filter(
          (row) => row.folder_id !== folderId,
        );
        await trx
          .deleteFrom("character.chat_folders")
          .where("character_id", "=", characterId)
          .execute();
        if (remaining.length > 0) {
          await trx
            .insertInto("character.chat_folders")
            .values(
              remaining.map((row, idx) => ({
                character_id: characterId,
                position: idx,
                folder_id: row.folder_id,
                name: row.name,
                color: row.color,
                folded: row.folded,
              })),
            )
            .execute();
        }
        await trx
          .updateTable("chat.chats")
          .set({ folder_id: null, updated_at: sql`now()` })
          .where("character_id", "=", characterId)
          .where("folder_id", "=", folderId)
          .execute();
      });

      chatLog.debug("chat.folder.delete done", {
        characterId,
        folderId,
        ms: Date.now() - startedAt,
      });
    },

    move: async (
      characterId: string,
      folderId: string,
      position: number,
    ): Promise<void> => {
      if (!Number.isInteger(position) || position < 0) {
        throw new Error("Invalid position: must be a non-negative integer");
      }
      const startedAt = Date.now();
      chatLog.debug("chat.folder.move start", {
        characterId,
        folderId,
        position,
      });

      await this.ctx.db.transaction().execute(async (trx) => {
        await lockStorageRevision(trx);
        const existing = await trx
          .selectFrom("character.chat_folders")
          .select(["folder_id", "name", "color", "folded"])
          .where("character_id", "=", characterId)
          .orderBy("position", "asc")
          .execute();

        const currentIndex = existing.findIndex(
          (row) => row.folder_id === folderId,
        );
        if (currentIndex === -1) {
          throw new Error(
            `Chat folder not found: ${characterId}/${folderId}`,
          );
        }
        if (position >= existing.length) {
          throw new Error(
            `Invalid position: must not exceed ${existing.length - 1}`,
          );
        }
        if (position === currentIndex) {
          return;
        }

        await beginRevision(trx, "chat:folder:move");
        const next = [...existing];
        const [moved] = next.splice(currentIndex, 1);
        next.splice(position, 0, moved);

        await trx
          .deleteFrom("character.chat_folders")
          .where("character_id", "=", characterId)
          .execute();
        await trx
          .insertInto("character.chat_folders")
          .values(
            next.map((row, idx) => ({
              character_id: characterId,
              position: idx,
              folder_id: row.folder_id,
              name: row.name,
              color: row.color,
              folded: row.folded,
            })),
          )
          .execute();
      });

      chatLog.debug("chat.folder.move done", {
        characterId,
        folderId,
        position,
        ms: Date.now() - startedAt,
      });
    },
  };

}
