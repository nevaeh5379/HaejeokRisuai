import { COLD_STORAGE_HEADER } from "../format/coldStorage.ts";
import type { LegacyBackupSqlRecord } from "../format/legacyRecords.ts";
import type { BackupAssetMap, BackupAssetScope } from "../export/assetScope.ts";

type SettingRecord = Extract<LegacyBackupSqlRecord, { type: "setting" }>;
type ModuleRecord = Extract<LegacyBackupSqlRecord, { type: "module" }>;
type PresetRecord = Extract<LegacyBackupSqlRecord, { type: "preset" }>;
type CharacterRecord = Extract<LegacyBackupSqlRecord, { type: "character" }>;
type MessageRecord = Extract<LegacyBackupSqlRecord, { type: "message" }>;

/** Loose view of streamed record payloads; all fields validated on use. */
interface InventoryRecordView {
  coldstorage?: unknown;
  coldStoragedChats?: unknown;
  name?: unknown;
  data?: unknown;
  icon?: unknown;
  image?: unknown;
  assets?: unknown;
  emotionImages?: unknown;
  type?: unknown;
  additionalAssets?: unknown;
  vits?: unknown;
  ccAssets?: unknown;
  files?: unknown;
  uri?: unknown;
  img?: unknown;
  imgFile?: unknown;
}

function parseRecordView(value: unknown): InventoryRecordView | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value;
}

/** Reads one part of a tuple-shaped asset reference ([id, label]). */
function assetRefPart(
  value: unknown,
  index: 0 | 1,
): unknown {
  if (!Array.isArray(value)) return undefined;
  return value[index];
}

/**
 * Character bookkeeping reconstructed from a streamed database, used to
 * report which characters are affected by missing cold-storage entries.
 * Only a bounded subset of the character record is retained; chat bodies
 * are never buffered beyond the position-0 cold-storage marker.
 */
export interface ColdStorageChatCharacter {
  chaId: string;
  name: string;
  coldstorage?: string;
  coldStoragedChats?: string[];
  chats: Array<{ message: Array<{ data: string }> }>;
}

/**
 * Streaming state shared by backup export and restore: which cold-storage
 * keys the database references, which chat belongs to which character, and
 * the per-character cold-storage summary used by confirmation dialogs.
 */
export interface StreamingColdStorageInventory {
  referencedColdStorageKeys: Set<string>;
  chatOwners: Map<string, string>;
  coldStorageCharacters: Map<string, ColdStorageChatCharacter>;
}

export function createStreamingColdStorageInventory(): StreamingColdStorageInventory {
  return {
    referencedColdStorageKeys: new Set(),
    chatOwners: new Map(),
    coldStorageCharacters: new Map(),
  };
}

/**
 * Export-side streaming inventory. It combines bounded cold-storage reference
 * tracking with asset selection and records which referenced cold payloads
 * could actually be emitted.
 */
export class StreamingBackupExportInventory implements StreamingColdStorageInventory {
  readonly referencedColdStorageKeys: Set<string> = new Set<string>();
  readonly chatOwners: Map<string, string> = new Map<string, string>();
  readonly coldStorageCharacters: Map<string, ColdStorageChatCharacter> =
    new Map<string, ColdStorageChatCharacter>();
  readonly assetMap: BackupAssetMap = new Map();
  readonly exportedColdStorageKeys: Set<string> = new Set<string>();
  readonly unavailableColdStorageKeys: Set<string> = new Set<string>();
  readonly #scope: BackupAssetScope;

  constructor(scope: BackupAssetScope) {
    this.#scope = scope;
  }

  collect(record: LegacyBackupSqlRecord): void {
    collectStreamingInventoryRecord(this, record, {
      scope: this.#scope,
      assetMap: this.assetMap,
    });
  }

  markColdStorageExported(key: string): void {
    this.exportedColdStorageKeys.add(key);
    this.unavailableColdStorageKeys.delete(key);
  }

  markColdStorageUnavailable(key: string): void {
    this.unavailableColdStorageKeys.add(key);
  }

  finalizeUnavailableColdStorageKeys(): ReadonlySet<string> {
    const referencedKeys: string[] = Array.from(this.referencedColdStorageKeys);
    for (let index: number = 0; index < referencedKeys.length; index += 1) {
      const key: string = referencedKeys[index];
      if (!this.exportedColdStorageKeys.has(key)) {
        this.unavailableColdStorageKeys.add(key);
      }
    }
    return this.unavailableColdStorageKeys;
  }
}

