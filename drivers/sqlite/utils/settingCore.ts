import { sql, type Kysely, type Transaction } from "kysely";
import type {
  PromptFields,
  PromptUpdate,
} from "../../../shared/protocol/domain/prompt.ts";
import type { SettingFields } from "../../../shared/protocol/domain/setting.ts";
import {
  appendAll,
  createSettingColumnMappers,
  PROMPT_SETTING_KEYS,
} from "../kysely/commonHelpers.ts";
import { PostgresPayloadError } from "../../common/storageErrors.ts";
import { canUseText } from "../../postgres/jsonCodec.ts";
import {
  projectSettings,
  SETTING_RELATION_DEFINITIONS,
} from "../codecs/settingRelations.ts";
import { promptFieldsBase } from "../../common/projectionBases.ts";
import { parseKnownSettingKeys } from "../../common/settingKeys.ts";
import type {
  RelationDefinition,
  RelationRows,
  SettingRelationTableName,
} from "../../common/settingRelationTables.ts";
import {
  rebuildSettings,
  splitSetting,
  type SettingValueRowLike,
} from "../codecs/settingsCodec.ts";
import type { PostgresDatabase } from "../kysely/type.ts";
import {
  chunkIds,
  safeInsertBatchRows,
  toSqliteTableName,
} from "../kysely/schemaMetadata.ts";
import { sqliteNow } from "../kysely/sqlHelpers.ts";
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

/** Concrete value accepted by a persisted root setting. 저장된 루트 설정이 허용하는 구체 값. */
type SettingValue = SettingFields[keyof SettingFields];

/** Object-shaped persisted setting value. 객체 형태의 저장된 설정 값. */
type SettingObjectValue = Extract<SettingValue, object>;

/** Partial root settings map that still permits legacy unknown root keys. 레거시 미지정 루트 키도 허용하는 부분 루트 설정 맵. */
type SettingRecord = Partial<SettingFields> & {
  [key: string]: SettingValue | undefined;
};

/**
 * Validates one decoded root setting value.
 * 디코딩된 루트 설정 값 하나를 검증한다.
 *
 * @param value - Decoded value from a settings column. 설정 컬럼에서 디코딩한 값.
 * @returns The validated setting value. 검증된 설정 값.
 */
function toSettingValue(value: unknown): SettingValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "object"
  ) {
    return value;
  }
  throw new PostgresPayloadError("Setting value has an unsupported type");
}

/** Reads a string field of a runtime object, or `undefined` when absent. 런타임 객체의 문자열 필드를 읽는다(없으면 `undefined`). */
export function entryText(
  source: SettingObjectValue,
  key: string,
): string | undefined {
  for (const [entryKey, value] of Object.entries(source)) {
    if (entryKey === key) {
      return typeof value === "string" ? value : undefined;
    }
  }
  return undefined;
}

const {
  mapSettingValueToColumns,
  mapColumnsToSettingValue: scalarSettingValue,
} = createSettingColumnMappers({
  encodeBool: (value) => value,
  decodeBool: (value) => Boolean(value),
});

/**
 * Reads a single root setting value inside a database or transaction handle.
 * 데이터베이스 또는 트랜잭션 핸들에서 단일 루트 설정 값을 읽는다.
 */
export async function readSettingInTrx<K extends keyof SettingFields>(
  db: DbOrTrx,
  key: K,
): Promise<SettingFields[K] | undefined> {
  const values = await readSettingsManyInTrx(db, [key]);
  return values[key];
}

/** Scalar settings row of `system.settings`. `system.settings`의 스칼라 설정 행. */
type ScalarSettingRow = {
  key: string;
  text_val: string | null;
  num_val: number | null;
  bool_val: boolean | null;
};

