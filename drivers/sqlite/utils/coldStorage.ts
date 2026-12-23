//TODO Files requiring code review

import { type Kysely, type Transaction } from "kysely";
import { z } from "zod";
import { PostgresPayloadError } from "../../common/storageErrors.ts";
import { decodeJsonValue, encodeJsonValue } from "../codecs/jsonCodec.ts";
import { splitMessage } from "../codecs/relationalCodec.ts";
import { asUnknownArray } from "../../common/relationalRows.ts";
import type { JsonValue } from "../../../shared/protocol/json.ts";
import type { PostgresDatabase } from "../kysely/type.ts";
import { chunkIds, safeInsertBatchRows } from "../kysely/schemaMetadata.ts";
import { sqliteNow } from "../kysely/sqlHelpers.ts";
import { beginAuditRevision } from "./revision.ts";

type DbOrTrx = Kysely<PostgresDatabase> | Transaction<PostgresDatabase>;

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeColdKey(key: unknown, label = "coldStorage key"): string {
  if (typeof key !== "string") {
    throw new PostgresPayloadError(`${label} must be a UUID string`);
  }
  const trimmed = key.trim().toLowerCase();
  if (!UUID_REGEX.test(trimmed)) {
    throw new PostgresPayloadError(`${label} must be a valid UUID: ${key}`);
  }
  return trimmed;
}

function normalizeColdKeyList(
  keys: readonly string[],
  label = "keys",
): string[] {
  if (!Array.isArray(keys)) {
    throw new PostgresPayloadError(`${label} must be an array`);
  }
  return [...new Set(keys.map((k) => normalizeColdKey(k, label)))];
}

function normalizePagination(options: { offset: number; limit: number }): {
  offset: number;
  limit: number;
} {
  const offset = Math.floor(Number(options.offset));
  const limit = Math.floor(Number(options.limit));
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new PostgresPayloadError("offset must be a non-negative integer");
  }
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new PostgresPayloadError("limit must be a non-negative integer");
  }
  return { offset, limit };
}

/**
 * Counts stored cold storage archives.
 *
 * @param db - Kysely database or transaction handle.
 * @returns Total number of archive records.
 */
export async function countColdStorage(db: DbOrTrx): Promise<number> {
  const row = await db
    .selectFrom("cold.archives")
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .executeTakeFirstOrThrow();
  return Number(row.count);
}

/**
 * Lists cold storage archive keys ordered lexically with pagination.
 *
 * @param db - Kysely database or transaction handle.
 * @param options - Pagination offset and limit.
 * @returns Lexically ordered archive UUID strings.
 */
export async function listColdStorageKeys(
  db: DbOrTrx,
  options: { offset: number; limit: number },
): Promise<string[]> {
  const { offset, limit } = normalizePagination(options);
  if (limit === 0) return [];

  const rows = await db
    .selectFrom("cold.archives")
    .select("id")
    .orderBy("id", "asc")
    .offset(offset)
    .limit(limit)
    .execute();

  return rows.map((r) => r.id);
}

/**
 * Loads a cold storage archive payload by UUID key.
 *
 * @param db - Kysely database or transaction handle.
 * @param key - Archive UUID key.
 * @returns Decoded archive payload, or `null` if not found.
 */
export async function getColdStorageItem(
  db: DbOrTrx,
  key: string,
): Promise<unknown | null> {
  const normalizedKey = normalizeColdKey(key);

  const archive = await db
    .selectFrom("cold.archives")
    .select(["id", "kind"])
    .where("id", "=", normalizedKey)
    .executeTakeFirst();

  if (!archive) return null;

  const legacyAttr = await db
    .selectFrom("cold.archive_attributes")
    .select("value")
    .where("archive_id", "=", normalizedKey)
    .where("key", "=", "legacy")
    .executeTakeFirst();

  if (legacyAttr) {
    return decodeJsonValue(legacyAttr.value);
  }

  return null;
}

const coldChatMirrorSchema = z.looseObject({
  id: z.unknown().optional(),
  name: z.unknown().optional(),
  note: z.unknown().optional(),
  message: z.unknown(),
});

const coldMessageIdSchema = z.looseObject({
  chatId: z.unknown().optional(),
});

