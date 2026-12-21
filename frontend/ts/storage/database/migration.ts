import type { Database } from "@risuai/protocol/domain/legacy/database.ts";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";
import { z } from "zod";
import { normalizeDatabaseDefaults } from "./databaseDefaults";
import { restoreUpstreamPluginStorage } from "@risuai/backup-core/upstreamPluginStorage";
import { getColdStorageItem } from "../../process/coldstorage/coldstorage.svelte";
import { decodeRisuSave } from "../backup/risuSave";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { isTauri } from "../../core/platform";
import { forageStorage } from "../../core/globalApi.svelte";

/**
 * Checks for a legacy database.bin in local storage and offers migration
 * to the SQL backend. This is the *only* place that reads database.bin —
 * the rest of the app is SQL-only.
 *
 * Returns the migrated Database (if migration happened) or null.
 */
export interface LegacyDatabaseStats {
  characterCount: number;
  chatCount: number;
  presetCount: number;
  moduleCount: number;
  username?: string;
}

export interface LegacyDatabaseInfo {
  source: "local_file" | "opfs" | "uploaded";
  path?: string;
  size?: number;
  db: Database;
  stats: LegacyDatabaseStats;
}

const legacyDatabaseSchema = z.custom<Database>(
  (value) =>
    value !== null && typeof value === "object" && !Array.isArray(value),
);

function readObjectProperty(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object") return undefined;
  return objectProperty(value, key);
}

