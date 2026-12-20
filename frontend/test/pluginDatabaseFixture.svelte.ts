import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";

export function reactiveDatabase<T>(value: T): T {
  const database = $state(value);
  return database;
}

export function legacyDatabaseSnapshot(
  database: JsonObject,
  keys: string[],
) {
  const result: JsonObject = {};
  for (const key of keys) {
    const value = database[key] as string | number | boolean | null | object;
    result[key] = $state.snapshot(value) as JsonValue;
  }
  return structuredClone(result);
}