/**
 * Returns `value` when it is a string, otherwise `undefined`.
 * `value`가 문자열이면 그대로 반환하고, 아니면 `undefined`를 반환한다.
 */
function optionalText(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** Chat mirror fields read from one cold archive payload. */
type ColdChatMirror = {
  chatId: string | null;
  name: string;
  note: string;
  messages: JsonValue[];
};

/** Reads the optional embedded chat mirror of a cold archive value. */
function coldChatMirror(value: unknown): ColdChatMirror | null {
  const parsed = coldChatMirrorSchema.safeParse(value);
  if (!parsed.success) return null;
  const messages = asUnknownArray(parsed.data.message);
  if (messages === null) return null;
  return {
    chatId: optionalText(parsed.data.id) ?? null,
    name: optionalText(parsed.data.name) ?? "",
    note: optionalText(parsed.data.note) ?? "",
    messages,
  };
}

/**
 * Upserts a cold storage archive payload by UUID key with audit revision tracking.
 *
 * @param db - Kysely database instance.
 * @param key - Archive UUID key.
 * @param value - JSON-compatible archive payload to persist.
 */
export async function setColdStorageItem(
  db: Kysely<PostgresDatabase>,
  key: string,
  value: unknown,
): Promise<void> {
  const normalizedKey = normalizeColdKey(key);

  await db.transaction().execute(async (trx) => {
    await beginAuditRevision(trx, {
      storageRevision: null,
      databaseInitialized: null,
      scope: "cold-storage",
      action: "coldStorage:set",
      restoredFrom: null,
    });

    await trx
      .insertInto("cold.archives")
      .values({
        id: normalizedKey,
        kind: "legacy",
        revision: 1,
        created_at: sqliteNow(),
        updated_at: sqliteNow(),
      })
      .onConflict((oc) =>
        oc.column("id").doUpdateSet((eb) => ({
          kind: "legacy",
          revision: eb("revision", "+", 1),
          updated_at: sqliteNow(),
        })),
      )
      .execute();

    await trx
      .deleteFrom("cold.archive_attributes")
      .where("archive_id", "=", normalizedKey)
      .execute();

    const encoded = JSON.stringify(encodeJsonValue(value));
    await trx
      .insertInto("cold.archive_attributes")
      .values({
        archive_id: normalizedKey,
        key: "legacy",
        value: encoded,
      })
      .execute();

    await trx
      .deleteFrom("cold.chats")
      .where("archive_id", "=", normalizedKey)
      .execute();

    await mirrorColdChats(trx, normalizedKey, value);
  });
}

/** Mirrors the optional embedded chat of one cold archive payload. */
async function mirrorColdChats(
  trx: Transaction<PostgresDatabase>,
  archiveId: string,
  value: unknown,
): Promise<void> {
  const mirror = coldChatMirror(value);
  if (mirror === null) return;

  await trx
    .insertInto("cold.chats")
    .values({
      archive_id: archiveId,
      position: 0,
      original_chat_id: mirror.chatId,
      name: mirror.name,
      note: mirror.note,
    })
    .execute();

  const messageRows = [];
  const generationRows = [];
  for (let i = 0; i < mirror.messages.length; i++) {
    const built = buildColdMessageRows(archiveId, i, mirror.messages[i]);
    if (!built) continue;
    messageRows.push(built.message);
    if (built.generation) generationRows.push(built.generation);
  }

  const msgBatch = safeInsertBatchRows("sqlite", 13);
  for (let i = 0; i < messageRows.length; i += msgBatch) {
    await trx
      .insertInto("cold.messages")
      .values(messageRows.slice(i, i + msgBatch))
      .execute();
  }

  const genBatch = safeInsertBatchRows("sqlite", 12);
  for (let i = 0; i < generationRows.length; i += genBatch) {
    await trx
      .insertInto("cold.message_generation")
      .values(generationRows.slice(i, i + genBatch))
      .execute();
  }
}

/**
 * Splits a single cold archive message into `cold.messages` and optional
 * `cold.message_generation` insert rows.
 * 콜드 아카이브 메시지 하나를 `cold.messages` 및 선택적 `cold.message_generation`
 * 삽입 행으로 분리한다.
 *
 * @param archiveId - Parent cold archive UUID. 상위 콜드 아카이브 UUID.
 * @param position - Zero-based message position. 0부터 시작하는 메시지 위치.
 * @param message - Raw JSON message payload. 원시 JSON 메시지 페이로드.
 * @returns Split insert rows, or `null` when the entry is not an object. 분리된 삽입 행(객체가 아니면 `null`).
 */
function buildColdMessageRows(
  archiveId: string,
  position: number,
  message: JsonValue,
) {
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    return null;
  }
  const parsedId = coldMessageIdSchema.safeParse(message);
  const chatId = parsedId.success
    ? optionalText(parsedId.data.chatId)
    : undefined;
  const msgId =
    chatId !== undefined && chatId.length > 0 ? chatId : `cold-msg-${position}`;
  const split = splitMessage({
    id: msgId,
    chatId: archiveId,
    position,
    data: message,
  });
  const core = split.core;
  const messageRow = {
    archive_id: archiveId,
    chat_position: 0,
    position,
    original_message_id: core.id,
    role: core.role,
    content_text: core.content_text,
    content_binary: core.content_binary,
    saying_character_id: core.saying_character_id,
    sent_time: core.sent_time,
    sender_name: core.sender_name,
    other_user: core.other_user,
    disabled_scope: core.disabled_scope,
    is_comment: core.is_comment,
  };
  const generationRow = split.generation
    ? {
        archive_id: archiveId,
        chat_position: 0,
        message_position: position,
        model: split.generation.model,
        generation_id: split.generation.generation_id,
        input_tokens: split.generation.input_tokens,
        output_tokens: split.generation.output_tokens,
        max_context: split.generation.max_context,
        stage1_time: split.generation.stage1_time,
        stage2_time: split.generation.stage2_time,
        stage3_time: split.generation.stage3_time,
        stage4_time: split.generation.stage4_time,
      }
    : null;
  return { message: messageRow, generation: generationRow };
}

