import type { JsonObject, JsonValue } from "../../protocol/json.ts";

/** Deep JSON-shape guard for cold-storage values. */
function isJsonValue(value: unknown): value is JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return true;
  }
  if (Array.isArray(value)) return value.every(isJsonValue);
  if (typeof value === "object") {
    return Object.values(value).every(isJsonValue);
  }
  return false;
}

/** Import upstream v2026.10.210 cold plugin values into the SQL per-key layout. */
export async function restoreUpstreamPluginStorage(
  storage: JsonObject | undefined,
  readCold: (id: string) => Promise<unknown>,
): Promise<JsonObject> {
  const result: JsonObject = {};
  Reflect.setPrototypeOf(result, null);
  const pointer = storage?._coldpluginIndex;
  if (typeof pointer === "string") {
    const index = await readCold(pointer);
    if (
      !index ||
      typeof index !== "object" ||
      !("type" in index) ||
      index.type !== "risu-plugin-storage-index" ||
      !("entries" in index) ||
      !Array.isArray(index.entries)
    ) {
      throw new Error(`Invalid upstream plugin storage index: ${pointer}`);
    }

    for (const entry of index.entries) {
      if (!entry || typeof entry.k !== "string") continue;
      if (typeof entry.l === "string") {
        const value = await readCold(entry.l);
        if (value === undefined) {
          throw new Error(`Missing upstream plugin storage value: ${entry.l}`);
        }
        if (!isJsonValue(value)) {
          throw new Error(`Invalid upstream plugin storage value: ${entry.l}`);
        }
        result[entry.k] = value;
      } else if (typeof entry.s === "string") {
        const parsed: unknown = JSON.parse(entry.s);
        if (!isJsonValue(parsed)) {
          throw new Error(`Invalid upstream plugin storage value: ${entry.k}`);
        }
        result[entry.k] = parsed;
      }
    }
  }
  const legacy = storage?._coldplugin;
  if (storage && legacy && typeof legacy === "object") {
    for (const [key, id] of Object.entries(legacy)) {
      if (
        typeof id === "string" &&
        !Object.hasOwn(result, key) &&
        !Object.hasOwn(storage, key)
      ) {
        const coldValue = (await readCold(id)) ?? null;
        if (!isJsonValue(coldValue)) {
          throw new Error(`Invalid upstream plugin storage value: ${key}`);
        }
        result[key] = coldValue;
      }
    }
  }

  for (const [key, value] of Object.entries(storage ?? {})) {
    if (key !== "_coldpluginIndex" && key !== "_coldplugin") {
      result[key] = value;
    }
  }

  return result;
}
