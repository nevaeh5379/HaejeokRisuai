import { z } from "zod";
import type { Database } from "../../shared/protocol/domain/legacy/database.ts";
import { jsonValueSchema } from "./domainSchemas.ts";
import { emptyTypedObject, withProperty } from "./fieldProjection.ts";
import { databaseBase } from "./legacyDatabaseBase.ts";

const legacyDatabaseSnapshotSchema = z.object({}).catchall(jsonValueSchema);

/**
 * Validates a legacy database snapshot object and returns it with the concrete
 * legacy database type.
 * 레거시 데이터베이스 스냅샷 객체를 검증하고 구체적인 레거시 데이터베이스 타입으로 반환합니다.
 *
 * @param value - Decoded snapshot object from storage. 저장소에서 디코딩된 스냅샷 객체입니다.
 * @returns The typed legacy database snapshot. 타입이 지정된 레거시 데이터베이스 스냅샷입니다.
 */
export function decodeDatabaseSnapshot(value: unknown): Database {
  const parsed = legacyDatabaseSnapshotSchema.parse(value);
  let database = emptyTypedObject(databaseBase());
  for (const [key, cell] of Object.entries(parsed)) {
    database = withProperty(database, key, cell);
  }
  return database;
}
