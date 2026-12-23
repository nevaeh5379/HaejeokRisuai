//TODO Files requiring code review

import { sql, type Kysely, type Transaction } from "kysely";
import { z } from "zod";
import { PostgresPayloadError } from "../../common/storageErrors.ts";
import { decodeJsonValue, encodeJsonValue } from "../jsonCodec.ts";
import { splitMessage } from "../relationalCodec.ts";
import { asUnknownArray } from "../../common/relationalRows.ts";
import type { JsonValue } from "../../../shared/protocol/json.ts";
import type { PostgresDatabase } from "../type.ts";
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

  const result = await sql<{ id: string }>`
    SELECT id::text AS id
    FROM cold.archives
    ORDER BY id::text ASC
    OFFSET ${offset} LIMIT ${limit}
  `.execute(db);

  return result.rows.map((r) => r.id);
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

  const archive = await sql<{ id: string; kind: string }>`
    SELECT id::text AS id, kind
    FROM cold.archives
    WHERE id = ${normalizedKey}::uuid
  `.execute(db);

  if (archive.rows.length === 0) return null;

  const legacyAttr = await sql<{ value: unknown }>`
    SELECT value
    FROM cold.archive_attributes
    WHERE archive_id = ${normalizedKey}::uuid AND key = 'legacy'
  `.execute(db);

  if (legacyAttr.rows.length > 0) {
    return decodeJsonValue(legacyAttr.rows[0].value);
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

    await sql`
      INSERT INTO cold.archives (id, kind, revision, created_at, updated_at)
      VALUES (${normalizedKey}::uuid, 'legacy', 1, NOW(), NOW())
      ON CONFLICT (id) DO UPDATE SET
        kind = 'legacy',
        revision = cold.archives.revision + 1,
        updated_at = NOW()
    `.execute(trx);

    await sql`
      DELETE FROM cold.archive_attributes WHERE archive_id = ${normalizedKey}::uuid
    `.execute(trx);

    const encoded = JSON.stringify(encodeJsonValue(value));
    await sql`
      INSERT INTO cold.archive_attributes (archive_id, key, value)
      VALUES (${normalizedKey}::uuid, 'legacy', ${encoded}::jsonb)
    `.execute(trx);

    await sql`
      DELETE FROM cold.chats WHERE archive_id = ${normalizedKey}::uuid
    `.execute(trx);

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

  await sql`
    INSERT INTO cold.chats (archive_id, position, original_chat_id, name, note)
    VALUES (
      ${archiveId}::uuid,
      0,
      ${mirror.chatId},
      ${mirror.name},
      ${mirror.note}
    )
  `.execute(trx);

  for (let i = 0; i < mirror.messages.length; i++) {
    await mirrorColdMessage(trx, archiveId, i, mirror.messages[i]);
  }
}

/** Mirrors one message, and its generation when present, of the cold chat. */
async function mirrorColdMessage(
  trx: Transaction<PostgresDatabase>,
  archiveId: string,
  position: number,
  message: JsonValue,
): Promise<void> {
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    return;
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
  await sql`
    INSERT INTO cold.messages (
      archive_id, chat_position, position, original_message_id,
      role, content_text, content_binary, saying_character_id,
      sent_time, sender_name, other_user, disabled_scope, is_comment
    ) VALUES (
      ${archiveId}::uuid, 0, ${position}, ${core.id},
      ${core.role}, ${core.content_text}, ${core.content_binary},
      ${core.saying_character_id}, ${core.sent_time}, ${core.sender_name},
      ${core.other_user}, ${core.disabled_scope}, ${core.is_comment}
    )
  `.execute(trx);

  if (split.generation) {
    const gen = split.generation;
    await sql`
      INSERT INTO cold.message_generation (
        archive_id, chat_position, message_position,
        model, generation_id, input_tokens, output_tokens, max_context,
        stage1_time, stage2_time, stage3_time, stage4_time
      ) VALUES (
        ${archiveId}::uuid, 0, ${position},
        ${gen.model}, ${gen.generation_id}, ${gen.input_tokens},
        ${gen.output_tokens}, ${gen.max_context},
        ${gen.stage1_time}, ${gen.stage2_time}, ${gen.stage3_time}, ${gen.stage4_time}
      )
    `.execute(trx);
  }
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

    const result = await sql`
      DELETE FROM cold.archives
      WHERE id = ANY(${uniqueKeys}::uuid[])
    `.execute(trx);

    return Number(result.numAffectedRows ?? 0n);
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

    const result =
      uniqueRetained.length === 0
        ? await sql`DELETE FROM cold.archives`.execute(trx)
        : await sql`
            DELETE FROM cold.archives
            WHERE NOT (id = ANY(${uniqueRetained}::uuid[]))
          `.execute(trx);

    return Number(result.numAffectedRows ?? 0n);
  });
}
