import type { Kysely } from "kysely";
import type { customscript } from "../../../shared/protocol/domain/database.ts";
import { customScriptSchema } from "../../common/domainSchemas.ts";
import { withProperty } from "../../common/fieldProjection.ts";
import { PostgresPayloadError } from "../../common/storageErrors.ts";
import { asUnknownArray } from "../../common/relationalRows.ts";
import type { JsonValue } from "../../../shared/protocol/json.ts";
import type { PostgresDatabase } from "../kysely/type.ts";
import { beginRevision, lockStorageRevision } from "./revision.ts";
import {
  assertValidIndex,
  normalizePagination,
  readSettingInTrx,
  writeSettingInTrx,
  type DbOrTrx,
} from "./settingCore.ts";

const GLOBAL_SCRIPT_SETTING_KEY = "globalscript";

function normalizeScripts(raw: unknown): customscript[] {
  const list = asUnknownArray(raw);
  if (list === null) return [];
  const scripts: customscript[] = [];
  for (const entry of list) {
    if (entry === null || typeof entry !== "object") continue;
    scripts.push(customScriptSchema.parse(entry));
  }
  return scripts;
}

/**
 * Counts global regex scripts.
 *
 * @param db - Database or transaction handle.
 * @returns Total number of global scripts.
 */
export async function countScripts(db: DbOrTrx): Promise<number> {
  const scripts = normalizeScripts(
    await readSettingInTrx(db, GLOBAL_SCRIPT_SETTING_KEY),
  );
  return scripts.length;
}

/**
 * Lists lightweight global script metadata ordered by position.
 *
 * @param db - Database or transaction handle.
 * @param options - Pagination offset and limit.
 * @returns Ordered script metadata items.
 */
export async function listScripts(
  db: DbOrTrx,
  options: { offset: number; limit: number },
): Promise<
  Array<
    Pick<customscript, "comment" | "type" | "ableFlag"> & {
      position: number;
    }
  >
> {
  const { offset, limit } = normalizePagination(options);
  if (limit === 0) return [];

  const scripts = normalizeScripts(
    await readSettingInTrx(db, GLOBAL_SCRIPT_SETTING_KEY),
  );
  return scripts.slice(offset, offset + limit).map((s, idx) => ({
    position: offset + idx,
    comment: s.comment,
    type: s.type,
    ...(s.ableFlag !== undefined ? { ableFlag: s.ableFlag } : {}),
  }));
}

/**
 * Reads a full global script by position.
 *
 * @param db - Database or transaction handle.
 * @param position - Zero-based script position.
 * @returns Full custom script record.
 */
export async function readScript(
  db: DbOrTrx,
  position: number,
): Promise<customscript> {
  const scripts = normalizeScripts(
    await readSettingInTrx(db, GLOBAL_SCRIPT_SETTING_KEY),
  );
  assertValidIndex(position, scripts.length, "script");
  return scripts[position];
}

/**
 * Partially updates a global script at the given position atomically.
 *
 * @param db - Kysely database instance.
 * @param position - Zero-based script position.
 * @param patch - Partial script fields to merge.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function updateScript(
  db: Kysely<PostgresDatabase>,
  position: number,
  patch: Partial<customscript>,
  onRevision?: (rev: number) => void,
): Promise<void> {
  if (Object.keys(patch).length === 0) return;

  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const scripts = normalizeScripts(
      await readSettingInTrx(trx, GLOBAL_SCRIPT_SETTING_KEY),
    );
    assertValidIndex(position, scripts.length, "script");

    let updated: customscript = { ...scripts[position] };
    const entries: Array<[string, JsonValue | undefined]> =
      Object.entries(patch);
    for (const [key, value] of entries) {
      if (value === undefined) {
        Reflect.deleteProperty(updated, key);
      } else {
        updated = withProperty(updated, key, value);
      }
    }
    scripts[position] = updated;

    const rev = await beginRevision(trx, "script:update");
    onRevision?.(rev);
    await writeSettingInTrx(trx, GLOBAL_SCRIPT_SETTING_KEY, scripts);
  });
}

/**
 * Inserts a global script at `position` (or appends when omitted) and returns its position.
 *
 * @param db - Kysely database instance.
 * @param value - Script record to insert.
 * @param position - Optional zero-based insertion position.
 * @param onRevision - Optional callback invoked with the new storage revision.
 * @returns Zero-based position where the script was inserted.
 */
export async function createScript(
  db: Kysely<PostgresDatabase>,
  value: customscript,
  position?: number,
  onRevision?: (rev: number) => void,
): Promise<number> {
  return db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const scripts = normalizeScripts(
      await readSettingInTrx(trx, GLOBAL_SCRIPT_SETTING_KEY),
    );
    const insertAt = position === undefined ? scripts.length : position;
    if (
      !Number.isInteger(insertAt) ||
      insertAt < 0 ||
      insertAt > scripts.length
    ) {
      throw new PostgresPayloadError(
        `Invalid script position: ${insertAt} (length ${scripts.length})`,
      );
    }
    scripts.splice(insertAt, 0, value);

    const rev = await beginRevision(trx, "script:create");
    onRevision?.(rev);
    await writeSettingInTrx(trx, GLOBAL_SCRIPT_SETTING_KEY, scripts);
    return insertAt;
  });
}

/**
 * Deletes a global script at `position` and shifts subsequent scripts.
 *
 * @param db - Kysely database instance.
 * @param position - Zero-based script position to delete.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function deleteScript(
  db: Kysely<PostgresDatabase>,
  position: number,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const scripts = normalizeScripts(
      await readSettingInTrx(trx, GLOBAL_SCRIPT_SETTING_KEY),
    );
    assertValidIndex(position, scripts.length, "script");
    scripts.splice(position, 1);

    const rev = await beginRevision(trx, "script:delete");
    onRevision?.(rev);
    await writeSettingInTrx(trx, GLOBAL_SCRIPT_SETTING_KEY, scripts);
  });
}

/**
 * Moves a global script from `position` to `to` atomically.
 *
 * @param db - Kysely database instance.
 * @param position - Current zero-based position.
 * @param to - Target zero-based position.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function moveScript(
  db: Kysely<PostgresDatabase>,
  position: number,
  to: number,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const scripts = normalizeScripts(
      await readSettingInTrx(trx, GLOBAL_SCRIPT_SETTING_KEY),
    );
    assertValidIndex(position, scripts.length, "script");
    assertValidIndex(to, scripts.length, "script target");
    if (position === to) return;

    const [moved] = scripts.splice(position, 1);
    scripts.splice(to, 0, moved);

    const rev = await beginRevision(trx, "script:move");
    onRevision?.(rev);
    await writeSettingInTrx(trx, GLOBAL_SCRIPT_SETTING_KEY, scripts);
  });
}