export interface StreamingInventoryCollectOptions {
  /**
   * When set (backup export), asset metadata for the requested scope is
   * collected into `assetMap`. Restore paths omit this.
   */
  scope?: BackupAssetScope;
  assetMap?: BackupAssetMap;
  coldStorageHeader?: string;
}

function collectColdStoragedChatKeys(raw: unknown): string[] {
  const keys: string[] = [];
  if (!Array.isArray(raw)) return keys;
  for (const key of raw) {
    if (typeof key === "string") keys.push(key);
  }
  return keys;
}

function collectCharacterInventory(
  inventory: StreamingColdStorageInventory,
  record: CharacterRecord,
): void {
  const data = parseRecordView(record.data);
  const coldstorage =
    typeof data?.coldstorage === "string" ? data.coldstorage : undefined;
  const coldStoragedChats = collectColdStoragedChatKeys(
    data?.coldStoragedChats,
  );
  if (coldstorage) inventory.referencedColdStorageKeys.add(coldstorage);
  for (const key of coldStoragedChats) {
    inventory.referencedColdStorageKeys.add(key);
  }

  inventory.coldStorageCharacters.set(record.id, {
    chaId: record.id,
    name: typeof data?.name === "string" ? data.name : "Unknown Character",
    coldstorage,
    coldStoragedChats,
    chats: [],
  });
}

function collectFirstMessageInventory(
  inventory: StreamingColdStorageInventory,
  record: MessageRecord,
  coldStorageHeader: string,
): void {
  const firstMessage = parseRecordView(record.data);
  if (
    typeof firstMessage?.data !== "string" ||
    !firstMessage.data.startsWith(coldStorageHeader)
  ) {
    return;
  }

  const key = firstMessage.data.slice(coldStorageHeader.length);
  if (!key) return;
  inventory.referencedColdStorageKeys.add(key);
  const owner = inventory.chatOwners.get(record.chatId);
  const character = owner
    ? inventory.coldStorageCharacters.get(owner)
    : undefined;
  character?.chats.push({ message: [{ data: firstMessage.data }] });
}

/**
 * Feeds one streamed database record into the inventory. Records are read
 * without copying their `data` payloads; only a filtered copy of each
 * character's `coldStoragedChats` string list is retained.
 */
export function collectStreamingInventoryRecord(
  inventory: StreamingColdStorageInventory,
  record: LegacyBackupSqlRecord,
  options: StreamingInventoryCollectOptions = {},
): void {
  const coldStorageHeader = options.coldStorageHeader ?? COLD_STORAGE_HEADER;

  if (options.scope) collectAssetRecord(record, options);

  if (record.type === "character") {
    collectCharacterInventory(inventory, record);
    return;
  }

  if (record.type === "chat") {
    inventory.chatOwners.set(record.id, record.characterId);
    return;
  }

  if (record.type !== "message" || record.position !== 0) return;
  collectFirstMessageInventory(inventory, record, coldStorageHeader);
}

function addAssetKey(
  assetMap: BackupAssetMap,
  key: unknown,
  category: string,
  name: string,
): void {
  if (typeof key === "string" && key.length > 0) {
    assetMap.set(key, { charName: category, assetName: name });
  }
}

function collectPersonaAssets(assetMap: BackupAssetMap, value: unknown): void {
  if (!Array.isArray(value)) return;
  for (const persona of value) {
    const view = parseRecordView(persona);
    addAssetKey(
      assetMap,
      view?.icon,
      "Persona",
      `${String(view?.name ?? "User")} Icon`,
    );
  }
}

function collectOrderItemAssets(assetMap: BackupAssetMap, value: unknown): void {
  if (!Array.isArray(value)) return;
  for (const item of value) {
    if (!item || typeof item === "string") continue;
    const view = parseRecordView(item);
    if (!view) continue;
    const folder = String(view.name ?? "Folder");
    addAssetKey(assetMap, view.img, "Folder", `${folder} Folder Image`);
    addAssetKey(assetMap, view.imgFile, "Folder", `${folder} Folder Image File`);
  }
}

