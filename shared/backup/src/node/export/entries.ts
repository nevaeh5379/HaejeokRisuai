import type { LocalBackupProgress } from "../../protocol/api.ts";
import type { LoadColdStorageExportValueResult } from "../../boundaries/nodeBackup.ts";
import {
  getColdStorageBackupKey,
  getColdStorageBackupName,
} from "../../format/coldStorage.ts";
import type { BackupEntrySource } from "./stream.ts";

export type { LoadColdStorageExportValueResult };

const SHARED_TEXT_ENCODER = new TextEncoder();

export interface OpenBackupStorageEntryResult {
  exists: boolean;
  source?: BackupEntrySource | null;
  size?: number;
}

export type BackupStorageExportStage = "assets" | "inlays";

export interface StreamBackupStorageEntriesOptions {
  stage: BackupStorageExportStage;
  keys: readonly string[];
  open(key: string): Promise<OpenBackupStorageEntryResult>;
  writeEntry(
    name: string,
    source: BackupEntrySource,
    size: number,
  ): Promise<void>;
  onProgress?: (progress: LocalBackupProgress) => void;
}

export interface StreamColdStorageExportEntriesOptions {
  keys: readonly string[];
  load(key: string): Promise<LoadColdStorageExportValueResult>;
  writeEntry(
    name: string,
    source: BackupEntrySource,
    size: number,
  ): Promise<void>;
  onProgress?: (progress: LocalBackupProgress) => void;
}

export function coldStorageExportEntryName(key: string): string {
  const name = getColdStorageBackupName(key);
  if (getColdStorageBackupKey(name) !== key) {
    throw new Error(`Invalid cold storage backup key '${key}'`);
  }

  return name;
}

export async function streamColdStorageExportEntries(
  options: StreamColdStorageExportEntriesOptions,
): Promise<void> {
  const { keys, load, writeEntry, onProgress } = options;
  onProgress?.({ stage: "coldStorage", current: 0, total: keys.length });

  for (let index = 0; index < keys.length; index++) {
    const key = keys[index];
    const loaded = await load(key);
    if (!loaded.exists) continue;
    const serialized = JSON.stringify(loaded.value);
    if (typeof serialized !== "string") {
      throw new Error(
        `Cold storage backup payload is not serializable: ${key}`,
      );
    }

    const data = SHARED_TEXT_ENCODER.encode(serialized);
    await writeEntry(coldStorageExportEntryName(key), data, data.byteLength);
    onProgress?.({
      stage: "coldStorage",
      current: index + 1,
      total: keys.length,
    });
  }
}
interface StreamableEntry {
  source: BackupEntrySource;
  size: number;
}

function requireStreamableEntry(
  opened: OpenBackupStorageEntryResult,
  key: string,
  stage: BackupStorageExportStage,
): StreamableEntry {
  if (
    !opened.source ||
    !Number.isSafeInteger(opened.size) ||
    Number(opened.size) < 0
  ) {
    const label = stage === "inlays" ? "inlay" : "asset";
    throw new Error(`Backup ${label} is not streamable: ${key}`);
  }
  return { source: opened.source, size: Number(opened.size) };
}

export async function streamBackupStorageEntries(
  options: StreamBackupStorageEntriesOptions,
): Promise<void> {
  const { stage, keys, open, writeEntry, onProgress } = options;
  if (stage === "assets" || keys.length > 0) {
    onProgress?.({ stage, current: 0, total: keys.length });
  }

  for (let index = 0; index < keys.length; index++) {
    const key = keys[index];
    const opened = await open(key);
    if (!opened.exists) continue;
    const entry = requireStreamableEntry(opened, key, stage);
    await writeEntry(key, entry.source, entry.size);
    onProgress?.({
      stage,
      current: index + 1,
      total: keys.length,
    });
  }
}