/**
 * Deletes specified cold storage archives and returns the number of rows removed.
 *
 * @param db - Kysely database instance.
 * @param keys - Archive UUID keys to delete (duplicates are deduplicated).
 * @returns Number of deleted archive rows.
 */
export async function deleteColdStorageItems(
  db: Kysely<PostgresDatabase>,
  keys: readonly string[],
): Promise<number> {
  const uniqueKeys = normalizeColdKeyList(keys);
  if (uniqueKeys.length === 0) return 0;

  return db.transaction().execute(async (trx) => {
    await beginAuditRevision(trx, {
      storageRevision: null,
      databaseInitialized: null,
      scope: "cold-storage",
      action: "coldStorage:delete",
      restoredFrom: null,
    });

    let deleted = 0;
    for (const chunk of chunkIds(uniqueKeys, "sqlite")) {
      const result = await trx
        .deleteFrom("cold.archives")
        .where("id", "in", chunk)
        .executeTakeFirst();
      deleted += Number(result.numDeletedRows);
    }

    return deleted;
  });
}

/**
 * Deletes all cold storage archives except those listed in `retainedKeys`.
 *
 * @param db - Kysely database instance.
 * @param retainedKeys - Archive UUID keys to preserve.
 * @returns Number of pruned archive rows.
 */
export async function pruneColdStorageItems(
  db: Kysely<PostgresDatabase>,
  retainedKeys: readonly string[],
): Promise<number> {
  const uniqueRetained = normalizeColdKeyList(retainedKeys, "retainedKeys");

  return db.transaction().execute(async (trx) => {
    await beginAuditRevision(trx, {
      storageRevision: null,
      databaseInitialized: null,
      scope: "cold-storage",
      action: "coldStorage:prune",
      restoredFrom: null,
    });

    if (uniqueRetained.length === 0) {
      const result = await trx.deleteFrom("cold.archives").executeTakeFirst();
      return Number(result.numDeletedRows);
    }

    const retainedSet = new Set(uniqueRetained);
    const existing = await trx
      .selectFrom("cold.archives")
      .select("id")
      .execute();
    const toDelete = existing
      .map((row) => row.id)
      .filter((id) => !retainedSet.has(id));

    let deleted = 0;
    for (const chunk of chunkIds(toDelete, "sqlite")) {
      const result = await trx
        .deleteFrom("cold.archives")
        .where("id", "in", chunk)
        .executeTakeFirst();
      deleted += Number(result.numDeletedRows);
    }

    return deleted;
  });
}