function collectSettingAssets(
  assetMap: BackupAssetMap,
  scope: BackupAssetScope,
  record: SettingRecord,
): void {
  if (record.key === "personas") {
    collectPersonaAssets(assetMap, record.value);
    return;
  }
  if (record.key === "userIcon") {
    addAssetKey(assetMap, record.value, "User Settings", "User Icon");
    return;
  }
  if (record.key === "customBackground") {
    addAssetKey(assetMap, record.value, "User Settings", "Custom Background");
    return;
  }
  if (scope === "essential" && record.key === "characterOrder") {
    collectOrderItemAssets(assetMap, record.value);
  }
}

function collectRefListAssets(
  assetMap: BackupAssetMap,
  value: unknown,
  characterName: string,
  fallback: string,
): void {
  if (!Array.isArray(value)) return;
  for (const asset of value) {
    addAssetKey(
      assetMap,
      assetRefPart(asset, 1),
      characterName,
      String(assetRefPart(asset, 0) ?? fallback),
    );
  }
}

function collectModuleAssets(
  assetMap: BackupAssetMap,
  scope: BackupAssetScope,
  record: ModuleRecord,
): void {
  const mod = parseRecordView(record.data);
  const moduleName = typeof mod?.name === "string" ? mod.name : "Unknown Module";
  addAssetKey(assetMap, mod?.icon, "Module", `${moduleName} Icon`);
  if (scope !== "all") return;
  collectRefListAssets(assetMap, mod?.assets, "Module", "Asset");
}

function collectPresetAssets(
  assetMap: BackupAssetMap,
  scope: BackupAssetScope,
  record: PresetRecord,
): void {
  if (scope !== "essential") return;
  const preset = parseRecordView(record.data);
  addAssetKey(
    assetMap,
    preset?.image,
    "Preset",
    `${typeof preset?.name === "string" ? preset.name : "Preset"} Preset Image`,
  );
}

function collectVitsAssets(
  assetMap: BackupAssetMap,
  data: InventoryRecordView | null,
  characterName: string,
): void {
  const vits = parseRecordView(data?.vits);
  const vitsFiles = vits ? parseRecordView(vits.files) : null;
  for (const [name, key] of Object.entries(vitsFiles ?? {})) {
    addAssetKey(assetMap, key, characterName, name);
  }
}

function collectCcAssets(
  assetMap: BackupAssetMap,
  data: InventoryRecordView | null,
  characterName: string,
): void {
  const ccAssets = data?.ccAssets;
  if (!Array.isArray(ccAssets)) return;
  for (const asset of ccAssets) {
    const assetRecord = parseRecordView(asset);
    addAssetKey(
      assetMap,
      assetRecord?.uri,
      characterName,
      typeof assetRecord?.name === "string" ? assetRecord.name : "Asset",
    );
  }
}

function collectCharacterAssets(
  assetMap: BackupAssetMap,
  scope: BackupAssetScope,
  record: CharacterRecord,
): void {
  const data = parseRecordView(record.data);
  const characterName =
    typeof data?.name === "string" ? data.name : "Unknown Character";
  addAssetKey(
    assetMap,
    data?.image,
    characterName,
    scope === "essential" ? "Profile Image" : "Main Image",
  );
  if (scope !== "all") return;

  collectRefListAssets(assetMap, data?.emotionImages, characterName, "Emotion");

  if (data?.type === "group") return;
  collectRefListAssets(
    assetMap,
    data?.additionalAssets,
    characterName,
    "Asset",
  );

  collectVitsAssets(assetMap, data, characterName);
  collectCcAssets(assetMap, data, characterName);
}

function collectAssetRecord(
  record: LegacyBackupSqlRecord,
  options: StreamingInventoryCollectOptions,
): void {
  const assetMap = options.assetMap;
  const scope = options.scope;
  if (!assetMap || !scope) return;

  if (record.type === "setting") {
    collectSettingAssets(assetMap, scope, record);
    return;
  }

  if (record.type === "module") {
    collectModuleAssets(assetMap, scope, record);
    return;
  }

  if (record.type === "preset") {
    collectPresetAssets(assetMap, scope, record);
    return;
  }

  if (record.type === "character") {
    collectCharacterAssets(assetMap, scope, record);
  }
}