import { z } from "zod";
import { matchesSupportedDatabaseRecord } from "../../boundaries/formatValues.ts";
import type { LegacyBackupSqlRecord } from "../../format/legacyRecords.ts";
import type { Manifest } from "../../stream/databaseBackup.ts";

const DATABASE_RECORD_TYPE_TUPLE = [
  "meta",
  "author-note",
  "author-note-settings",
  "setting",
  "plugin-storage",
  "plugin",
  "module",
  "preset",
  "character",
  "chat",
  "branch",
  "active-branch",
  "message",
] as const satisfies readonly LegacyBackupSqlRecord["type"][];

export const DATABASE_RECORD_TYPES: readonly LegacyBackupSqlRecord["type"][] =
  DATABASE_RECORD_TYPE_TUPLE;

const databaseRecordTypeSchema = z.enum(DATABASE_RECORD_TYPE_TUPLE);
const supportedDatabaseRecordSchema = z.object({
  type: databaseRecordTypeSchema,
});

/**
 * Checks whether a candidate value is an object carrying a supported backup record type.
 * 후보 값이 지원되는 백업 레코드 타입을 가진 객체인지 확인한다.
 *
 * @param record - Candidate backup record value. 검사할 백업 레코드 후보 값.
 * @returns `true` when `record.type` matches {@link DATABASE_RECORD_TYPES}. `record.type`이 {@link DATABASE_RECORD_TYPES}에 포함되면 `true`.
 */
export const isSupportedDatabaseRecord = (
  record: Parameters<typeof matchesSupportedDatabaseRecord>[1],
): boolean => matchesSupportedDatabaseRecord(supportedDatabaseRecordSchema, record);

/**
 * Parses a raw string as a supported backup record type.
 * 원시 문자열을 지원되는 백업 레코드 타입으로 파싱한다.
 *
 * @param type - Raw record type string. 원시 레코드 타입 문자열.
 * @returns Validated record type, or `null` when unsupported. 검증된 레코드 타입, 또는 미지원 시 `null`.
 */
export function parseBackupRecordType(
  type: string,
): LegacyBackupSqlRecord["type"] | null {
  const parsed = databaseRecordTypeSchema.safeParse(type);
  return parsed.success ? parsed.data : null;
}

export interface DatabaseImportState {
  mode: "unknown" | "legacy" | "stream";
  expectedFragmentIndex: number;
  recordCount: number;
  counts: Record<string, number>;
  sourceRevision: number | null;
  manifest: Manifest | null;
}

/**
 * Validates that the first record is a valid `meta` record and returns its revision.
 * 첫 레코드가 유효한 `meta` 레코드인지 검증하고 리비전을 반환한다.
 *
 * @param record - First backup record in the stream. 스트림의 첫 백업 레코드.
 * @returns Validated non-negative source revision. 검증된 비음수 원본 리비전.
 */
function acceptFirstRecordMeta(record: LegacyBackupSqlRecord): number {
  if (
    record.type !== "meta" ||
    !Number.isSafeInteger(record.revision) ||
    record.revision < 0
  ) {
    throw new Error(
      "Portable database stream must begin with valid metadata",
    );
  }

  return record.revision;
}

export function acceptDatabaseRecords(
  state: DatabaseImportState,
  records: readonly LegacyBackupSqlRecord[],
): void {
  let recordCount = state.recordCount;
  let sourceRevision = state.sourceRevision;
  const counts = { ...state.counts };
  for (const record of records) {
    if (!isSupportedDatabaseRecord(record)) {
      throw new Error(
        "Portable database fragment contains an unsupported record",
      );
    }

    if (recordCount === 0) {
      sourceRevision = acceptFirstRecordMeta(record);
    } else if (record.type === "meta") {
      throw new Error("Portable database stream contains duplicate metadata");
    }

    counts[record.type] = (counts[record.type] ?? 0) + 1;
    recordCount++;
  }
  state.recordCount = recordCount;
  state.sourceRevision = sourceRevision;
  state.counts = counts;
}