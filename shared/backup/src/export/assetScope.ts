import { z } from "zod";
import type { LegacyBackupSqlRecord } from "../format/legacyRecords.ts";

/** Which assets a backup export should include. */
export type BackupAssetScope = "all" | "essential";

/**
 * Display metadata kept for missing-asset reporting:
 * `charName` is the owning category (character/preset/setting group) and
 * `assetName` is the human-readable asset label.
 */
export interface BackupAssetInfo {
  charName: string;
  assetName: string;
}

/**
 * Inventory of the asset keys a database references, with the metadata
 * needed to report entries that turned out to be missing.
 */
export type BackupAssetMap = Map<string, BackupAssetInfo>;

const personaIconListSchema = z.array(
  z.object({ icon: z.string().optional() }),
);

const characterOrderIconListSchema = z.array(
  z.union([
    z.string(),
    z.object({
      img: z.string().optional(),
      imgFile: z.string().optional(),
    }),
  ]),
);

const assetRecordImageSchema = z.object({
  icon: z.string().optional(),
  image: z.string().optional(),
});

/**
 * Resolves an asset key against the inventory regardless of whether the
 * caller passes the key with or without the `assets/` prefix.
 */
export function findBackupAssetInfo(
  assetMap: BackupAssetMap,
  key: string,
): BackupAssetInfo | undefined {
  return (
    assetMap.get(key) ??
    assetMap.get(key.replace(/^assets\//, "")) ??
    assetMap.get(`assets/${key}`)
  );
}

/**
 * Essential-scope filtering only admits PNG profile-style images that the
 * database actually references.
 */
export function isEssentialBackupAsset(
  assetMap: BackupAssetMap,
  key: string,
): boolean {
  if (!key.endsWith(".png")) return false;
  return Boolean(findBackupAssetInfo(assetMap, key));
}

/**
 * Filters a listed set of storage keys down to the essential assets.
 * Performs a single pass over `keys`, preserves the input order, and
 * returns a new array without mutating the input.
 */
export function filterEssentialBackupAssetKeys(
  keys: readonly string[],
  assetMap: BackupAssetMap,
): string[] {
  return keys.filter((key) => isEssentialBackupAsset(assetMap, key));
}

function addAssetKey(target: Set<string>, key: string | null | undefined): void {
  if (typeof key === "string" && key.startsWith("assets/")) target.add(key);
}

type SettingRecord = Extract<LegacyBackupSqlRecord, { type: "setting" }>;

function collectPersonaSettingKeys(
  target: Set<string>,
  value: SettingRecord["value"],
): void {
  const parsed = personaIconListSchema.safeParse(value);
  if (!parsed.success) return;
  for (const persona of parsed.data) addAssetKey(target, persona.icon);
}

function collectOrderSettingKeys(
  target: Set<string>,
  value: SettingRecord["value"],
): void {
  const parsed = characterOrderIconListSchema.safeParse(value);
  if (!parsed.success) return;
  for (const item of parsed.data) {
    if (typeof item === "string") continue;
    addAssetKey(target, item.img);
    addAssetKey(target, item.imgFile);
  }
}

function collectSettingAssetKeys(
  target: Set<string>,
  record: SettingRecord,
): void {
  if (record.key === "personas") {
    collectPersonaSettingKeys(target, record.value);
    return;
  }
  if (record.key === "userIcon" || record.key === "customBackground") {
    if (typeof record.value === "string") addAssetKey(target, record.value);
    return;
  }
  if (record.key === "characterOrder") {
    collectOrderSettingKeys(target, record.value);
  }
}

/**
 * Collects essential `assets/...` keys referenced by one streamed SQL backup record.
 * 스트리밍 SQL 백업 레코드 하나에서 참조하는 필수 `assets/...` 키를 수집한다.
 *
 * @param target - Destination set of essential asset keys. 필수 에셋 키를 담을 집합.
 * @param record - Streamed backup SQL record. 스트리밍된 백업 SQL 레코드.
 */
export function collectStreamedEssentialAssetKeys(
  target: Set<string>,
  record: LegacyBackupSqlRecord,
): void {
  if (record.type === "setting") {
    collectSettingAssetKeys(target, record);
    return;
  }
  if (
    record.type !== "module" &&
    record.type !== "preset" &&
    record.type !== "character"
  ) {
    return;
  }
  const parsed = assetRecordImageSchema.safeParse(record.data);
  if (!parsed.success) return;
  if (record.type === "module") addAssetKey(target, parsed.data.icon);
  else addAssetKey(target, parsed.data.image);
}

/** Asset-bearing subset of the Risu database used for essential-scope filtering. */
export interface AssetScopedDatabase {
  characters?: Array<{ image?: string | null } | null>;
  personas?: Array<{ icon?: string | null } | null>;
  userIcon?: string | null;
  customBackground?: string | null;
  modules?: Array<{ icon?: string | null } | null>;
  characterOrder?: Array<
    string | { img?: string | null; imgFile?: string | null } | null
  >;
  botPresets?: Array<{ image?: string | null } | null>;
}

function collectCharacterPersonaKeys(
  wanted: Set<string>,
  database: AssetScopedDatabase,
): void {
  for (const character of database.characters ?? []) {
    if (character) addAssetKey(wanted, character.image);
  }

  for (const persona of database.personas ?? []) {
    if (persona?.icon) addAssetKey(wanted, persona.icon);
  }
}

function collectTopLevelAssetKeys(
  wanted: Set<string>,
  database: AssetScopedDatabase,
): void {
  collectCharacterPersonaKeys(wanted, database);

  addAssetKey(wanted, database.userIcon);
  addAssetKey(wanted, database.customBackground);

  for (const mod of database.modules ?? []) {
    if (mod?.icon) addAssetKey(wanted, mod.icon);
  }
}

function collectOrderedAssetKeys(
  wanted: Set<string>,
  database: AssetScopedDatabase,
): void {
  for (const item of database.characterOrder ?? []) {
    if (!item || typeof item === "string") continue;
    addAssetKey(wanted, item.img);
    addAssetKey(wanted, item.imgFile);
  }
  for (const preset of database.botPresets ?? []) {
    if (preset?.image) addAssetKey(wanted, preset.image);
  }
}

export function collectEssentialBackupAssetKeys(
  database: AssetScopedDatabase,
  assetKeys: readonly string[],
): string[] {
  const wanted = new Set<string>();
  collectTopLevelAssetKeys(wanted, database);
  collectOrderedAssetKeys(wanted, database);
  return assetKeys.filter((key) => wanted.has(key));
}
