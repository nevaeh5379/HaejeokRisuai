import type { Insertable, Transaction } from "kysely";
import type { SqlRow } from "../../common/sqlDialect.ts";
import { canUseText, encodeJsonValue } from "../../postgres/jsonCodec.ts";
import { splitSetting } from "../codecs/settingsCodec.ts";
import { safeInsertBatchRows } from "../kysely/schemaMetadata.ts";
import { sqliteNow } from "../kysely/sqlHelpers.ts";
import type { SqliteDatabase } from "../kysely/type.ts";
import { sqliteV1MessageGenerationInfoSchema } from "../migration/legacyV1RecordSchemas.ts";

/**
 * Optional generation metadata columns mapped into `generationInfo`.
 * `generationInfo`로 매핑할 선택적 생성 메타데이터 컬럼.
 */
export interface GenerationInfoOverrides {
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
}

const MAX_INSERT_CHUNK_BYTES = 128 * 1024;

/**
 * Estimates serialized byte size of one row object without allocating JSON strings.
 * JSON 문자열을 할당하지 않고 단일 행 객체의 직렬화 바이트 크기를 추정한다.
 *
 * @param row - Row object to measure. 크기를 추정할 행 객체.
 * @returns Approximate byte size. 대략적인 바이트 크기.
 */
function estimateInsertRowBytes(row: object): number {
  let bytes = 32;
  for (const value of Object.values(row)) {
    if (typeof value === "string") {
      bytes += value.length * 2;
    } else if (value instanceof Uint8Array) {
      bytes += value.byteLength * 2;
    } else {
      bytes += 16;
    }
  }
  return bytes;
}

/**
 * Inserts rows into a Kysely table in chunks honoring both SQLite's bind-variable
 * limit and a bounded payload byte budget so large rows are never combined into
 * one oversized multi-row `INSERT`.
 * SQLite 바인드 변수 제한과 페이로드 바이트 상한을 모두 지키는 청크 단위로 Kysely
 * 테이블에 행을 삽입하여 대형 행이 하나의 초대형 다중 `INSERT`로 묶이지 않도록 한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param table - Qualified target table name. 정규화된 대상 테이블 이름.
 * @param rows - Rows to insert. 삽입할 행 목록.
 */
export async function insertChunked<TB extends keyof SqliteDatabase>(
  trx: Transaction<SqliteDatabase>,
  table: TB,
  rows: readonly Insertable<SqliteDatabase[TB]>[],
): Promise<void> {
  if (rows.length === 0) return;
  const columnCount = Math.max(1, Object.keys(rows.at(0) ?? {}).length);
  const maxRows = safeInsertBatchRows("sqlite", columnCount);

  let batch: Insertable<SqliteDatabase[TB]>[] = [];
  let batchBytes = 0;

  for (const row of rows) {
    const rowBytes = estimateInsertRowBytes(row);
    const exceedsCount = batch.length >= maxRows;
    const exceedsBytes =
      batch.length > 0 && batchBytes + rowBytes > MAX_INSERT_CHUNK_BYTES;
    if (exceedsCount || exceedsBytes) {
      await trx.insertInto(table).values(batch).execute();
      batch = [];
      batchBytes = 0;
    }
    batch.push(row);
    batchBytes += rowBytes;
  }

  if (batch.length > 0) {
    await trx.insertInto(table).values(batch).execute();
  }
}

/**
 * Safely parses JSON text, returning `null` if invalid.
 * JSON 텍스트를 안전하게 파싱하고 유효하지 않으면 `null`을 반환한다.
 *
 * @param raw - Raw JSON text. 원시 JSON 텍스트.
 * @returns Parsed value or `null`. 파싱된 값 또는 `null`.
 */
export function parseJsonText(raw: string): unknown {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed ?? null;
  } catch {
    return null;
  }
}

/**
 * Reads an own property from an opaque SQL row or decoded document without
 * assuming a statically known key set.
 * 정적으로 알려진 키 집합을 가정하지 않고 불투명한 SQL 행 또는 디코딩된 문서에서
 * 자체 속성 하나를 읽는다.
 *
 * @param row - Opaque row or document object. 불투명한 행 또는 문서 객체.
 * @param key - Property name to read. 읽을 속성 이름.
 * @returns The property value, or `undefined` when absent. 속성 값 또는 없으면 `undefined`.
 */
export function readSqlRowProperty(row: SqlRow, key: string): unknown {
  for (const [entryKey, value] of Object.entries(row)) {
    if (entryKey === key) return value;
  }
  return undefined;
}

/**
 * Encodes a stored JSON string with `encodeJsonValue` while tolerating malformed legacy text.
 * 손상된 레거시 텍스트를 허용하면서 저장된 JSON 문자열을 `encodeJsonValue`로 재인코딩한다.
 *
 * @param raw - Raw JSON text. 원시 JSON 텍스트.
 * @returns Normalized JSON string safe for `relational-schema-v3`. `relational-schema-v3`에 안전한 정규화 JSON 문자열.
 */
