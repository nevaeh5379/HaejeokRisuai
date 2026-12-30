import { z } from "zod";

const coldPluginMapSchema = z.record(z.string(), z.string());

function assignJsonValue(
  result: Array<[string, unknown]>,
  key: string,
  value: unknown,
  label: string,
): void {
  if (value === undefined) {
    throw new Error(`Invalid upstream plugin storage value: ${label}`);
  }
  result.push([key, value]);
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

interface PluginIndexEntry {
  key: string;
  coldKey?: string;
  json?: string;
}

function parseIndexEntries(value: unknown): PluginIndexEntry[] | null {
  const parsed = rawPluginIndexSchema.safeParse(value);
  if (!parsed.success) return null;
  return parsed.data.entries.map((entry) => ({
    key: entry.k,
    coldKey: entry.l,
    json: entry.s,
  }));
}

async function applyIndexEntry(
  result: Array<[string, unknown]>,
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
  result: Array<[string, unknown]>,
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
  result: Array<[string, unknown]>,
  storage: object,
  legacy: Record<string, string> | undefined,
  readCold: (id: string) => Promise<unknown>,
): Promise<void> {
  if (!legacy) return;
  for (const [key, id] of Object.entries(legacy)) {
    if (result.some(([existingKey]) => existingKey === key) || Object.hasOwn(storage, key)) {
      continue;
    }
    assignJsonValue(result, key, (await readCold(id)) ?? null, key);
  }
}

function copyDirectEntries(
  entries: Array<[string, unknown]>,
  storage: object | undefined,
): void {
  if (!storage) return;
  for (const [key, value] of Object.entries(storage)) {
    if (key !== "_coldpluginIndex" && key !== "_coldplugin") {
      entries.push([key, value]);
    }
  }
}

/** Import upstream v2026.10.210 cold plugin values into the SQL per-key layout. */
export async function restoreUpstreamPluginStorage(
  storage: object | undefined,
  readCold: (id: string) => Promise<unknown>,
): Promise<object> {
  const entries: Array<[string, unknown]> = [];
  if (storage) {
    const rawIndex: unknown = Object.getOwnPropertyDescriptor(
      storage,
      "_coldpluginIndex",
    )?.value;
    if (typeof rawIndex === "string") {
      await applyIndex(entries, rawIndex, readCold);
    }
    const rawLegacyMap: unknown = Object.getOwnPropertyDescriptor(
      storage,
      "_coldplugin",
    )?.value;
    if (rawLegacyMap !== undefined) {
      const parsedMap = coldPluginMapSchema.safeParse(rawLegacyMap);
      if (parsedMap.success) {
        await applyLegacyEntries(entries, storage, parsedMap.data, readCold);
      }
    }
  }
  copyDirectEntries(entries, storage);

  const result: object = Object.fromEntries(entries);
  Reflect.setPrototypeOf(result, null);
  return result;
}