/** Writes scalar rows into `result`, collecting complex keys for later. 스칼라 행을 `result`에 기록하고 복합 키를 모은다. */
function collectScalarSettings(
  settingsRows: readonly ScalarSettingRow[],
  complexKeys: string[],
): SettingRecord {
  const result: SettingRecord = {};
  for (const row of settingsRows) {
    if (
      row.text_val !== null ||
      row.num_val !== null ||
      row.bool_val !== null
    ) {
      result[row.key] = toSettingValue(scalarSettingValue(row));
    } else {
      complexKeys.push(row.key);
    }
  }
  return result;
}

/** Loads value trees of collected complex keys into `result`. 수집된 복합 키의 값 트리를 `result`에 로드한다. */
async function loadComplexSettings(
  db: DbOrTrx,
  complexKeys: readonly string[],
  initial: SettingRecord,
): Promise<SettingRecord> {
  const valueRows: SettingValueRowLike[] = [];
  for (const chunk of chunkIds(complexKeys, "sqlite")) {
    const part = await db
      .selectFrom("system.setting_values")
      .selectAll()
      .where("setting_key", "in", chunk)
      .orderBy("setting_key", "asc")
      .orderBy("node_id", "asc")
      .execute();
    appendAll(valueRows, part);
  }

  const result = initial;
  const valueKeys = new Set(valueRows.map((r) => r.setting_key));
  const keysWithValues = complexKeys.filter((k) => valueKeys.has(k));
  if (keysWithValues.length > 0) {
    const rebuilt = rebuildSettings(
      keysWithValues.map((key) => ({ key })),
      valueRows,
    );
    for (const k of keysWithValues) {
      result[k] = rebuilt[k];
    }
  }
  for (const k of complexKeys) {
    if (!Object.hasOwn(result, k)) {
      result[k] = null;
    }
  }
  return result;
}

/**
 * Batch-reads requested root settings; absent keys are omitted.
 * 요청된 루트 설정을 일괄 조회하며 없는 키는 제외한다.
 */
export async function readSettingsManyInTrx<K extends keyof SettingFields>(
  db: DbOrTrx,
  keys: readonly K[],
): Promise<Partial<Pick<SettingFields, K>>> {
  const uniqueKeys = [...new Set(keys)];
  if (uniqueKeys.length === 0) {
    return {};
  }

  const settingsRows: ScalarSettingRow[] = [];
  for (const chunk of chunkIds(uniqueKeys, "sqlite")) {
    const part = await db
      .selectFrom("system.settings")
      .select(["key", "text_val", "num_val", "bool_val"])
      .where("key", "in", chunk)
      .orderBy("key", "asc")
      .execute();
    appendAll(settingsRows, part);
  }

  if (settingsRows.length === 0) {
    return {};
  }

  const complexKeys: string[] = [];
  const result = collectScalarSettings(settingsRows, complexKeys);

  if (complexKeys.length > 0) {
    return loadComplexSettings(db, complexKeys, result);
  }

  return result;
}

/** Writes the non-scalar value tree of a setting key in batches. 설정 키의 비스칼라 값 트리를 배치로 기록한다. */
async function writeSettingValues(
  trx: Transaction<PostgresDatabase>,
  key: string,
  value: SettingValue | undefined,
): Promise<void> {
  const splitRows = splitSetting(key, value).values;
  const batchSize = safeInsertBatchRows("sqlite", 11);
  for (let i = 0; i < splitRows.length; i += batchSize) {
    const chunk = splitRows.slice(i, i + batchSize);
    await trx.insertInto("system.setting_values").values(chunk).execute();
  }
}

/**
 * Coerces a projected relation column value into a SQLite bind parameter.
 * 투영된 관계 컬럼 값을 SQLite 바인드 파라미터로 변환한다.
 *
 * @param value - Raw column value from the relation projector. 관계 투영기가 만든 원시 컬럼 값.
 * @returns SQLite-compatible primitive or `null`. SQLite 호환 기본 값 또는 `null`.
 */
function toSqliteRelationBindValue(
  value: string | number | boolean | object | null | undefined,
): string | number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number" || typeof value === "string") return value;
  return JSON.stringify(value);
}

