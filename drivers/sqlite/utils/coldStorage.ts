import type { StorageEntry } from "../../../shared/protocol/domain/storageWrites.ts";
//TODO Files requiring code review

import { type Kysely, type Transaction } from "kysely";
import {
  buildColdMessageRows,
  normalizeColdKey,
  normalizeColdKeyList,
  normalizeColdPagination,
  parseColdChatMirror,
} from "../../common/utils/coldStorage.ts";
import { decodeJsonValue, encodeJsonValue } from "../../postgres/jsonCodec.ts";
import type { PostgresDatabase } from "../kysely/type.ts";
import { chunkIds, safeInsertBatchRows } from "../kysely/schemaMetadata.ts";
import { sqliteNow } from "../kysely/sqlHelpers.ts";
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
): Promise<string | null> {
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
    const decoded = decodeJsonValue(legacyAttr.value);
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
