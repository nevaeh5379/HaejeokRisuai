export interface BackupAssetReferenceRecord {
  type: string;
  key?: string;
  value?: unknown;
  data?: unknown;
}

/** Asset-bearing payload fields of a streamed module/preset/character record. */
interface AssetReferenceRecordData {
  icon?: unknown;
  image?: unknown;
}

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
  if (!key.startsWith("assets/")) return false;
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

function addAssetKey(target: Set<string>, key: unknown): void {
  if (typeof key === "string" && key.startsWith("assets/")) target.add(key);
}

function parseAssetReferenceData(
  value: unknown,
): AssetReferenceRecordData | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const icon = "icon" in value ? value.icon : undefined;
  const image = "image" in value ? value.image : undefined;
  return { icon, image };
}

function collectPersonaIconKeys(target: Set<string>, value: unknown): void {
  if (!Array.isArray(value)) return;
  for (let index = 0; index < value.length; index += 1) {
    const persona: unknown = value[index];
    if (persona && typeof persona === "object" && "icon" in persona) {
      addAssetKey(target, persona.icon);
    }
  }
}

function collectOrderItemKeys(target: Set<string>, value: unknown): void {
  if (!Array.isArray(value)) return;
  for (let index = 0; index < value.length; index += 1) {
    const item: unknown = value[index];
    if (!item || typeof item !== "object") continue;
    if ("img" in item) addAssetKey(target, item.img);
    if ("imgFile" in item) addAssetKey(target, item.imgFile);
  }
}

function collectSettingAssetKeys(
  target: Set<string>,
  record: BackupAssetReferenceRecord,
): void {
  const value = record.value;
  if (record.key === "personas") {
    collectPersonaIconKeys(target, value);
    return;
  }
  if (record.key === "userIcon" || record.key === "customBackground") {
    addAssetKey(target, value);
    return;
  }
  if (record.key === "characterOrder") collectOrderItemKeys(target, value);
}

export function collectStreamedEssentialAssetKeys(
  target: Set<string>,
  record: BackupAssetReferenceRecord,
): void {
  if (record.type === "setting") {
    collectSettingAssetKeys(target, record);
    return;
  }

  const data = parseAssetReferenceData(record.data);
  if (!data) return;
  if (record.type === "module") addAssetKey(target, data.icon);
  else if (record.type === "preset") addAssetKey(target, data.image);
  else if (record.type === "character") addAssetKey(target, data.image);
}

/** Asset-bearing subset of the Risu database used for essential-scope filtering. */
export interface AssetScopedDatabase {
  characters?: Array<{ image?: unknown } | null>;
  personas?: Array<{ icon?: unknown } | null>;
  userIcon?: unknown;
  customBackground?: unknown;
  modules?: Array<{ icon?: unknown } | null>;
  characterOrder?: Array<string | { img?: unknown; imgFile?: unknown } | null>;
  botPresets?: Array<{ image?: unknown } | null>;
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