export function normalizeJsonText(raw: string): string {
  try {
    const parsed: unknown = JSON.parse(raw);
    return JSON.stringify(encodeJsonValue(parsed));
  } catch {
    return raw;
  }
}

/**
 * Writes one setting into `system.settings` and, when non-scalar or non-UTF8-safe,
 * into `system.setting_values`.
 * 설정 하나를 `system.settings`에 기록하고, 비스칼라 또는 UTF-8 비안전 문자열은 `system.setting_values`에도 기록한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param key - Setting key. 설정 키.
 * @param value - Decoded setting value. 디코딩된 설정 값.
 */
export async function writeSettingRow(
  trx: Transaction<SqliteDatabase>,
  key: string,
  value: unknown,
): Promise<void> {
  if (value === undefined) return;
  const textVal = typeof value === "string" && canUseText(value) ? value : null;
  const numVal =
    typeof value === "number" && Number.isFinite(value) ? value : null;
  const boolVal = typeof value === "boolean" ? value : null;
  const isScalar = textVal !== null || numVal !== null || boolVal !== null;

  await trx
    .insertInto("system.settings")
    .values({
      key,
      text_val: textVal,
      num_val: numVal,
      bool_val: boolVal,
      updated_at: sqliteNow(),
    })
    .onConflict((oc) =>
      oc.column("key").doUpdateSet({
        text_val: textVal,
        num_val: numVal,
        bool_val: boolVal,
        updated_at: sqliteNow(),
      }),
    )
    .execute();

  if (isScalar) return;
  await insertChunked(
    trx,
    "system.setting_values",
    splitSetting(key, value).values,
  );
}

/**
 * Returns a shallow copy of `merged` with core generation metadata columns
 * merged into `generationInfo` when at least one column is non-null.
 * 핵심 생성 메타데이터 컬럼 중 하나 이상이 null이 아닐 때 `generationInfo`에 병합한
 * `merged`의 얕은 복사본을 반환한다.
 *
 * @param merged - Target message JSON object. 대상 메시지 JSON 객체.
 * @param existing - Existing `generationInfo` value from extension or JSON payload. 확장 노드 또는 JSON 페이로드의 기존 `generationInfo` 값.
 * @param overrides - Core generation column values. 핵심 생성 컬럼 값.
 * @returns Message object with merged `generationInfo`. `generationInfo`가 병합된 메시지 객체.
 */
export function applyGenerationInfo(
  merged: SqlRow,
  existing: unknown,
  overrides: GenerationInfoOverrides,
): SqlRow {
  if (
    overrides.model === null &&
    overrides.inputTokens === null &&
    overrides.outputTokens === null
  ) {
    return merged;
  }
  const parsed = sqliteV1MessageGenerationInfoSchema.safeParse(existing);
  const generationInfo = {
    ...(parsed.success ? parsed.data : {}),
    ...(overrides.model !== null ? { model: overrides.model } : {}),
    ...(overrides.inputTokens !== null
      ? { inputTokens: overrides.inputTokens }
      : {}),
    ...(overrides.outputTokens !== null
      ? { outputTokens: overrides.outputTokens }
      : {}),
  };
  return { ...merged, generationInfo };
}

/**
 * Builds the `system.plugin_values` payload preserving default plugin extension
 * keys plus any extra fields from legacy plugin data.
 * 기본 플러그인 확장 키와 레거시 플러그인 데이터의 추가 필드를 보존하는 `system.plugin_values` 페이로드를 생성한다.
 *
 * @param decoded - Decoded plugin extension object. 디코딩된 플러그인 확장 객체.
 * @param coreKeys - Core plugin keys already stored in `system.plugin_records`. `system.plugin_records`에 이미 저장된 핵심 플러그인 키 집합.
 * @returns Plugin extension payload. 플러그인 확장 페이로드.
 */
export function buildPluginExtensionPayload(
  decoded: SqlRow,
  coreKeys: ReadonlySet<string>,
): SqlRow {
  const entries = new Map<string, unknown>([
    ["arguments", readSqlRowProperty(decoded, "arguments") ?? {}],
    ["realArg", readSqlRowProperty(decoded, "realArg") ?? {}],
    ["customLink", readSqlRowProperty(decoded, "customLink") ?? []],
    ["argMeta", readSqlRowProperty(decoded, "argMeta") ?? {}],
    ["allowedIPC", readSqlRowProperty(decoded, "allowedIPC") ?? []],
  ]);
  for (const key of Object.keys(decoded)) {
    if (coreKeys.has(key) || entries.has(key)) continue;
    entries.set(key, readSqlRowProperty(decoded, key));
  }
  return Object.fromEntries(entries);
}
