import { z } from "zod";
import { fieldValueSchema, type FieldValue } from "./plainObject.ts";

const coldPluginMapSchema = z.record(z.string(), z.string());
const coldPluginPointerSchema = z.object({
  _coldpluginIndex: z
    .union([z.string(), z.number(), z.boolean(), z.instanceof(Object)])
    .optional(),
  _coldplugin: z
    .union([z.string(), z.number(), z.boolean(), z.instanceof(Object)])
    .optional(),
});

function assignFieldValue(
  result: Map<string, FieldValue>,
  key: string,
  value: unknown,
  label: string,
): void {
  const parsed = fieldValueSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`Invalid upstream plugin storage value: ${label}`);
  }
  result.set(key, parsed.data);
}

/** One decoded row of the upstream plugin storage index. */
const rawPluginIndexEntrySchema = z.strictObject({
  k: z.string(),
  l: z.string().optional(),
  s: z.string().optional(),
});

const rawPluginIndexSchema = z.strictObject({
  type: z.literal("risu-plugin-storage-index"),
  entries: z.array(rawPluginIndexEntrySchema),
});

/**
 * Checks whether an upstream plugin storage object carries cold-plugin pointers.
 * 업스트림 플러그인 저장소 객체가 콜드 플러그인 포인터를 가지는지 확인한다.
 *
 * @param storage - Candidate pluginCustomStorage object. 검사할 pluginCustomStorage 객체.
 * @returns `true` when `_coldpluginIndex` or `_coldplugin` is truthy. `_coldpluginIndex` 또는 `_coldplugin`이 참값이면 `true`.
 */
export function hasUpstreamColdPluginPointers(
  storage: object | undefined,
): boolean {
  if (!storage) return false;
  const parsed = coldPluginPointerSchema.safeParse(storage);
  if (!parsed.success) return false;
  return (
    Boolean(parsed.data._coldpluginIndex) ||
    Boolean(parsed.data._coldplugin)
  );
}

async function applyIndexEntry(
  result: Map<string, FieldValue>,
  entry: z.infer<typeof rawPluginIndexEntrySchema>,
  readCold: (id: string) => Promise<unknown>,
): Promise<void> {
  if (entry.l !== undefined) {
    const value = await readCold(entry.l);
    if (value === undefined) {
      throw new Error(`Missing upstream plugin storage value: ${entry.l}`);
    }
    assignFieldValue(result, entry.k, value, entry.l);
    return;
  }
  if (entry.s !== undefined) {
    assignFieldValue(result, entry.k, JSON.parse(entry.s), entry.k);
  }
}

async function applyIndex(
  result: Map<string, FieldValue>,
  pointer: string,
  readCold: (id: string) => Promise<unknown>,
): Promise<void> {
  const parsed = rawPluginIndexSchema.safeParse(await readCold(pointer));
  if (!parsed.success) {
    throw new Error(`Invalid upstream plugin storage index: ${pointer}`);
  }
  for (const entry of parsed.data.entries) {
    await applyIndexEntry(result, entry, readCold);
  }
}

async function applyLegacyEntries(
  result: Map<string, FieldValue>,
  rawEntries: Map<string, FieldValue>,
  legacy: Record<string, string>,
  readCold: (id: string) => Promise<unknown>,
): Promise<void> {
  for (const [key, id] of Object.entries(legacy)) {
    if (result.has(key) || rawEntries.has(key)) {
      continue;
    }
    assignFieldValue(result, key, (await readCold(id)) ?? null, key);
  }
}

function readOwnEntries(storage: object | undefined): Map<string, FieldValue> {
  const entries = new Map<string, FieldValue>();
  if (!storage) return entries;
  for (const [key, rawValue] of Object.entries(storage)) {
    const parsed = fieldValueSchema.optional().safeParse(rawValue);
    if (parsed.success && parsed.data !== undefined) {
      entries.set(key, parsed.data);
    }
  }
  return entries;
}

function copyDirectEntries(
  result: Map<string, FieldValue>,
  rawEntries: Map<string, FieldValue>,
): void {
  for (const [key, value] of rawEntries) {
    if (key !== "_coldpluginIndex" && key !== "_coldplugin") {
      result.set(key, value);
    }
  }
}

/** Import upstream v2026.10.210 cold plugin values into the SQL per-key layout. */
export async function restoreUpstreamPluginStorage(
  storage: object | undefined,
  readCold: (id: string) => Promise<unknown>,
): Promise<object> {
  const rawEntries = readOwnEntries(storage);
  const result = new Map<string, FieldValue>();
  const rawIndex = rawEntries.get("_coldpluginIndex");
  if (typeof rawIndex === "string") {
    await applyIndex(result, rawIndex, readCold);
  }
  const rawLegacyMap = rawEntries.get("_coldplugin");
  if (rawLegacyMap !== undefined) {
    const parsedMap = coldPluginMapSchema.safeParse(rawLegacyMap);
    if (parsedMap.success) {
      await applyLegacyEntries(result, rawEntries, parsedMap.data, readCold);
    }
  }
  copyDirectEntries(result, rawEntries);
  return Object.fromEntries(result);
}