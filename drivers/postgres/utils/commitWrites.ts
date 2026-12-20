import { sql, type Insertable, type Transaction } from "kysely";
import type { PostgresDatabase } from "../type.ts";
import { splitCharacter, splitChat } from "../relationalCodec.ts";

const MAX_PG_QUERY_PARAMS = 30000;
const BULK_INSERT_BATCH_ROWS = 500;

/**
 * Inserts rows in bounded batches so PostgreSQL never exceeds its 65,535 bind
 * parameter limit.
 * PostgreSQL의 65,535 바인드 파라미터 제한을 넘지 않도록 행을 제한된 배치로
 * 나누어 삽입합니다.
 *
 * @param trx - Active database transaction. 활성 데이터베이스 트랜잭션입니다.
 * @param table - Target table name. 대상 테이블 이름입니다.
 * @param rows - Rows to insert. 삽입할 행 목록입니다.
 */
export async function insertBatchedInTrx<TB extends keyof PostgresDatabase & string>(
  trx: Transaction<PostgresDatabase>,
  table: TB,
  rows: readonly Insertable<PostgresDatabase[TB]>[],
): Promise<void> {
  if (rows.length === 0) return;
  const columns = Math.max(1, Object.keys(rows[0] ?? {}).length);
  const batchRows = Math.max(
    1,
    Math.min(
      BULK_INSERT_BATCH_ROWS,
      Math.floor(MAX_PG_QUERY_PARAMS / columns),
    ),
  );
  for (let start = 0; start < rows.length; start += batchRows) {
    await trx
      .insertInto(table)
      .values(rows.slice(start, start + batchRows))
      .execute();
  }
}

/** Inputs of one full-document character upsert. */
type CharacterUpsertInput = {
  id: string;
  position: number;
  data: unknown;
};

/** Inserts the script and lore relation rows of one split character. */
async function insertCharacterPayloadRelations(
  trx: Transaction<PostgresDatabase>,
  split: ReturnType<typeof splitCharacter>,
): Promise<void> {
  if (split.scripts.length > 0) {
    await insertBatchedInTrx(
      trx,
      "character.scripts",
      split.scripts.map((r) => ({
        ...r,
        trigger_payload:
          r.trigger_payload === null
            ? null
            : JSON.stringify(r.trigger_payload),
      })),
    );
  }
  if (split.lore.length > 0) {
    await insertBatchedInTrx(
      trx,
      "character.lore_entries",
      split.lore.map((r) => ({
        ...r,
        cache_payload:
          r.cache_payload === null
            ? null
            : JSON.stringify(r.cache_payload),
      })),
    );
  }
  await insertBatchedInTrx(trx, "character.sd_data", split.sdData);
  await insertBatchedInTrx(trx, "character.assets", split.assets);
}

/**
 * Performs a snapshot/commit full-document character upsert within a transaction.
 *
 * @param trx - Active database transaction.
 * @param input - Character ID, position and full payload.
 */
export async function upsertCharacterInTrx(
  trx: Transaction<PostgresDatabase>,
  input: CharacterUpsertInput,
): Promise<void> {
  const { id, position, data } = input;
  const split = splitCharacter({ id, position, data });
  const core = split.core;

  await trx
    .insertInto("character.characters")
    .values({
      ...core,
      updated_at: sql`now()`,
    })
    .onConflict((oc) =>
      oc.column("id").doUpdateSet({
        ...core,
        updated_at: sql`now()`,
      }),
    )
    .execute();

  await Promise.all([
    trx.deleteFrom("character.attributes").where("character_id", "=", id).execute(),
    trx.deleteFrom("character.tags").where("character_id", "=", id).execute(),
    trx.deleteFrom("character.greetings").where("character_id", "=", id).execute(),
    trx.deleteFrom("character.biases").where("character_id", "=", id).execute(),
    trx.deleteFrom("character.emotions").where("character_id", "=", id).execute(),
    trx.deleteFrom("character.modules").where("character_id", "=", id).execute(),
    trx.deleteFrom("character.group_members").where("group_id", "=", id).execute(),
    trx.deleteFrom("character.chat_folders").where("character_id", "=", id).execute(),
    trx.deleteFrom("character.scripts").where("character_id", "=", id).execute(),
    trx.deleteFrom("character.sd_data").where("character_id", "=", id).execute(),
    trx.deleteFrom("character.assets").where("character_id", "=", id).execute(),
    trx.deleteFrom("character.lore_entries").where("character_id", "=", id).execute(),
  ]);

  if (split.attributes.length > 0) {
    await insertBatchedInTrx(
      trx,
      "character.attributes",
      split.attributes.map((r) => ({
        character_id: id,
        key: r.key,
        value: JSON.stringify(r.value),
      })),
    );
  }
  await insertBatchedInTrx(trx, "character.tags", split.tags);
  await insertBatchedInTrx(trx, "character.greetings", split.greetings);
  await insertBatchedInTrx(trx, "character.biases", split.biases);
  await insertBatchedInTrx(trx, "character.emotions", split.emotions);
  await insertBatchedInTrx(trx, "character.modules", split.modules);
  await insertBatchedInTrx(trx, "character.group_members", split.groupMembers);
  await insertBatchedInTrx(trx, "character.chat_folders", split.chatFolders);
  await insertCharacterPayloadRelations(trx, split);
}