/** Inserts projected rows of a relation table in bounded batches. 관계 테이블의 투영 행을 배치로 삽입한다. */
async function insertProjectedRelationRows<T extends SettingRelationTableName>(
  trx: Transaction<PostgresDatabase>,
  def: RelationDefinition<T>,
  rows: readonly RelationRows[T][number][],
): Promise<void> {
  if (rows.length === 0) return;
  const tableRef = sql.raw(`"${toSqliteTableName(def.table)}"`);
  const colList = sql.raw(def.columns.map((c) => `"${c}"`).join(", "));
  const batchSize = safeInsertBatchRows("sqlite", def.columns.length);
  for (let start = 0; start < rows.length; start += batchSize) {
    const batch = rows.slice(start, start + batchSize);
    const valueTuples = batch.map(
      (row) =>
        sql`(${sql.join(
          def.columns.map((col) => {
            const value = row[col];
            return sql`${toSqliteRelationBindValue(value)}`;
          }),
          sql`, `,
        )})`,
    );
    await sql`
      INSERT INTO ${tableRef} (${colList})
      VALUES ${sql.join(valueTuples, sql`, `)}
    `.execute(trx);
  }
}

/** Deletes and rewrites relational projections of a setting key. 설정 키의 관계 투영을 삭제 후 다시 기록한다. */
async function writeSettingRelations(
  trx: Transaction<PostgresDatabase>,
  key: string,
  value: SettingValue | undefined,
): Promise<void> {
  const matchingDefs = SETTING_RELATION_DEFINITIONS.filter((d) =>
    d.settingKeys.includes(key),
  );
  if (matchingDefs.length === 0) return;

  const projected = projectSettings([{ key, value }]);
  for (let i = matchingDefs.length - 1; i >= 0; i--) {
    const def = matchingDefs[i];
    const tableRef = sql.raw(`"${toSqliteTableName(def.table)}"`);
    await sql`DELETE FROM ${tableRef} WHERE setting_key = ${key}`.execute(trx);
  }
  for (const def of matchingDefs) {
    await insertProjectedRelationRows(trx, def, projected[def.table]);
  }
}

/**
 * Writes a single root setting value and updates its value tree and relational projections.
 * 단일 루트 설정 값을 기록하고 값 트리와 관계 투영을 갱신한다.
 */
export async function writeSettingInTrx(
  trx: Transaction<PostgresDatabase>,
  key: string,
  value: SettingValue | undefined,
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
      updated_at: sqliteNow(),
    })
    .onConflict((oc) =>
      oc.column("key").doUpdateSet({
        text_val: mapped.text_val,
        num_val: mapped.num_val,
        bool_val: boolVal,
        updated_at: sqliteNow(),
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
 * 단일 루트 설정 키를 삭제한다(값 트리와 관계 투영 연쇄 삭제).
 */
export async function deleteSettingInTrx(
  trx: Transaction<PostgresDatabase>,
  key: string,
): Promise<void> {
  await trx.deleteFrom("system.settings").where("key", "=", key).execute();
}

/**
 * Lists all persisted root setting keys ordered lexically.
 * 저장된 모든 루트 설정 키를 사전순으로 조회한다.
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
 * 리비전 추적과 함께 단일 설정을 원자적으로 저장한다.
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
 * 리비전 추적과 함께 단일 설정을 원자적으로 삭제한다.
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
 * Reads prompt-related root settings as `PromptFields`.
 * 프롬프트 관련 루트 설정을 `PromptFields`로 읽는다.
 */
export async function readPromptSettings(
  db: DbOrTrx,
): Promise<PromptFields> {
  const values = await readSettingsManyInTrx(db, PROMPT_SETTING_KEYS);
  const empty = promptFieldsBase();
  for (const key of Object.keys(empty)) {
    Reflect.deleteProperty(empty, key);
  }
  return { ...empty, ...values };
}

/**
 * Updates prompt-related root settings atomically.
 * 프롬프트 관련 루트 설정을 원자적으로 수정한다.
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