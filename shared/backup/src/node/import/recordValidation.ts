import type { LegacyBackupSqlRecord } from "../../format/legacyRecords.ts";
import type { Manifest } from "../../stream/databaseBackup.ts";

export const DATABASE_RECORD_TYPES: readonly LegacyBackupSqlRecord["type"][] =
  [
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
  ];

export function isSupportedDatabaseRecord(record: unknown): boolean {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    return false;
  }

  const recordType = "type" in record ? record.type : undefined;
  if (typeof recordType !== "string") return false;
  return DATABASE_RECORD_TYPES.some((candidate) => candidate === recordType);
}

export function parseBackupRecordType(
  type: string,
): LegacyBackupSqlRecord["type"] | null {
  const match = DATABASE_RECORD_TYPES.find((candidate) => candidate === type);
  return match ?? null;
}

export interface DatabaseImportState {
  mode: "unknown" | "legacy" | "stream";
  expectedFragmentIndex: number;
  recordCount: number;
  counts: Record<string, number>;
  sourceRevision: number | null;
  manifest: Manifest | null;
}

function acceptFirstRecordMeta(record: LegacyBackupSqlRecord): number {
  const metaRecord = record.type === "meta" ? record : null;
  const recordFormatVersion: unknown = metaRecord?.formatVersion;
  if (
    !metaRecord ||
    recordFormatVersion !== 1 ||
    !Number.isSafeInteger(metaRecord.revision) ||
    metaRecord.revision < 0
  ) {
    throw new Error(
      "Portable database stream must begin with valid metadata",
    );
  }

  return metaRecord.revision;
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