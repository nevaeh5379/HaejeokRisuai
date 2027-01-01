import { z } from "zod";
import { COLD_STORAGE_HEADER } from "../format/coldStorage.ts";
import type { LegacyBackupSqlRecord } from "../format/legacyRecords.ts";
import type { BackupAssetMap, BackupAssetScope } from "../export/assetScope.ts";

type SettingRecord = Extract<LegacyBackupSqlRecord, { type: "setting" }>;
type ModuleRecord = Extract<LegacyBackupSqlRecord, { type: "module" }>;
type PresetRecord = Extract<LegacyBackupSqlRecord, { type: "preset" }>;
type CharacterRecord = Extract<LegacyBackupSqlRecord, { type: "character" }>;
type MessageRecord = Extract<LegacyBackupSqlRecord, { type: "message" }>;

const assetRefTupleSchema = z.array(z.string()).min(2);

const characterInventorySchema = z.object({
  name: z.string().optional(),
  image: z.string().optional(),
  type: z.string().optional(),
  coldstorage: z.string().optional(),
  coldStoragedChats: z.array(z.string()).optional(),
  emotionImages: z.array(assetRefTupleSchema).optional(),
  additionalAssets: z.array(assetRefTupleSchema).optional(),
  vits: z
    .object({ files: z.record(z.string(), z.string()).optional() })
    .nullable()
    .optional(),
  ccAssets: z
    .array(
      z.object({
        uri: z.string().optional(),
        name: z.string().optional(),
      }),
    )
    .optional(),
});

const firstMessageInventorySchema = z.object({
  data: z.string().optional(),
});

const moduleInventorySchema = z.object({
  name: z.string().optional(),
  icon: z.string().optional(),
  assets: z.array(assetRefTupleSchema).optional(),
});

const presetInventorySchema = z.object({
  name: z.string().optional(),
  image: z.string().optional(),
});

const personaAssetListSchema = z.array(
  z.object({
    name: z.string().optional(),
    icon: z.string().optional(),
  }),
);

const characterOrderAssetListSchema = z.array(
  z.union([
    z.string(),
    z.object({
      name: z.string().optional(),
      img: z.string().optional(),
      imgFile: z.string().optional(),
    }),
  ]),
);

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
export class StreamingBackupExportInventory
  implements StreamingColdStorageInventory
{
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

function collectCharacterInventory(
  inventory: StreamingColdStorageInventory,
  record: CharacterRecord,
): void {
  const parsed = characterInventorySchema.safeParse(record.data);
  const data = parsed.success ? parsed.data : undefined;
  const coldstorage = data?.coldstorage;
  const coldStoragedChats = data?.coldStoragedChats ?? [];
  if (coldstorage) inventory.referencedColdStorageKeys.add(coldstorage);
  for (const key of coldStoragedChats) {
    inventory.referencedColdStorageKeys.add(key);
  }

  inventory.coldStorageCharacters.set(record.id, {
    chaId: record.id,
    name: data?.name ?? "Unknown Character",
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
  const parsed = firstMessageInventorySchema.safeParse(record.data);
  const text = parsed.success ? parsed.data.data : undefined;
  if (!text || !text.startsWith(coldStorageHeader)) return;

  const key = text.slice(coldStorageHeader.length);
  if (!key) return;
  inventory.referencedColdStorageKeys.add(key);
  const owner = inventory.chatOwners.get(record.chatId);
  const character = owner
    ? inventory.coldStorageCharacters.get(owner)
    : undefined;
  character?.chats.push({ message: [{ data: text }] });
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
  key: string | undefined,
  category: string,
  name: string,
): void {
  if (key && key.length > 0) {
    assetMap.set(key, { charName: category, assetName: name });
  }
}

function collectPersonaSettingAssets(
  assetMap: BackupAssetMap,
  value: SettingRecord["value"],
): void {
  const parsed = personaAssetListSchema.safeParse(value);
  if (!parsed.success) return;
  for (const persona of parsed.data) {
    addAssetKey(
      assetMap,
      persona.icon,
      "Persona",
      `${persona.name ?? "User"} Icon`,
    );
  }
}

function collectOrderSettingAssets(
  assetMap: BackupAssetMap,
  value: SettingRecord["value"],
): void {
  const parsed = characterOrderAssetListSchema.safeParse(value);
  if (!parsed.success) return;
  for (const item of parsed.data) {
    if (typeof item === "string") continue;
    const folder = item.name ?? "Folder";
    addAssetKey(assetMap, item.img, "Folder", `${folder} Folder Image`);
    addAssetKey(
      assetMap,
      item.imgFile,
      "Folder",
      `${folder} Folder Image File`,
    );
  }
}

function collectSettingAssets(
  assetMap: BackupAssetMap,
  scope: BackupAssetScope,
  record: SettingRecord,
): void {
  if (record.key === "personas") {
    collectPersonaSettingAssets(assetMap, record.value);
    return;
  }
  if (record.key === "userIcon" && typeof record.value === "string") {
    addAssetKey(assetMap, record.value, "User Settings", "User Icon");
    return;
  }
  if (record.key === "customBackground" && typeof record.value === "string") {
    addAssetKey(assetMap, record.value, "User Settings", "Custom Background");
    return;
  }
  if (scope === "essential" && record.key === "characterOrder") {
    collectOrderSettingAssets(assetMap, record.value);
  }
}

function collectRefListAssets(
  assetMap: BackupAssetMap,
  items: readonly string[][] | undefined,
  characterName: string,
  fallback: string,
): void {
  if (!items) return;
  for (const asset of items) {
    addAssetKey(assetMap, asset[1], characterName, asset[0] || fallback);
  }
}

function collectModuleAssets(
  assetMap: BackupAssetMap,
  scope: BackupAssetScope,
  record: ModuleRecord,
): void {
  const parsed = moduleInventorySchema.safeParse(record.data);
  const mod = parsed.success ? parsed.data : undefined;
  const moduleName = mod?.name ?? "Unknown Module";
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
  const parsed = presetInventorySchema.safeParse(record.data);
  const preset = parsed.success ? parsed.data : undefined;
  addAssetKey(
    assetMap,
    preset?.image,
    "Preset",
    `${preset?.name ?? "Preset"} Preset Image`,
  );
}

function collectExtraCharacterAssets(
  assetMap: BackupAssetMap,
  data: z.infer<typeof characterInventorySchema>,
  characterName: string,
): void {
  collectRefListAssets(assetMap, data.emotionImages, characterName, "Emotion");
  if (data.type === "group") return;
  collectRefListAssets(assetMap, data.additionalAssets, characterName, "Asset");
  for (const [name, key] of Object.entries(data.vits?.files ?? {})) {
    addAssetKey(assetMap, key, characterName, name);
  }
  for (const asset of data.ccAssets ?? []) {
    addAssetKey(assetMap, asset.uri, characterName, asset.name ?? "Asset");
  }
}

function collectCharacterAssets(
  assetMap: BackupAssetMap,
  scope: BackupAssetScope,
  record: CharacterRecord,
): void {
  const parsed = characterInventorySchema.safeParse(record.data);
  const data = parsed.success ? parsed.data : undefined;
  const characterName = data?.name ?? "Unknown Character";
  addAssetKey(
    assetMap,
    data?.image,
    characterName,
    scope === "essential" ? "Profile Image" : "Main Image",
  );
  if (scope !== "all" || !data) return;
  collectExtraCharacterAssets(assetMap, data, characterName);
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
