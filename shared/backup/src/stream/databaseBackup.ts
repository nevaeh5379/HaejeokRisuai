import { z } from "zod";
import type { LegacyBackupSqlRecord } from "../format/legacyRecords.ts";

export const PREFIX = "database.stream/";
export const MAX_FRAGMENT_RECORDS = 256;
export const MANIFEST_NAME = `${PREFIX}manifest.risudat`;
export const DB_STREAM_VERSION = "1.1" as const;

export type BackupRecord = LegacyBackupSqlRecord;

const backupMetaRecordSchema = z.looseObject({
  type: z.literal("meta"),
  formatVersion: z.literal(1),
  revision: z.number(),
});
const backupAuthorNoteRecordSchema = z.looseObject({
  type: z.literal("author-note"),
  data: z.object({
    id: z.string(),
    name: z.string(),
    content: z.string(),
    contentHash: z.string(),
    updatedAt: z.number(),
  }),
});
const backupAuthorNoteSettingsRecordSchema = z.looseObject({
  type: z.literal("author-note-settings"),
  allowScriptWrite: z.boolean(),
});
const backupKeyValueRecordSchema = z.looseObject({
  type: z.literal("setting"),
  key: z.string(),
  value: z.unknown(),
});
const backupPluginStorageRecordSchema = z.looseObject({
  type: z.literal("plugin-storage"),
  key: z.string(),
  value: z.unknown(),
});
const backupPluginRecordSchema = z.looseObject({
  type: z.literal("plugin"),
  position: z.number(),
  id: z.string(),
  data: z.unknown(),
  script: z.string(),
});
const backupPositionedRecordSchema = z.looseObject({
  type: z.enum(["module", "preset", "character"]),
  position: z.number(),
  id: z.string(),
  data: z.unknown(),
});
const backupChatRecordSchema = z.looseObject({
  type: z.literal("chat"),
  characterId: z.string(),
  position: z.number(),
  id: z.string(),
  data: z.unknown(),
});
const backupBranchRecordSchema = z.looseObject({
  type: z.literal("branch"),
  chatId: z.string(),
  data: z.unknown(),
});
const backupActiveBranchRecordSchema = z.looseObject({
  type: z.literal("active-branch"),
  chatId: z.string(),
  branchId: z.string(),
});
const backupMessageRecordSchema = z.looseObject({
  type: z.literal("message"),
  chatId: z.string(),
  id: z.string(),
  position: z.number(),
  parentMessageId: z.string().optional(),
  originBranchId: z.string(),
  data: z.unknown(),
});

/** Validates every portable database record variant. */
const backupRecordSchema = z.union([
  backupMetaRecordSchema,
  backupAuthorNoteRecordSchema,
  backupAuthorNoteSettingsRecordSchema,
  backupKeyValueRecordSchema,
  backupPluginStorageRecordSchema,
  backupPluginRecordSchema,
  backupPositionedRecordSchema,
  backupChatRecordSchema,
  backupBranchRecordSchema,
  backupActiveBranchRecordSchema,
  backupMessageRecordSchema,
]);

export interface LegacyFragment {
  format: "risu-portable-database-fragment";
  version: 1;
  index: number;
  records: BackupRecord[];
}

export interface LegacyManifest {
  format: "risu-portable-database-stream";
  version: 1;
  complete: true;
  revision: number;
  totalFragments: number;
  totalRecords: number;
  counts: Manifest["counts"];
}

/** A bounded batch of records, not a complete database snapshot. */
export interface Fragment {
  format: "haejeok-stream-fragment";
  index: number;
  records: BackupRecord[];
}

/** The summary written after all database record batches. */
export interface Manifest {
  format: "haejeok-stream-manifest";
  revision: number;
  totalFragments: number;
  totalRecords: number;
  counts: Partial<Record<BackupRecord["type"], number>>;
  version: typeof DB_STREAM_VERSION;
}

export interface ReadFragmentOptions {
  expectedIndex?: number;
}

function isPositiveInteger(value: unknown): boolean {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value > 0
  );
}

function parsePositiveInteger(value: unknown): number | null {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value <= 0
  ) {
    return null;
  }
  return value;
}

function parseNonNegativeInteger(value: unknown): number | null {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    return null;
  }
  return value;
}

const supportedRecordTypes: readonly BackupRecord["type"][] = [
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


function parseCounts(value: unknown): Manifest["counts"] | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const counts: Manifest["counts"] = {};
  for (const [type, count] of Object.entries(value)) {
    const parsedCount = parseNonNegativeInteger(count);
    if (parsedCount === null) return null;
    const match = supportedRecordTypes.find(
      (candidate) => candidate === type,
    );
    if (match !== undefined) {
      counts[match] = parsedCount;
    } else if (parsedCount !== 0) {
      return null;
    }
  }
  return counts;
}

