import type { Kysely } from "kysely";
import { z } from "zod";
import type { loreBook } from "../../../shared/protocol/domain/database.ts";
import type {
  LorebookFields,
  LorebookUpdate,
} from "../../../shared/protocol/domain/lorebook.ts";
import type { SettingFields } from "../../../shared/protocol/domain/setting.ts";
import { loreBookSchema } from "../../common/domainSchemas.ts";
import { PostgresPayloadError } from "../../common/storageErrors.ts";
import type { PostgresDatabase } from "../kysely/type.ts";
import { beginRevision, lockStorageRevision } from "./revision.ts";
import {
  assertValidIndex,
  normalizePagination,
  readSettingInTrx,
  writeSettingInTrx,
  type DbOrTrx,
} from "./settingCore.ts";

const LOREBOOK_SETTING_KEY = "loreBook";

const rawGlobalLorebookSchema = z.strictObject({
  name: z.string().optional(),
  data: z.array(loreBookSchema).optional(),
});

/** One stored global lorebook header and its entries. */
interface StoredGlobalLorebook {
  name: string;
  data: loreBook[];
}

/**
 * Normalizes persisted global lorebook entries from the `loreBook` setting array.
 * `loreBook` 설정 배열에서 저장된 전역 로어북 항목을 정규화한다.
 *
 * @param raw - Stored `loreBook` setting value. 저장된 `loreBook` 설정 값.
 * @returns Normalized global lorebooks. 정규화된 전역 로어북 목록.
 */
function normalizeGlobalLorebooks(
  raw: SettingFields["loreBook"] | undefined,
): StoredGlobalLorebook[] {
  if (!Array.isArray(raw)) return [];
  const books: StoredGlobalLorebook[] = [];
  for (const entry of raw) {
    const parsed = rawGlobalLorebookSchema.safeParse(entry);
    if (!parsed.success) continue;
    books.push({
      name: parsed.data.name ?? "",
      data: parsed.data.data ?? [],
    });
  }
  return books;
}

/**
 * Counts global lorebooks.
 *
 * @param db - Database or transaction handle.
 * @returns Total number of global lorebooks.
 */
export async function countLorebooks(db: DbOrTrx): Promise<number> {
  const books = normalizeGlobalLorebooks(
    await readSettingInTrx(db, LOREBOOK_SETTING_KEY),
  );
  return books.length;
}

/**
 * Lists lightweight global lorebook headers (position and name only).
 *
 * @param db - Database or transaction handle.
 * @param options - Pagination offset and limit.
 * @returns Ordered lorebook headers.
 */
export async function listLorebooks(
  db: DbOrTrx,
  options: { offset: number; limit: number },
): Promise<Array<Pick<LorebookFields, "position" | "name">>> {
  const { offset, limit } = normalizePagination(options);
  if (limit === 0) return [];

  const rows = await db
    .selectFrom("system.global_lorebooks")
    .select(["position", "name"])
    .orderBy("position", "asc")
    .offset(offset)
    .limit(limit)
    .execute();

  if (rows.length > 0) {
    return rows.map((r) => ({
      position: Number(r.position),
      name: r.name ?? "",
    }));
  }

  const books = normalizeGlobalLorebooks(
    await readSettingInTrx(db, LOREBOOK_SETTING_KEY),
  );
  return books.slice(offset, offset + limit).map((b, idx) => ({
    position: offset + idx,
    name: b.name,
  }));
}

/**
 * Reads a global lorebook and its entries at the given position.
 *
 * @param db - Database or transaction handle.
 * @param position - Zero-based lorebook position.
 * @returns Full lorebook record including entries.
 */
export async function readLorebook(
  db: DbOrTrx,
  position: number,
): Promise<LorebookFields> {
  const books = normalizeGlobalLorebooks(
    await readSettingInTrx(db, LOREBOOK_SETTING_KEY),
  );
  assertValidIndex(position, books.length, "lorebook");
  const book = books[position];
  return {
    position,
    name: book.name,
    data: book.data,
  };
}

/**
 * Partially updates a global lorebook at the given position atomically.
 *
 * @param db - Kysely database instance.
 * @param position - Zero-based lorebook position.
 * @param patch - Partial lorebook fields to update.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function updateLorebook(
  db: Kysely<PostgresDatabase>,
  position: number,
  patch: LorebookUpdate,
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (Object.keys(patch).length === 0) return;

  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const books = normalizeGlobalLorebooks(
      await readSettingInTrx(trx, LOREBOOK_SETTING_KEY),
    );
    assertValidIndex(position, books.length, "lorebook");

    const current = books[position];
    books[position] = {
      name: patch.name !== undefined ? patch.name : current.name,
      data: patch.data !== undefined ? patch.data : current.data,
    };

    const rev = await beginRevision(trx, "lorebook:update");
    onRevision?.(rev);
    await writeSettingInTrx(trx, LOREBOOK_SETTING_KEY, books);
  });
}

/**
 * Appends a new empty global lorebook and returns its position.
 *
 * @param db - Kysely database instance.
 * @param name - Display name of the new lorebook.
 * @param onRevision - Optional callback invoked with the new storage revision.
 * @returns Zero-based position of the newly created lorebook.
 */
export async function createLorebook(
  db: Kysely<PostgresDatabase>,
  name: string,
  onRevision?: (rev: number) => void,
): Promise<number> {
  if (typeof name !== "string") {
    throw new PostgresPayloadError("Lorebook name must be a string");
  }

  return db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const books = normalizeGlobalLorebooks(
      await readSettingInTrx(trx, LOREBOOK_SETTING_KEY),
    );
    const position = books.length;
    books.push({ name, data: [] });

    const rev = await beginRevision(trx, "lorebook:create");
    onRevision?.(rev);
    await writeSettingInTrx(trx, LOREBOOK_SETTING_KEY, books);
    return position;
  });
}

/**
 * Deletes a global lorebook at the given position and shifts subsequent books.
 *
 * @param db - Kysely database instance.
 * @param position - Zero-based lorebook position to delete.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function deleteLorebook(
  db: Kysely<PostgresDatabase>,
  position: number,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const books = normalizeGlobalLorebooks(
      await readSettingInTrx(trx, LOREBOOK_SETTING_KEY),
    );
    assertValidIndex(position, books.length, "lorebook");
    books.splice(position, 1);

    const rev = await beginRevision(trx, "lorebook:delete");
    onRevision?.(rev);
    await writeSettingInTrx(trx, LOREBOOK_SETTING_KEY, books);
  });
}

/**
 * Moves a global lorebook from `position` to `to` atomically.
 *
 * @param db - Kysely database instance.
 * @param position - Current zero-based position.
 * @param to - Target zero-based position.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function moveLorebook(
  db: Kysely<PostgresDatabase>,
  position: number,
  to: number,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const books = normalizeGlobalLorebooks(
      await readSettingInTrx(trx, LOREBOOK_SETTING_KEY),
    );
    assertValidIndex(position, books.length, "lorebook");
    assertValidIndex(to, books.length, "lorebook target");
    if (position === to) return;

    const [moved] = books.splice(position, 1);
    books.splice(to, 0, moved);

    const rev = await beginRevision(trx, "lorebook:move");
    onRevision?.(rev);
    await writeSettingInTrx(trx, LOREBOOK_SETTING_KEY, books);
  });
}