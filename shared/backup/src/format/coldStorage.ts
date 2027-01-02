export { isColdStorageBackupData } from "../boundaries/formatValues.ts";

export const COLD_STORAGE_HEADER = "\uEF01COLDSTORAGE\uEF01";
export const COLD_STORAGE_BACKUP_RE =
  /^(?:coldstorage[\\/_])?([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\.json$/;

export function getColdStorageBackupName(key: string): string {
  return `coldstorage_${key}.json`;
}

export function getColdStorageBackupKey(name: string): string | null {
  const normalized = name.replace(/\\\\/g, "/");
  return COLD_STORAGE_BACKUP_RE.exec(normalized)?.[1] ?? null;
}