function parseRecordBatch(value: unknown): BackupRecord[] | null {
  if (!Array.isArray(value)) return null;
  if (value.length === 0 || value.length > MAX_FRAGMENT_RECORDS) return null;
  const records: BackupRecord[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const parsed = backupRecordSchema.safeParse(value[index]);
    if (!parsed.success) return null;
    records.push(parsed.data);
  }
  return records;
}

function isFragmentFormat(value: object): boolean {
  if (!("format" in value)) return false;
  const format = value.format;
  if (format === "haejeok-stream-fragment") {
    // Version 1.1 belongs to the manifest; fragments carry no version field.
    return !("version" in value);
  }
  if (format === "risu-portable-database-fragment") {
    return ("version" in value) && value.version === 1;
  }
  return false;
}

function parseFragmentFields(
  value: object,
  expectedIndex: number | undefined,
): Fragment | null {
  if (!("index" in value) || !("records" in value)) return null;
  const index = parsePositiveInteger(value.index);
  if (index === null) return null;
  if (expectedIndex !== undefined && index !== expectedIndex) return null;
  const records = parseRecordBatch(value.records);
  if (records === null) return null;
  // Normalize legacy envelopes without duplicating the bounded record array.
  return Fragment.create(index, records);
}

function isManifestFormat(value: object): boolean {
  if (!("format" in value)) return false;
  const format = value.format;
  if (format === "haejeok-stream-manifest") {
    return (
      ("version" in value) &&
      value.version === DB_STREAM_VERSION &&
      (!("complete" in value) || value.complete === true)
    );
  }
  if (format === "risu-portable-database-stream") {
    return (
      ("version" in value) &&
      value.version === 1 &&
      ("complete" in value) &&
      value.complete === true
    );
  }
  return false;
}

function parseManifestFields(value: object): Manifest | null {
  if (
    !("revision" in value) ||
    !("totalFragments" in value) ||
    !("totalRecords" in value) ||
    !("counts" in value)
  ) {
    return null;
  }
  const revision = parseNonNegativeInteger(value.revision);
  const totalFragments = parsePositiveInteger(value.totalFragments);
  const totalRecords = parsePositiveInteger(value.totalRecords);
  if (revision === null || totalFragments === null || totalRecords === null) {
    return null;
  }
  const counts = parseCounts(value.counts);
  if (counts === null) return null;
  return Manifest.create({
    revision,
    totalFragments,
    totalRecords,
    counts,
  });
}

export const Fragment = {
  name(index: number): string {
    if (!isPositiveInteger(index)) {
      throw new TypeError("Database backup fragment index must be positive");
    }

    return `${PREFIX}${String(index).padStart(12, "0")}.risudat`;
  },

  parseName(name: string): number | null {
    const match = /^database\.stream\/([0-9]{12})\.risudat$/.exec(name);
    if (!match) return null;
    const index = Number(match[1]);
    return isPositiveInteger(index) ? index : null;
  },

  /** Builds the envelope without copying record payloads. */
  create(index: number, records: BackupRecord[]): Fragment {
    if (!isPositiveInteger(index)) {
      throw new TypeError("Database backup fragment index must be positive");
    }

    if (records.length === 0 || records.length > MAX_FRAGMENT_RECORDS) {
      throw new TypeError("Database backup fragment record count is invalid");
    }

    return { format: "haejeok-stream-fragment", index, records };
  },

  /** Restore consumers validate individual records and sequencing. */
  read(
    value: unknown,
    { expectedIndex }: ReadFragmentOptions = {},
  ): Fragment | null {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return null;
    }
    if (!isFragmentFormat(value)) return null;
    return parseFragmentFields(value, expectedIndex);
  },
};

export const Manifest = {
  name: MANIFEST_NAME,

  create(
    summary: Pick<
      Manifest,
      "revision" | "totalFragments" | "totalRecords" | "counts"
    >,
  ): Manifest {
    return {
      format: "haejeok-stream-manifest",
      revision: summary.revision,
      totalFragments: summary.totalFragments,
      totalRecords: summary.totalRecords,
      counts: summary.counts,
      version: DB_STREAM_VERSION,
    };
  },

  /** Restore consumers reconcile the summary with received records. */
  read(value: unknown): Manifest | null {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return null;
    }
    if (!isManifestFormat(value)) return null;
    return parseManifestFields(value);
  },
};
