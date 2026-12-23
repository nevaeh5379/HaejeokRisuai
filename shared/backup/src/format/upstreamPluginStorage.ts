import { parseJsonShape } from "./jsonShape.ts";
import type { JsonObject } from "../../../protocol/json.ts";

function assignJsonValue(
  result: JsonObject,
  key: string,
  value: unknown,
  label: string,
): void {
  if (value === null) {
    result[key] = null;
    return;
  }
  const parsed = parseJsonShape(value);
  if (parsed === null) {
    throw new Error(`Invalid upstream plugin storage value: ${label}`);
  }
  result[key] = parsed;
}

/** One decoded row of the upstream plugin storage index. */
interface PluginIndexEntry {
  key: string;
  coldKey?: string;
  json?: string;
}

function parseIndexEntry(entry: unknown): PluginIndexEntry | null {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  if (!("k" in entry) || typeof entry.k !== "string") return null;
  const coldKey =
    "l" in entry && typeof entry.l === "string" ? entry.l : undefined;
  const json = "s" in entry && typeof entry.s === "string" ? entry.s : undefined;
  return { key: entry.k, coldKey, json };
}

function parseIndexEntries(value: unknown): PluginIndexEntry[] | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (!("type" in value) || value.type !== "risu-plugin-storage-index") {
    return null;
  }
  if (!("entries" in value) || !Array.isArray(value.entries)) return null;
  const entries: PluginIndexEntry[] = [];
  for (const entry of value.entries) {
    const parsed = parseIndexEntry(entry);
    if (parsed) entries.push(parsed);
  }
  return entries;
}

async function applyIndexEntry(
  result: JsonObject,
  entry: PluginIndexEntry,
  readCold: (id: string) => Promise<unknown>,
): Promise<void> {
  if (entry.coldKey !== undefined) {
    const value = await readCold(entry.coldKey);
    if (value === undefined) {
      throw new Error(`Missing upstream plugin storage value: ${entry.coldKey}`);
    }
    assignJsonValue(result, entry.key, value, entry.coldKey);
    return;
  }
  if (entry.json !== undefined) {
    const parsed: unknown = JSON.parse(entry.json);
    assignJsonValue(result, entry.key, parsed, entry.key);
  }
}

async function applyIndex(
  result: JsonObject,
  pointer: string,
  readCold: (id: string) => Promise<unknown>,
): Promise<void> {
  const index = await readCold(pointer);
  const entries = parseIndexEntries(index);
  if (entries === null) {
    throw new Error(`Invalid upstream plugin storage index: ${pointer}`);
  }
  for (const entry of entries) {
    await applyIndexEntry(result, entry, readCold);
  }
}

async function applyLegacyEntries(
  result: JsonObject,
  storage: JsonObject | undefined,
  readCold: (id: string) => Promise<unknown>,
): Promise<void> {
  const legacy = storage?._coldplugin;
  if (!storage || !legacy || typeof legacy !== "object") return;
  for (const [key, id] of Object.entries(legacy)) {
    if (
      typeof id !== "string" ||
      Object.hasOwn(result, key) ||
      Object.hasOwn(storage, key)
    ) {
      continue;
    }
    assignJsonValue(result, key, (await readCold(id)) ?? null, key);
  }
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
    await applyIndex(result, pointer, readCold);
  }
  await applyLegacyEntries(result, storage, readCold);

  for (const [key, value] of Object.entries(storage ?? {})) {
    if (key !== "_coldpluginIndex" && key !== "_coldplugin") {
      result[key] = value;
    }
  }

  return result;
}