import { z } from "zod";
import { fieldValueSchema, type FieldValue } from "./formatValues.ts";

const coldPluginMapSchema = z.record(z.string(), z.string());
const coldPluginPointerSchema = z.object({
  _coldpluginIndex: z
    .union([z.string(), z.number(), z.boolean(), z.instanceof(Object)])
    .optional(),
  _coldplugin: z
    .union([z.string(), z.number(), z.boolean(), z.instanceof(Object)])
    .optional(),
});

/**
 * Validates and assigns one upstream cold plugin storage value.
 * 업스트림 콜드 플러그인 저장소 값 하나를 검증하여 맵에 기록한다.
 *
 * @param result - Target storage map. 대상 저장소 맵.
 * @param key - Storage key. 저장소 키.
 * @param value - Raw decoded value. 원시 디코딩 값.
 * @param label - Context label for error messages. 오류 메시지용 컨텍스트 라벨.
 */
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

/**
 * Applies a single upstream plugin storage index entry to the result map.
 * 업스트림 플러그인 저장소 인덱스 항목 하나를 결과 맵에 적용한다.
 *
 * @param result - Target storage map. 대상 저장소 맵.
 * @param entry - Validated index entry. 검증된 인덱스 항목.
 * @param readCold - Cold-storage reader callback. 콜드 스토리지 읽기 콜백.
 */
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
    const parsed: unknown = JSON.parse(entry.s);
    assignFieldValue(result, entry.k, parsed, entry.k);
  }
}

/**
 * Reads and applies an upstream plugin storage index referenced by `pointer`.
 * `pointer`가 가리키는 업스트림 플러그인 저장소 인덱스를 읽어 적용한다.
 *
 * @param result - Target storage map. 대상 저장소 맵.
 * @param pointer - Cold-storage key of the index entry. 인덱스 항목의 콜드 스토리지 키.
 * @param readCold - Cold-storage reader callback. 콜드 스토리지 읽기 콜백.
 */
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

/**
 * Copies legacy `_coldplugin` entries that are not overridden by index or direct keys.
 * 인덱스나 직접 키로 덮어쓰이지 않은 레거시 `_coldplugin` 항목을 복사한다.
 *
 * @param result - Target storage map. 대상 저장소 맵.
 * @param rawEntries - Direct entries from the source object. 원본 객체의 직접 항목.
 * @param legacy - Mapping of storage key to cold-storage ID. 저장소 키-콜드 스토리지 ID 맵.
 * @param readCold - Cold-storage reader callback. 콜드 스토리지 읽기 콜백.
 */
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

/**
 * Reads defined own field values from an optional storage object.
 * 선택적 저장소 객체에서 정의된 자체 필드 값을 읽는다.
 *
 * @param storage - Source pluginCustomStorage object. 원본 pluginCustomStorage 객체.
 * @returns Map of valid field values. 유효한 필드 값 맵.
 */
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

/**
 * Copies non-pointer entries from `rawEntries` into `result`.
 * 포인터가 아닌 항목을 `rawEntries`에서 `result`로 복사한다.
 *
 * @param result - Target storage map. 대상 저장소 맵.
 * @param rawEntries - Source direct entries. 원본 직접 항목.
 */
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

/**
 * Imports upstream v2026.10.210 cold plugin values into the SQL per-key layout.
 * 업스트림 v2026.10.210 콜드 플러그인 값을 SQL 키별 레이아웃으로 가져온다.
 *
 * @param storage - Source `pluginCustomStorage` object. 원본 `pluginCustomStorage` 객체.
 * @param readCold - Cold-storage reader callback. 콜드 스토리지 읽기 콜백.
 * @returns Restored flat plugin storage object. 복원된 평탄 플러그인 저장소 객체.
 */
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
