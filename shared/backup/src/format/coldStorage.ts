import { z } from "zod";
import { plainObjectSchema } from "./plainObject.ts";

export const COLD_STORAGE_HEADER = "\uEF01COLDSTORAGE\uEF01";
export const COLD_STORAGE_BACKUP_RE =
  /^(?:coldstorage[\\/_])?([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\.json$/;

const coldStorageObjectSchema = z.union([
  z.object({ character: plainObjectSchema }),
  z.object({ message: z.instanceof(Array) }),
]);

const coldStorageBackupDataSchema = z.union([
  z.instanceof(Array),
  coldStorageObjectSchema,
]);

export function getColdStorageBackupName(key: string): string {
  return `coldstorage_${key}.json`;
}

export function getColdStorageBackupKey(name: string): string | null {
  const normalized = String(name).replace(/\\\\/g, "/");
  return COLD_STORAGE_BACKUP_RE.exec(normalized)?.[1] ?? null;
}

/**
 * Checks whether a decoded cold-storage entry matches a character or message backup shape.
 * 디코딩된 콜드 스토리지 항목이 캐릭터 또는 메시지 백업 형태와 일치하는지 확인한다.
 *
 * @param data - Decoded cold-storage JSON payload. 디코딩된 콜드 스토리지 JSON 페이로드.
 * @returns `true` when the payload is an array or carries a `character` or `message` slot. 페이로드가 배열이거나 `character`·`message` 슬롯을 가지면 `true`.
 */
export function isColdStorageBackupData(data: unknown): boolean {
  return coldStorageBackupDataSchema.safeParse(data).success;
}