/** Inputs of one full-document chat upsert. */
export type ChatUpsertInput = {
  id: string;
  characterId: string;
  position: number;
  data: unknown;
};

/** Inserts the memory and lore relation rows of one split chat. */
async function insertChatPayloadRelations(
  trx: Transaction<PostgresDatabase>,
  split: ReturnType<typeof splitChat>,
): Promise<void> {
  if (split.memory.length > 0) {
    await insertBatchedInTrx(
      trx,
      "chat.memory",
      split.memory.map((r) => ({
        ...r,
        payload: JSON.stringify(r.payload),
      })),
    );
  }
  if (split.lore.length > 0) {
    await insertBatchedInTrx(
      trx,
      "chat.lore_entries",
      split.lore.map((r) => ({
        ...r,
        cache_payload:
          r.cache_payload === null
            ? null
            : JSON.stringify(r.cache_payload),
      })),
    );
  }
}

/**
 * Performs a snapshot/commit full-document chat upsert within a transaction.
 *
 * @param trx - Active database transaction.
 * @param input - Chat ID, owning character, position and full payload.
 */
export async function upsertChatInTrx(
  trx: Transaction<PostgresDatabase>,
  input: ChatUpsertInput,
): Promise<void> {
  const { id, characterId, position, data } = input;
  const split = splitChat({ id, characterId, position, data });
  const core = split.core;

  await trx
    .insertInto("chat.chats")
    .values({
      ...core,
      updated_at: sql`now()`,
    })
    .onConflict((oc) =>
      oc.column("id").doUpdateSet({
        ...core,
        updated_at: sql`now()`,
      }),
    )
    .execute();

  await Promise.all([
    trx.deleteFrom("chat.attributes").where("chat_id", "=", id).execute(),
    trx.deleteFrom("chat.suggestions").where("chat_id", "=", id).execute(),
    trx.deleteFrom("chat.modules").where("chat_id", "=", id).execute(),
    trx.deleteFrom("chat.script_state").where("chat_id", "=", id).execute(),
    trx.deleteFrom("chat.bookmarks").where("chat_id", "=", id).execute(),
    trx.deleteFrom("chat.memory").where("chat_id", "=", id).execute(),
    trx.deleteFrom("chat.lore_entries").where("chat_id", "=", id).execute(),
  ]);

  if (split.attributes.length > 0) {
    await insertBatchedInTrx(
      trx,
      "chat.attributes",
      split.attributes.map((r) => ({
        chat_id: id,
        key: r.key,
        value: JSON.stringify(r.value),
      })),
    );
  }
  await insertBatchedInTrx(trx, "chat.suggestions", split.suggestions);
  await insertBatchedInTrx(trx, "chat.modules", split.modules);
  await insertBatchedInTrx(trx, "chat.script_state", split.scriptState);
  await insertBatchedInTrx(trx, "chat.bookmarks", split.bookmarks);
  await insertChatPayloadRelations(trx, split);
}

/** Reorders the bot presets to `order`, appending untouched ones. */
export async function reorderPresetsInTrx(
  trx: Transaction<PostgresDatabase>,
  order: readonly string[],
): Promise<void> {
  const existing = await trx
    .selectFrom("system.bot_presets")
    .select(["preset_id", "position"])
    .orderBy("position", "asc")
    .execute();
  if (existing.length === 0) return;

  const existingSet = new Set(existing.map((r) => r.preset_id));
  const orderedIds: string[] = [];
  const seen = new Set<string>();
  for (const id of order) {
    if (existingSet.has(id) && !seen.has(id)) {
      orderedIds.push(id);
      seen.add(id);
    }
  }
  for (const row of existing) {
    if (!seen.has(row.preset_id)) {
      orderedIds.push(row.preset_id);
      seen.add(row.preset_id);
    }
  }

  const maxPosition = existing.reduce(
    (max, r) => Math.max(max, Number(r.position)),
    -1,
  );
  const offset = maxPosition + orderedIds.length + 1;

  await trx
    .updateTable("system.bot_presets")
    .set((eb) => ({ position: eb("position", "+", offset) }))
    .execute();

  for (let i = 0; i < orderedIds.length; i++) {
    await trx
      .updateTable("system.bot_presets")
      .set({ position: i, updated_at: sql`now()` })
      .where("preset_id", "=", orderedIds[i])
      .execute();
  }
}