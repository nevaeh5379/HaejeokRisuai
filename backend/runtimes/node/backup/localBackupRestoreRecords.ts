import { restoreRecordSchema, type RestoreRecord } from "../../../../shared/protocol/domain/restoreRecord.ts";
import type { StorageSyncSqlRecord } from "../sync/storageSyncSqlRecords.ts";

/** Converts a sync record to a validated domain write at import. 동기화 레코드를 가져올 때 검증된 도메인 쓰기로 변환한다. */
export function parseRestoreRecord(record: StorageSyncSqlRecord): RestoreRecord {
  return restoreRecordSchema.parse(record);
}
