import type { StorageEntry } from "../../../shared/protocol/domain/storageWrites.ts";
//TODO Files requiring code review

import { sql, type Kysely, type Transaction } from "kysely";
import {
  buildColdMessageRows,
  normalizeColdKey,
  normalizeColdKeyList,
  normalizeColdPagination,
  parseColdChatMirror,
  type ColdMessagePayload,
} from "../../common/utils/coldStorage.ts";
import { decodeJsonValue, encodeJsonValue } from "../jsonCodec.ts";
import type { PostgresDatabase } from "../type.ts";
import { beginAuditRevision } from "./revision.ts";

type DbOrTrx = Kysely<PostgresDatabase> | Transaction<PostgresDatabase>;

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
  const { offset, limit } = normalizeColdPagination(options);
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
): Promise<string | null> {
  const normalizedKey = normalizeColdKey(key);

  const archive = await sql<{ id: string; kind: string }>`
    SELECT id::text AS id, kind
    FROM cold.archives
    WHERE id = ${normalizedKey}::uuid
  `.execute(db);

  if (archive.rows.length === 0) return null;

  const legacyAttr = await sql<{ value: string | object | number | boolean | null }>`
    SELECT value
    FROM cold.archive_attributes
    WHERE archive_id = ${normalizedKey}::uuid AND key = 'legacy'
  `.execute(db);

  if (legacyAttr.rows.length > 0) {
    const decoded = decodeJsonValue(legacyAttr.rows[0].value);
    return typeof decoded === "string" ? decoded : JSON.stringify(decoded);
  }

  return null;
}

/**
 * Upserts a cold storage archive string payload by UUID key with audit revision tracking.
 * 감사 리비전 추적과 함께 UUID 키로 콜드 스토리지 아카이브 문자열 페이로드를 업서트한다.
 *
 * @param db - Kysely database instance. Kysely 데이터베이스 인스턴스.
 * @param entries - Archive keys and payloads. 아카이브 키와 페이로드 목록.
 */
export async function setColdStorageItems(
  db: Kysely<PostgresDatabase>,
  entries: readonly StorageEntry[],
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await beginAuditRevision(trx, {
      storageRevision: null,
      databaseInitialized: null,
      scope: "cold-storage",
      action: "coldStorage:set",
      restoredFrom: null,
    });
    for (const { key, value } of entries) {
      const normalizedKey = normalizeColdKey(key);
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
    }
  });
}

/** Mirrors the optional embedded chat of one cold archive payload. */
async function mirrorColdChats(
  trx: Transaction<PostgresDatabase>,
  archiveId: string,
  value: string,
): Promise<void> {
  const mirror = parseColdChatMirror(value);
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
  message: ColdMessagePayload,
): Promise<void> {
  const { message: msg, generation: gen } = buildColdMessageRows(
    archiveId,
    position,
    message,
  );
  await sql`
    INSERT INTO cold.messages (
      archive_id, chat_position, position, original_message_id,
      role, content_text, content_binary, saying_character_id,
      sent_time, sender_name, other_user, disabled_scope, is_comment
    ) VALUES (
      ${archiveId}::uuid, 0, ${position}, ${msg.original_message_id},
      ${msg.role}, ${msg.content_text}, ${msg.content_binary},
      ${msg.saying_character_id}, ${msg.sent_time}, ${msg.sender_name},
      ${msg.other_user}, ${msg.disabled_scope}, ${msg.is_comment}
    )
  `.execute(trx);

  if (gen) {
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
