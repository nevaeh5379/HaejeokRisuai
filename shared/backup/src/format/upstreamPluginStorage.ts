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
  return (
    Boolean(
      Object.getOwnPropertyDescriptor(storage, "_coldpluginIndex")?.value,
    ) ||
    Boolean(Object.getOwnPropertyDescriptor(storage, "_coldplugin")?.value)
  );
}

async function applyIndexEntry(
  result: Array<[string, unknown]>,
  entry: z.infer<typeof rawPluginIndexEntrySchema>,
  readCold: (id: string) => Promise<unknown>,
): Promise<void> {
  if (entry.l !== undefined) {
    const value = await readCold(entry.l);
    if (value === undefined) {
      throw new Error(`Missing upstream plugin storage value: ${entry.l}`);
    }
    assignJsonValue(result, entry.k, value, entry.l);
    return;
  }
  if (entry.s !== undefined) {
    assignJsonValue(result, entry.k, JSON.parse(entry.s), entry.k);
  }
}

async function applyIndex(
  result: Array<[string, unknown]>,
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