function countArrayLength(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

function countCharacterChats(characters: unknown): number {
  if (!Array.isArray(characters)) return 0;
  let chatCount = 0;
  for (const character of characters) {
    chatCount += countArrayLength(readObjectProperty(character, "chats"));
  }
  return chatCount;
}

export function extractDatabaseStats(legacyDb: Database): LegacyDatabaseStats {
  const characters = objectProperty(legacyDb, "characters");
  const username = objectProperty(legacyDb, "username");

  return {
    characterCount: countArrayLength(characters),
    chatCount: countCharacterChats(characters),
    presetCount: countArrayLength(objectProperty(legacyDb, "botPresets")),
    moduleCount: countArrayLength(objectProperty(legacyDb, "modules")),
    username: typeof username === "string" ? username : undefined,
  };
}

interface DetectedLegacyFile {
  bytes: Uint8Array;
  path: string;
}

async function detectTauriLegacyBytes(): Promise<DetectedLegacyFile | null> {
  const { exists } = await import("@tauri-apps/plugin-fs");
  const { appDataDir, join } = await import("@tauri-apps/api/path");
  const appDir = await appDataDir();
  const candidatePaths = [
    await join(appDir, "database/database.bin"),
    await join(appDir, "save/database/database.bin"),
    await join(appDir, "save/database.bin"),
  ];
  for (const p of candidatePaths) {
    if (!(await exists(p))) continue;
    const { convertFileSrc } = await import("@tauri-apps/api/core");
    const response = await fetch(convertFileSrc(p));
    if (!response.ok) continue;
    return {
      bytes: new Uint8Array(await response.arrayBuffer()),
      path: p,
    };
  }
  return null;
}

async function detectOpfsLegacyBytes(): Promise<DetectedLegacyFile | null> {
  const candidates = [
    "database/database.bin",
    "save/database/database.bin",
    "save/database.bin",
  ];
  for (const key of candidates) {
    const item: unknown = await forageStorage.getItem(key);
    if (item instanceof Uint8Array && item.length > 0) {
      return { bytes: item, path: key };
    }
  }
  return null;
}

/**
 * Checks for a legacy database.bin in local storage and returns its info if found.
 */
export async function detectLocalLegacyDatabase(): Promise<LegacyDatabaseInfo | null> {
  let detected: DetectedLegacyFile | null = null;
  let source: "local_file" | "opfs" = "opfs";
  try {
    if (isTauri) {
      source = "local_file";
      detected = await detectTauriLegacyBytes();
    } else {
      source = "opfs";
      detected = await detectOpfsLegacyBytes();
    }
  } catch (error) {
    console.error("Local legacy database detection failed:", error);
  }

  if (!detected || detected.bytes.length === 0) return null;

  return parseLegacyDatabaseBytes(detected.bytes, source, detected.path);
}

/**
 * Parses raw bytes into a LegacyDatabaseInfo.
 */
export async function parseLegacyDatabaseBytes(
  bytes: Uint8Array,
  source: "local_file" | "opfs" | "uploaded" = "uploaded",
  path?: string,
): Promise<LegacyDatabaseInfo | null> {
  try {
    const decoded = legacyDatabaseSchema.safeParse(
      await decodeRisuSave(bytes),
    );
    if (!decoded.success) return null;
    const legacyDb = decoded.data;
    legacyDb.pluginCustomStorage = await restoreUpstreamPluginStorage(
      legacyDb.pluginCustomStorage,
      getColdStorageItem,
    );
    const stats = extractDatabaseStats(legacyDb);
    return {
      source,
      path,
      size: bytes.byteLength,
      db: legacyDb,
      stats,
    };
  } catch (error) {
    console.error("Failed to parse legacy database bytes:", error);
    return null;
  }
}

/**
 * Checks for a legacy database.bin in local storage and offers migration
 * to the SQL backend. This is called during bootstrap if SQL DB is empty.
 */
export async function checkAndMigrateLegacyDatabase(
  storage: ISqlStorage,
): Promise<Database | null> {
  void storage;
  const info = await detectLocalLegacyDatabase();
  if (!info || info.stats.characterCount === 0) return null;

  return info.db;
}

/**
 * Performs the full migration: replaces the SQL database with the legacy
 * data and marks the legacy file as migrated.
 */
export async function migrateLegacyDatabase(
  storage: ISqlStorage,
  legacyDb: Database,
  onProgress?: (status: string) => void,
  markMigrated = true,
): Promise<boolean> {
  try {
    onProgress?.("Migrating data to SQL storage...");
    normalizeDatabaseDefaults(legacyDb);
    if (objectProperty(legacyDb, "pluginCustomStorage") == null) {
      legacyDb.pluginCustomStorage = {};
    }
    const replaced = await storage.replace(legacyDb, onProgress);
    if (!replaced) {
      throw new Error("SQL storage rejected the migrated database");
    }

    onProgress?.("Migration complete");

    if (markMigrated) await markLegacyAsMigrated();

    return true;
  } catch (error) {
    console.error("Legacy migration failed:", error);
    return false;
  }
}

/**
 * Marks legacy files as migrated in Tauri local file storage.
 * Tauri 로컬 파일 저장소에서 레거시 파일을 마이그레이션됨으로 표시합니다.
 */
async function markTauriLegacyMigrated(): Promise<void> {
  const { rename, exists } = await import("@tauri-apps/plugin-fs");
  const { appDataDir, join } = await import("@tauri-apps/api/path");
  const appDir = await appDataDir();
  const candidatePaths = [
    await join(appDir, "database/database.bin"),
    await join(appDir, "save/database/database.bin"),
    await join(appDir, "save/database.bin"),
  ];
  for (const dbPath of candidatePaths) {
    if (await exists(dbPath)) await rename(dbPath, `${dbPath}.migrated`);
  }
}

/**
 * Marks legacy browser storage keys as migrated.
 * 브라우저 저장소의 레거시 키를 마이그레이션됨으로 표시합니다.
 */
async function markBrowserLegacyMigrated(): Promise<void> {
  const candidates = [
    "database/database.bin",
    "save/database/database.bin",
    "save/database.bin",
  ];
  for (const key of candidates) {
    const data: unknown = await forageStorage.getItem(key);
    if (!(data instanceof Uint8Array)) continue;
    await forageStorage.setItem(`${key}.migrated`, data);
    await forageStorage.removeItem(key);
  }
}

export async function markLegacyAsMigrated(): Promise<void> {
  try {
    if (isTauri) {
      await markTauriLegacyMigrated();
    } else {
      await markBrowserLegacyMigrated();
    }
  } catch (error) {
    console.error("Failed to mark legacy as migrated:", error);
  }
}
