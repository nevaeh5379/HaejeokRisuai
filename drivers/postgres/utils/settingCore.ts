import { sql, type Kysely, type Transaction } from "kysely";
import type {
  PromptFields,
  PromptUpdate,
} from "../../../shared/protocol/domain/prompt.ts";
import type { SettingFields } from "../../../shared/protocol/domain/setting.ts";
import {
  createSettingColumnMappers,
  PROMPT_SETTING_KEYS,
} from "../../common/sqlStorageCommon.ts";
import { PostgresPayloadError } from "../../common/storageErrors.ts";
import { canUseText } from "../jsonCodec.ts";
import {
  projectSettings,
  SETTING_RELATION_DEFINITIONS,
} from "../settingRelations.ts";
import { jsonValueSchema } from "../../common/domainSchemas.ts";
import {
  emptyTypedObject,
  withProperty,
} from "../../common/fieldProjection.ts";
import { promptFieldsBase } from "../../common/projectionBases.ts";
import { parseKnownSettingKeys } from "../../common/settingKeys.ts";
import {
  rebuildSettings,
  splitSetting,
} from "../settingsCodec.ts";
import type { JsonObject } from "../../../shared/protocol/json.ts";
import { objectProperty } from "../../../shared/protocol/objectProperty.ts";
import type { PostgresDatabase } from "../type.ts";
import { beginRevision, lockStorageRevision } from "./revision.ts";

export type DbOrTrx = Kysely<PostgresDatabase> | Transaction<PostgresDatabase>;

