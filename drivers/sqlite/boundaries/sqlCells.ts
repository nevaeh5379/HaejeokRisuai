import type { CompiledQuery } from "kysely";
import type { z } from "zod";
import type { AuditRowSnapshot } from "../../../shared/protocol/tables/system.ts";
import { decodeJsonValue } from "../../postgres/jsonCodec.ts";
import { base64ToBytes, bytesToBase64 } from "../kysely/binaryEncoding.ts";
import type { RelationalColumnKind } from "../kysely/schemaMetadata.ts";

/**
 * Scalar or byte-array cell value returned by a SQLite adapter query.
 * SQLite 어댑터 쿼리가 반환하는 스칼라 또는 바이트 배열 셀 값.
 */
export type SqliteCellValue =
  | string
  | number
  | boolean
  | null
  | readonly number[];

/** Normalized scalar parameter accepted by SQLite executors. SQLite 실행기가 허용하는 정규화된 스칼라 매개변수. */
export type NormalizedBindValue = string | number | null;

/**
 * Converts a raw SQLite driver cell value into a normalized {@link SqliteCellValue}.
 * 원시 SQLite 드라이버 셀 값을 정규화된 {@link SqliteCellValue}로 변환한다.
 *
 * @param value - Raw cell value from a SQLite adapter. SQLite 어댑터에서 반환된 원시 셀 값.
 * @returns Normalized cell value. 정규화된 셀 값.
 */
export function toSqlCellValue(value: unknown): SqliteCellValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "bigint") return Number(value);
  return null;
}

/**
 * Serializes an object with `JSON.stringify`, exposing the real runtime possibility
 * of an `undefined` return (for example, objects whose `toJSON` returns `undefined`).
 * 객체를 `JSON.stringify`로 직렬화하며 `toJSON`이 `undefined`를 반환하는 경우 등
 * 런타임에 `undefined`가 반환될 수 있음을 타입으로 반영한다.
 *
 * @param value - Non-null object parameter. null이 아닌 객체 매개변수.
 * @returns JSON string, or `undefined` when omitted by `toJSON`. JSON 문자열 또는 `toJSON`에 의해 생략되면 `undefined`.
 */
function safeJsonStringify(value: object): string | undefined {
  return JSON.stringify(value);
}

/**
 * Normalizes an object parameter into a SQLite-safe scalar bind value.
 * 객체 매개변수를 SQLite 안전한 스칼라 바인드 값으로 정규화한다.
 *
 * @param value - Non-null object parameter. null이 아닌 객체 매개변수.
 * @returns Normalized scalar bind value. 정규화된 스칼라 바인드 값.
 */
function normalizeObjectBindValue(value: object): NormalizedBindValue {
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Uint8Array) return bytesToBase64(value);
  return safeJsonStringify(value) ?? null;
}

/**
 * Normalizes a non-string, non-object bind value into a SQLite-safe scalar bind value.
 * 문자열과 객체가 아닌 바인드 값을 SQLite 안전한 스칼라 바인드 값으로 정규화한다.
 *
 * @param value - Non-null, non-string, non-object parameter. null, 문자열, 객체가 아닌 매개변수.
 * @returns Normalized scalar bind value. 정규화된 스칼라 바인드 값.
 */
function normalizePrimitiveBindValue(value: unknown): NormalizedBindValue {
  switch (typeof value) {
    case "boolean":
      return value ? 1 : 0;
    case "bigint":
      return Number(value);
    case "number":
      return Number.isFinite(value) ? value : null;
    case "symbol":
    case "function":
      return value.toString();
    default:
      return null;
  }
}

/**
 * Normalizes a single Kysely query parameter into a SQLite-safe bind value.
 * Kysely 쿼리 매개변수 하나를 SQLite 안전한 바인드 값으로 정규화한다.
 *
 * @param value - Raw parameter from Kysely. Kysely가 전달한 원시 매개변수.
 * @returns Normalized scalar bind value. 정규화된 스칼라 바인드 값.
 */
export function normalizeBindValue(value: unknown): NormalizedBindValue {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") return value;
  if (typeof value === "object") return normalizeObjectBindValue(value);
  return normalizePrimitiveBindValue(value);
}

/**
 * Normalizes a compiled parameter list into SQLite-safe scalar bind values.
 * 컴파일된 매개변수 목록을 SQLite 안전한 스칼라 바인드 값 배열로 정규화한다.
 *
 * @param parameters - Raw Kysely parameter list. 원시 Kysely 매개변수 목록.
 * @returns Normalized bind parameter array. 정규화된 바인드 매개변수 배열.
 */
export function normalizeBindParams(
  parameters: CompiledQuery["parameters"],
): readonly NormalizedBindValue[] {
  return parameters.map((value) => normalizeBindValue(value));
}

/**
 * Parses a JSON string safely, preserving the original string if malformed.
 * JSON 문자열을 안전하게 파싱하며, 유효하지 않으면 원본 문자열을 유지한다.
 *
 * @param raw - Raw JSON text from SQLite. SQLite에서 읽은 원시 JSON 문자열.
 * @returns Parsed value or the original string on failure. 파싱된 값 또는 실패 시 원본 문자열.
 */
