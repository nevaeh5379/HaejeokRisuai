import type { Database } from "../../shared/protocol/domain/legacy/database.ts";
import { databaseBase } from "./legacyDatabaseBase.ts";

/**
 * Validates and decodes a legacy database snapshot object from storage.
 * 저장소에서 읽은 레거시 데이터베이스 스냅샷 객체를 검증하고 디코딩한다.
 */
export function decodeDatabaseSnapshot(value: unknown): Database {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("Database snapshot must be an object");
  }
  const empty = databaseBase();
  for (const key of Object.keys(empty)) {
    Reflect.deleteProperty(empty, key);
  }
  return { ...empty, ...value };
}