export function normalizePagination(options: { offset: number; limit: number }): {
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

export function quoteTable(name: string): string {
  return name
    .split(".")
    .map((part) => `"${part}"`)
    .join(".");
}

export function assertValidIndex(
  position: number,
  length: number,
  label: string,
): void {
  if (!Number.isInteger(position) || position < 0 || position >= length) {
    throw new PostgresPayloadError(
      `Invalid ${label} position: ${position} (length ${length})`,
    );
  }
}

/** Reads one string field of a runtime object, undefined when absent. */
export function entryText(
  source: object,
  key: string,
): string | undefined {
  const value = objectProperty(source, key);
  return typeof value === "string" ? value : undefined;
}

const {
  mapSettingValueToColumns,
  mapColumnsToSettingValue: scalarSettingValue,
} = createSettingColumnMappers({
  encodeBool: (value) => value,
  decodeBool: (value) => Boolean(value),
});

/** One relation table declaration of the settings codec. */
type RelationDef = (typeof SETTING_RELATION_DEFINITIONS)[number];

/**
 * Reads a single root setting value inside a database or transaction handle.
 *
 * @param db - Database or transaction handle.
 * @param key - Root setting key.
 * @returns Stored value, or `undefined` if the key does not exist.
 */
export async function readSettingInTrx<K extends keyof SettingFields>(
  db: DbOrTrx,
  key: K,
): Promise<SettingFields[K] | undefined> {
  const values = await readSettingsManyInTrx(db, [key]);
  return values[key];
}

/** Scalar settings row of the `system.settings` table. */
type ScalarSettingRow = {
  key: string;
  text_val: string | null;
  num_val: number | null;
  bool_val: boolean | null;
};

/** Writes scalar rows into `result`, collecting complex keys for later. */
function collectScalarSettings(
  result: JsonObject,
  settingsRows: readonly ScalarSettingRow[],
  complexKeys: string[],
): void {
  for (const row of settingsRows) {
    if (
      row.text_val !== null ||
      row.num_val !== null ||
      row.bool_val !== null
    ) {
      result[row.key] = jsonValueSchema.parse(scalarSettingValue(row));
    } else {
      complexKeys.push(row.key);
    }
  }
}

/** Loads the value trees of the collected complex keys into `result`. */
async function loadComplexSettings(
  db: DbOrTrx,
  complexKeys: readonly string[],
  result: JsonObject,
): Promise<void> {
  const valueRows = await db
    .selectFrom("system.setting_values")
    .selectAll()
    .where("setting_key", "in", complexKeys)
    .orderBy("setting_key", "asc")
    .orderBy("node_id", "asc")
    .execute();

  const valueKeys = new Set(valueRows.map((r) => r.setting_key));
  const keysWithValues = complexKeys.filter((k) => valueKeys.has(k));
  if (keysWithValues.length > 0) {
    const rebuilt = rebuildSettings(
      keysWithValues.map((key) => ({ key })),
      valueRows,
    );
    for (const k of keysWithValues) {
      result[String(k)] = rebuilt[k];
    }
  }
  for (const k of complexKeys) {
    if (!(String(k) in result)) {
      result[String(k)] = null;
    }
  }
}

/**
 * Copies found settings into the typed partial result shape.
 * 발견된 설정을 타입이 지정된 부분 결과 형태로 복사합니다.
 *
 * @param values - Decoded settings keyed by name. 이름별로 디코딩된 설정입니다.
 * @returns A partial settings object carrying only found keys. 발견된 키만 담은 부분 설정 객체입니다.
 */
function toPartialSettings<K extends keyof SettingFields>(
  values: JsonObject,
): Partial<Pick<SettingFields, K>> {
  let result: Partial<Pick<SettingFields, K>> = {};
  for (const [key, value] of Object.entries(values)) {
    result = withProperty(result, key, value);
  }
  return result;
}

/**
 * Batch-reads requested root settings; absent keys are omitted from the returned record.
 *
 * @param db - Database or transaction handle.
 * @param keys - Setting keys to read.
 * @returns Partial record of found setting keys to their decoded values.
 */
export async function readSettingsManyInTrx<K extends keyof SettingFields>(
  db: DbOrTrx,
  keys: readonly K[],
): Promise<Partial<Pick<SettingFields, K>>> {
  const result: JsonObject = {};
  const uniqueKeys = [...new Set(keys)];
  if (uniqueKeys.length === 0) {
    return toPartialSettings<K>(result);
  }

  const settingsRows = await db
    .selectFrom("system.settings")
    .select(["key", "text_val", "num_val", "bool_val"])
    .where("key", "in", uniqueKeys)
    .orderBy("key", "asc")
    .execute();

  if (settingsRows.length === 0) {
    return toPartialSettings<K>(result);
  }

  const complexKeys: string[] = [];
  collectScalarSettings(result, settingsRows, complexKeys);

  if (complexKeys.length > 0) {
    await loadComplexSettings(db, complexKeys, result);
  }

  return toPartialSettings<K>(result);
}

/** Writes the non-scalar value tree of one setting key in batches. */
async function writeSettingValues(
  trx: Transaction<PostgresDatabase>,
  key: string,
  value: unknown,
): Promise<void> {
  const splitRows = splitSetting(key, value).values;
  const batchSize = 500;
  for (let i = 0; i < splitRows.length; i += batchSize) {
    const chunk = splitRows.slice(i, i + batchSize);
    await trx.insertInto("system.setting_values").values(chunk).execute();
  }
}

/** Inserts the projected rows of one relation table in bounded batches. */
async function insertProjectedRelationRows(
  trx: Transaction<PostgresDatabase>,
  def: RelationDef,
  rows: JsonObject[],
): Promise<void> {
  if (rows.length === 0) return;
  const colList = sql.raw(def.columns.map((c) => `"${c}"`).join(", "));
  const batchSize = Math.max(1, Math.floor(10000 / def.columns.length));
  for (let start = 0; start < rows.length; start += batchSize) {
    const batch = rows.slice(start, start + batchSize);
    const valueTuples = batch.map(
      (row) =>
        sql`(${sql.join(
          def.columns.map(
            (col, idx) => sql`${row[col] ?? null}::${sql.raw(def.types[idx])}`,
          ),
          sql`, `,
        )})`,
    );
    await sql`
      INSERT INTO ${sql.raw(quoteTable(def.table))} (${colList})
      VALUES ${sql.join(valueTuples, sql`, `)}
    `.execute(trx);
  }
}

/** Deletes and rewrites the relational projections of one setting key. */
async function writeSettingRelations(
  trx: Transaction<PostgresDatabase>,
  key: string,
  value: unknown,
): Promise<void> {
  const matchingDefs = SETTING_RELATION_DEFINITIONS.filter((d) =>
    d.settingKeys.includes(key),
  );
  if (matchingDefs.length === 0) return;

  const projected = projectSettings([{ key, value }]);
  for (let i = matchingDefs.length - 1; i >= 0; i--) {
    const def = matchingDefs[i];
    await sql`DELETE FROM ${sql.raw(quoteTable(def.table))} WHERE setting_key = ${key}`.execute(
      trx,
    );
  }
  for (const def of matchingDefs) {
    await insertProjectedRelationRows(trx, def, projected[def.table] ?? []);
  }
}

/**
 * Writes a single root setting value and updates its value tree and relational projections.
 *
 * @param trx - Active database transaction.
 * @param key - Root setting key.
 * @param value - Value to persist, or `undefined` to delete the key.
 */
export async function writeSettingInTrx(
  trx: Transaction<PostgresDatabase>,
  key: string,
  value: unknown,
): Promise<void> {
  if (value === undefined) {
    await deleteSettingInTrx(trx, key);
    return;
  }

  const mapped =
    typeof value === "string" && !canUseText(value)
      ? { text_val: null, num_val: null, bool_val: null }
      : mapSettingValueToColumns(value);
  const boolVal =
    typeof mapped.bool_val === "boolean" ? mapped.bool_val : null;
  const isScalar =
    mapped.text_val !== null || mapped.num_val !== null || boolVal !== null;

  await trx
    .insertInto("system.settings")
    .values({
      key,
      text_val: mapped.text_val,
      num_val: mapped.num_val,
      bool_val: boolVal,
      updated_at: sql`now()`,
    })
    .onConflict((oc) =>
      oc.column("key").doUpdateSet({
        text_val: mapped.text_val,
        num_val: mapped.num_val,
        bool_val: boolVal,
        updated_at: sql`now()`,
      }),
    )
    .execute();

  await trx
    .deleteFrom("system.setting_values")
    .where("setting_key", "=", key)
    .execute();

  if (!isScalar) {
    await writeSettingValues(trx, key, value);
  }

  await writeSettingRelations(trx, key, value);
}

/**
 * Deletes a single root setting key (cascading value trees and relational projections).
 *
 * @param trx - Active database transaction.
 * @param key - Root setting key to delete.
 */
export async function deleteSettingInTrx(
  trx: Transaction<PostgresDatabase>,
  key: string,
): Promise<void> {
  await trx.deleteFrom("system.settings").where("key", "=", key).execute();
}

/**
 * Lists all persisted root setting keys ordered lexically.
 *
 * @param db - Database or transaction handle.
 * @returns Lexically ordered setting keys.
 */
export async function listSettingKeys(
  db: DbOrTrx,
): Promise<Array<keyof SettingFields>> {
  const rows = await db
    .selectFrom("system.settings")
    .select("key")
    .orderBy("key", "asc")
    .execute();
  return parseKnownSettingKeys(rows.map((r) => r.key));
}

/**
 * Persists a single setting atomically with revision tracking.
 *
 * @param db - Kysely database instance.
 * @param key - Root setting key.
 * @param value - Value to persist.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function setSetting<K extends keyof SettingFields>(
  db: Kysely<PostgresDatabase>,
  key: K,
  value: SettingFields[K],
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const rev = await beginRevision(trx, "setting:set");
    onRevision?.(rev);
    await writeSettingInTrx(trx, key, value);
  });
}

/**
 * Deletes a single setting atomically with revision tracking.
 *
 * @param db - Kysely database instance.
 * @param key - Root setting key to delete.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function deleteSetting<K extends keyof SettingFields>(
  db: Kysely<PostgresDatabase>,
  key: K,
  onRevision?: (rev: number) => void,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const rev = await beginRevision(trx, "setting:delete");
    onRevision?.(rev);
    await deleteSettingInTrx(trx, key);
  });
}

/**
 * Reads prompt-related root settings as a typed `PromptFields` object.
 *
 * @param db - Database or transaction handle.
 * @returns Current prompt settings.
 */
export async function readPromptSettings(
  db: DbOrTrx,
): Promise<PromptFields> {
  const values = await readSettingsManyInTrx(db, PROMPT_SETTING_KEYS);
  let result = emptyTypedObject(promptFieldsBase());
  for (const key of PROMPT_SETTING_KEYS) {
    if (values[key] !== undefined) {
      result = withProperty(result, key, values[key]);
    }
  }
  return result;
}

/**
 * Updates prompt-related root settings atomically.
 *
 * @param db - Kysely database instance.
 * @param patch - Partial prompt settings to update.
 * @param onRevision - Optional callback invoked with the new storage revision.
 */
export async function updatePromptSettings(
  db: Kysely<PostgresDatabase>,
  patch: PromptUpdate,
  onRevision?: (rev: number) => void,
): Promise<void> {
  const keys: Array<keyof PromptFields> = [];
  for (const key of PROMPT_SETTING_KEYS) {
    if (Object.hasOwn(patch, key) && patch[key] !== undefined) {
      keys.push(key);
    }
  }
  if (keys.length === 0) return;

  await db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const rev = await beginRevision(trx, "prompt:update");
    onRevision?.(rev);
    for (const key of keys) {
      await writeSettingInTrx(trx, key, patch[key]);
    }
  });
}