export function safeParseJsonCell(raw: string): unknown {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed;
  } catch {
    return raw;
  }
}

/**
 * Coerces a single SQLite result cell according to its relational column kind.
 * 관계형 컬럼 종류에 따라 단일 SQLite 결과 셀 값을 변환한다.
 *
 * @param value - Raw cell value from SQLite. SQLite에서 읽은 원시 셀 값.
 * @param kind - Target relational column kind. 대상 관계형 컬럼 종류.
 * @returns Coerced value. 변환된 값.
 */
export function coerceCellValue(
  value: unknown,
  kind: RelationalColumnKind,
): unknown {
  if (value === null || value === undefined) return value;
  if (kind === "boolean") {
    if (value === 0) return false;
    if (value === 1) return true;
    return value;
  }
  if (kind === "json" && typeof value === "string") {
    return safeParseJsonCell(value);
  }
  if (kind === "binary" && typeof value === "string") {
    return base64ToBytes(value);
  }
  return value;
}

/**
 * Converts a parsed audit JSON field value into a SQLite bind parameter.
 * 파싱된 감사 JSON 필드 값을 SQLite 바인드 파라미터로 변환한다.
 *
 * @param value - Audit row field value. 감사 행 필드 값.
 * @param kind - Optional column coercion kind. 선택적 컬럼 변환 종류.
 * @returns SQLite-compatible bind value. SQLite 호환 바인드 값.
 */
export function toRestoreBindValue(
  value: unknown,
  kind: RelationalColumnKind | undefined,
): NormalizedBindValue {
  if (value === null || value === undefined) return null;
  if (kind === "json") {
    return typeof value === "string" ? value : JSON.stringify(value);
  }
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number" || typeof value === "string") return value;
  return JSON.stringify(value);
}

/**
 * Reads a column from an audited row snapshot and converts it into a SQLite bind parameter.
 * 감사 행 스냅샷에서 컬럼을 읽어 SQLite 바인드 파라미터로 변환한다.
 *
 * @param row - Row snapshot, or `null` when absent. 행 스냅샷(없으면 `null`).
 * @param column - Column name to read. 읽을 컬럼 이름.
 * @param kind - Optional column coercion kind. 선택적 컬럼 변환 종류.
 * @returns SQLite-compatible bind value. SQLite 호환 바인드 값.
 */
export function readRestoreBindValue(
  row: AuditRowSnapshot | null,
  column: string,
  kind: RelationalColumnKind | undefined,
): NormalizedBindValue {
  if (row === null) return null;
  for (const [key, value] of Object.entries(row)) {
    if (key === column) {
      return toRestoreBindValue(value, kind);
    }
  }
  return null;
}

/**
 * Decodes a stored JSON column string and validates it with a Zod schema when defined.
 * 저장된 JSON 컬럼 문자열을 디코딩하고 값이 정의되어 있으면 Zod 스키마로 검증한다.
 *
 * @param raw - Raw serialized JSON column value. 직렬화된 원시 JSON 컬럼 값.
 * @param schema - Concrete Zod schema for the decoded value. 디코딩된 값의 구체 Zod 스키마.
 * @returns Validated value, or `undefined` when decoding produces `undefined`. 검증된 값 또는 `undefined`.
 */
export function decodeJsonColumnWithSchema<T>(
  raw: unknown,
  schema: z.ZodType<T>,
): T | undefined {
  const decoded: unknown = decodeJsonValue(raw);
  if (decoded === undefined) return undefined;
  return schema.parse(decoded);
}

/**
 * Converts a dynamic script-state map entry value into SQLite storage fields,
 * skipping runtime `undefined` entries.
 * 동적 script-state 맵 항목 값을 SQLite 저장 필드로 변환하며 런타임 `undefined` 항목은 건너뛴다.
 *
 * @param value - Raw script-state entry value. 원시 script-state 항목 값.
 * @param key - Script-state key for error context. 오류 컨텍스트용 script-state 키.
 * @returns Typed column values, or `null` when the entry is `undefined`. 타입된 컬럼 값 또는 `undefined` 항목이면 `null`.
 */
export function mapScriptStateEntry(
  value: string | number | boolean | null | undefined,
  key: string,
): {
  value_type: "null" | "text" | "number" | "boolean";
  text_value: string | null;
  number_value: number | null;
  boolean_value: boolean | null;
} | null {
  if (value === undefined) return null;
  if (value === null) {
    return {
      value_type: "null",
      text_value: null,
      number_value: null,
      boolean_value: null,
    };
  }
  if (typeof value === "string") {
    return {
      value_type: "text",
      text_value: value,
      number_value: null,
      boolean_value: null,
    };
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return {
      value_type: "number",
      text_value: null,
      number_value: value,
      boolean_value: null,
    };
  }
  if (typeof value === "boolean") {
    return {
      value_type: "boolean",
      text_value: null,
      number_value: null,
      boolean_value: value,
    };
  }
  throw new Error(`Unsupported scriptstate value for key "${key}": ${typeof value}`);
}
