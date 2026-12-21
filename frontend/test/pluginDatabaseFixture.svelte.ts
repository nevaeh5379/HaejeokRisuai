import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";

export function reactiveDatabase<T>(value: T): T {
  const database = $state(value);
  return database;
}

/**
 * Recursively converts a JSON value into a plain, non-reactive deep copy.
 * JSON 값을 평범한 반응성 없는 깊은 복사본으로 재귀 변환합니다.
 *
 * @param value - JSON value to copy. / 복사할 JSON 값.
 * @returns A plain deep copy of the value. / 값의 평범한 깊은 복사본.
 */
function snapshotJsonValue(value: JsonValue): JsonValue {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(snapshotJsonValue);
  const cloned: JsonObject = {};
  for (const [entryKey, entryValue] of Object.entries(value)) {
    cloned[entryKey] = snapshotJsonValue(entryValue);
  }
  return cloned;
}

export function legacyDatabaseSnapshot(
  database: JsonObject,
  keys: string[],
) {
  const result: JsonObject = {};
  for (const key of keys) {
    result[key] = snapshotJsonValue(database[key]);
  }
  return structuredClone(result);
}
