import { safeParseBoundaryValue } from "@risuai/protocol/boundaries/json.ts";
import {
  postgresRowValueSchema,
  type PostgresRowValue,
} from "src/api/remote/src/storageAdminSchemas";

/**
 * Reads a cell value from a row while preserving the runtime possibility that
 * the column is absent.
 * 행에서 셀 값을 읽되, 열이 없을 수 있는 런타임 가능성을 보존함.
 *
 * @param row - Row object to inspect. 검사할 행 객체.
 * @param key - Column name to read. 읽을 열 이름.
 * @returns The stored value or `undefined` when absent. 저장된 값, 없을 시 `undefined`.
 */
export function readRowValue(
  row: object | null | undefined,
  key: string,
): PostgresRowValue | undefined {
  if (!row || !Object.hasOwn(row, key)) return undefined;
  for (const [entryKey, entryValue] of Object.entries(row)) {
    if (entryKey === key) {
      const parsed = safeParseBoundaryValue(entryValue, postgresRowValueSchema);
      return parsed.success ? parsed.data : undefined;
    }
  }
  return undefined;
}

/**
 * Formats a raw cell value for display or copy actions.
 * 표시 또는 복사 동작을 위해 원시 셀 값을 포맷함.
 *
 * @param value - Cell value to format. 포맷할 셀 값.
 * @returns A human-readable value string. 사람이 읽을 수 있는 값 문자열.
 */
export function formatRawValue(value: PostgresRowValue | undefined): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/**
 * Formats a value for clipboard output, optionally with pretty JSON.
 * 클립보드 출력용으로 값을 포맷하며, 선택적으로 JSON을 들여쓰기함.
 *
 * @param value - Value to format. 포맷할 값.
 * @param pretty - Whether object values use indented JSON. 객체 값 들여쓰기 여부.
 * @returns Clipboard text for the value. 값의 클립보드 텍스트.
 */
export function formatClipboardValue(
  value: PostgresRowValue | undefined,
  pretty: boolean,
): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") {
    return pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value);
  }
  return String(value);
}

/**
 * Counts the keys of an object-like cell value.
 * 객체 형태 셀 값의 키 개수를 셈.
 *
 * @param value - Value to count keys on. 키를 셀 값.
 * @returns Number of own enumerable keys, or zero for non-objects. 자체 열거 가능 키 수, 비객체 시 0.
 */
export function getObjectKeyCount(value: PostgresRowValue | undefined): number {
  if (value === null || typeof value !== "object") return 0;
  return Object.keys(value).length;
}

/**
 * Reads a string property from a JSON object boundary value.
 * JSON 객체 경계 값에서 문자열 속성을 읽음.
 *
 * @param object - Object to inspect. 검사할 객체.
 * @param key - Property name to read. 읽을 속성 이름.
 * @returns The string value when present and string-typed. 존재하고 문자열일 때 해당 값.
 */
export function readJsonString(object: object, key: string): string | undefined {
  const value = readRowValue(object, key);
  return typeof value === "string" ? value : undefined;
}

/**
 * Reads a numeric property from a JSON object boundary value.
 * JSON 객체 경계 값에서 숫자 속성을 읽음.
 *
 * @param object - Object to inspect. 검사할 객체.
 * @param key - Property name to read. 읽을 속성 이름.
 * @returns The numeric value when present and number-typed. 존재하고 숫자일 때 해당 값.
 */
export function readJsonNumber(object: object, key: string): number | undefined {
  const value = readRowValue(object, key);
  return typeof value === "number" ? value : undefined;
}

/**
 * Converts numeric form/config values with a fallback for invalid or zero values.
 * 숫자 폼/설정 값을 변환하며 잘못되었거나 0인 값에는 대체값을 사용함.
 *
 * @param value - Number or numeric string to convert. 변환할 숫자 또는 숫자 문자열.
 * @param fallback - Value used when conversion fails or yields zero. 변환 실패 또는 0일 때 사용할 값.
 * @returns The converted finite number or fallback. 변환된 유한 숫자 또는 대체값.
 */
export function parseNumberLike(
  value: number | string | undefined,
  fallback: number,
): number {
  let parsed = Number.NaN;
  if (typeof value === "number") {
    parsed = value;
  } else if (typeof value === "string" && value.trim() !== "") {
    parsed = Number(value);
  }
  return Number.isFinite(parsed) && parsed !== 0 ? parsed : fallback;
}

/**
 * Reads a number-like property from a JSON object boundary value.
 * JSON 객체 경계 값에서 숫자 형태의 속성을 읽음.
 *
 * @param object - Object to inspect. 검사할 객체.
 * @param key - Property name to read. 읽을 속성 이름.
 * @param fallback - Value used when the property is absent or invalid. 속성이 없거나 잘못되었을 때 사용할 값.
 * @returns The parsed number or fallback. 변환된 숫자 또는 대체값.
 */
export function readJsonNumberLike(
  object: object,
  key: string,
  fallback: number,
): number {
  const value = readRowValue(object, key);
  if (typeof value === "number" || typeof value === "string") {
    return parseNumberLike(value, fallback);
  }
  return fallback;
}
