import { z } from "zod";
import type { Database } from "../../shared/protocol/domain/legacy/database.ts";
import { jsonValueSchema } from "./domainSchemas.ts";
import { emptyTypedObject, withProperty } from "./fieldProjection.ts";
import { databaseBase } from "./legacyDatabaseBase.ts";

const legacyDatabaseSnapshotSchema = z.object({}).catchall(jsonValueSchema);

/**
 * Validates and decodes a legacy database snapshot object from storage.
 * 저장소에서 읽은 레거시 데이터베이스 스냅샷 객체를 검증하고 디코딩한다.
 */
export function decodeDatabaseSnapshot(value: unknown): Database {
  const parsed = legacyDatabaseSnapshotSchema.parse(value);
  let database = emptyTypedObject(databaseBase());
  for (const [key, cell] of Object.entries(parsed)) {
    database = withProperty(database, key, cell);
  }
  return database;
}
