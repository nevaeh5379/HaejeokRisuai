import { z } from "zod";
import {
  authorNoteRecordSchema,
  branchRecordSchema,
  pluginStorageValueSchema,
} from "../../../protocol/domain/restoreRecord.ts";
import {
  characterDataSchema,
  chatDataSchema,
  messageDataSchema,
  moduleDataSchema,
  pluginDataSchema,
  presetDataSchema,
} from "../../../protocol/domain/recordSchemas.ts";
import {
  nonNegativeSafeIntegerSchema,
  positiveSafeIntegerSchema,
} from "../../../protocol/domain/primitives.ts";
import { settingValueSchema } from "../../../protocol/domain/settingSchema.ts";
import type { LegacyBackupSqlRecord } from "../format/legacyRecords.ts";

export const PREFIX = "database.stream/";
export const MAX_FRAGMENT_RECORDS = 256;
export const MANIFEST_NAME = `${PREFIX}manifest.risudat`;
export const DB_STREAM_VERSION = "1.1" as const;

export type BackupRecord = LegacyBackupSqlRecord;

const backupMetaRecordSchema = z.object({
  type: z.literal("meta"),
  formatVersion: z.literal(1),
  revision: z.number(),
});
export const backupAuthorNoteDataSchema = authorNoteRecordSchema;
export type BackupAuthorNoteData = z.infer<typeof backupAuthorNoteDataSchema>;
export type BackupModuleData = z.infer<typeof moduleDataSchema>;
export type BackupPresetData = z.infer<typeof presetDataSchema>;

const backupAuthorNoteRecordSchema = z.object({
  type: z.literal("author-note"),
  data: backupAuthorNoteDataSchema,
});
const backupAuthorNoteSettingsRecordSchema = z.object({
  type: z.literal("author-note-settings"),
  allowScriptWrite: z.boolean(),
});
const backupKeyValueRecordSchema = z.object({
  type: z.literal("setting"),
  key: z.string(),
  value: settingValueSchema.nonoptional(),
});
const backupPluginStorageRecordSchema = z.object({
  type: z.literal("plugin-storage"),
  key: z.string(),
  value: pluginStorageValueSchema,
});
const backupPluginRecordSchema = z.object({
  type: z.literal("plugin"),
  position: z.number(),
  id: z.string(),
  data: pluginDataSchema,
  script: z.string(),
});
const backupModuleRecordSchema = z.object({
  type: z.literal("module"),
  position: z.number(),
  id: z.string(),
  data: moduleDataSchema,
});
const backupPresetRecordSchema = z.object({
  type: z.literal("preset"),
  position: z.number(),
  id: z.string(),
  data: presetDataSchema,
});
const backupCharacterRecordSchema = z.object({
  type: z.literal("character"),
  position: z.number(),
  id: z.string(),
  data: characterDataSchema,
});
const backupChatRecordSchema = z.object({
  type: z.literal("chat"),
  characterId: z.string(),
  position: z.number(),
  id: z.string(),
  data: chatDataSchema,
});
export const backupBranchDataSchema = branchRecordSchema;
export type BackupBranchData = z.infer<typeof backupBranchDataSchema>;
const backupBranchRecordSchema = z.object({
  type: z.literal("branch"),
  chatId: z.string(),
  data: backupBranchDataSchema,
});
const backupActiveBranchRecordSchema = z.object({
  type: z.literal("active-branch"),
  chatId: z.string(),
  branchId: z.string(),
});
const backupMessageRecordSchema = z.object({
  type: z.literal("message"),
  chatId: z.string(),
  id: z.string(),
  position: z.number(),
  parentMessageId: z
    .string()
    .nullable()
    .transform((value) => value ?? undefined)
    .optional(),
  originBranchId: z.string(),
  data: messageDataSchema,
});

/** Validates every portable database record variant. */
export const backupRecordSchema = z.discriminatedUnion("type", [
  backupMetaRecordSchema,
  backupAuthorNoteRecordSchema,
  backupAuthorNoteSettingsRecordSchema,
  backupKeyValueRecordSchema,
  backupPluginStorageRecordSchema,
  backupPluginRecordSchema,
  backupModuleRecordSchema,
  backupPresetRecordSchema,
  backupCharacterRecordSchema,
  backupChatRecordSchema,
  backupBranchRecordSchema,
  backupActiveBranchRecordSchema,
  backupMessageRecordSchema,
]);
export type ParsedBackupRecord = z.infer<typeof backupRecordSchema>;

/** Validated fragment whose records carry concrete Zod-inferred payload types. */
export interface ParsedFragment {
  format: "haejeok-stream-fragment";
  index: number;
  records: ParsedBackupRecord[];
}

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

const nonNegativeSafeIntSchema = nonNegativeSafeIntegerSchema;

const positiveSafeIntSchema = positiveSafeIntegerSchema;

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

const supportedRecordTypeSet = new Set<string>(supportedRecordTypes);

const manifestCountsSchema = z
  .record(z.string(), nonNegativeSafeIntSchema)
  .refine(
    (counts) =>
      Object.entries(counts).every(
        ([type, count]) => supportedRecordTypeSet.has(type) || count === 0,
      ),
    { message: "Manifest contains unsupported non-zero record type count" },
  );

const recordBatchSchema = z
  .array(backupRecordSchema)
  .min(1)
  .max(MAX_FRAGMENT_RECORDS);

/**
 * Validates either the current or legacy portable-database stream fragment envelope.
 * 현재 또는 레거시 포터블 데이터베이스 스트림 프래그먼트 엔벨로프를 검증한다.
 */
export const fragmentEnvelopeSchema = z.discriminatedUnion("format", [
  z.object({
    format: z.literal("haejeok-stream-fragment"),
    index: positiveSafeIntSchema,
    records: recordBatchSchema,
  }),
  z.object({
    format: z.literal("risu-portable-database-fragment"),
    version: z.literal(1),
    index: positiveSafeIntSchema,
    records: recordBatchSchema,
  }),
]);

export type FragmentEnvelopeInput = z.infer<typeof fragmentEnvelopeSchema>;

const manifestFieldsShape = {
  revision: nonNegativeSafeIntSchema,
  totalFragments: positiveSafeIntSchema,
  totalRecords: positiveSafeIntSchema,
  counts: manifestCountsSchema,
};

/**
 * Validates either the current or legacy portable-database stream manifest envelope.
 * 현재 또는 레거시 포터블 데이터베이스 스트림 매니페스트 엔벨로프를 검증한다.
 */
export const manifestSchema = z.discriminatedUnion("format", [
  z.object({
    format: z.literal("haejeok-stream-manifest"),
    version: z.literal(DB_STREAM_VERSION),
    complete: z.literal(true).optional(),
    ...manifestFieldsShape,
  }),
  z.object({
    format: z.literal("risu-portable-database-stream"),
    version: z.literal(1),
    complete: z.literal(true),
    ...manifestFieldsShape,
  }),
]);

export type StreamManifestInput = z.infer<typeof manifestSchema>;

function toManifestCounts(rawCounts: Record<string, number>): Manifest["counts"] {
  const counts: Manifest["counts"] = {};
  for (const type of supportedRecordTypes) {
    if (Object.hasOwn(rawCounts, type)) {
      counts[type] = rawCounts[type];
    }
  }
  return counts;
}

/**
 * Converts a validated fragment envelope into a normalized {@link ParsedFragment},
 * returning `null` if `options.expectedIndex` does not match.
 * 검증된 프래그먼트 엔벨로프를 정규화된 {@link ParsedFragment}로 변환하며,
 * `options.expectedIndex`가 불일치하면 `null`을 반환한다.
 *
 * @param parsed - Schema-validated fragment envelope. 스키마 검증을 통과한 프래그먼트 엔벨로프.
 * @param options - Optional expected fragment index check. 선택적 기대 프래그먼트 인덱스 검사.
 * @returns Normalized parsed fragment, or `null` on index mismatch. 정규화된 파싱 프래그먼트 또는 인덱스 불일치 시 `null`.
 */
export function toParsedFragment(
  parsed: FragmentEnvelopeInput,
  options: ReadFragmentOptions = {},
): ParsedFragment | null {
  if (
    options.expectedIndex !== undefined &&
    parsed.index !== options.expectedIndex
  ) {
    return null;
  }
  return {
    format: "haejeok-stream-fragment",
    index: parsed.index,
    records: parsed.records,
  };
}

/**
 * Converts a validated stream manifest envelope into a normalized {@link Manifest}.
 * 검증된 스트림 매니페스트 엔벨로프를 정규화된 {@link Manifest}로 변환한다.
 *
 * @param parsed - Schema-validated manifest envelope. 스키마 검증을 통과한 매니페스트 엔벨로프.
 * @returns Normalized manifest. 정규화된 매니페스트.
 */
export function normalizeStreamManifest(parsed: StreamManifestInput): Manifest {
  return Manifest.create({
    revision: parsed.revision,
    totalFragments: parsed.totalFragments,
    totalRecords: parsed.totalRecords,
    counts: toManifestCounts(parsed.counts),
  });
}

/**
 * Validates a fragment envelope and returns records with concrete Zod-inferred payload types.
 * 프래그먼트 엔벨로프를 검증하고 Zod로 추론된 구체 페이로드 타입의 레코드를 반환한다.
 *
 * @param value - Candidate fragment payload. 후보 프래그먼트 페이로드.
 * @param options - Optional expected fragment index check. 선택적 기대 프래그먼트 인덱스 검사.
 * @returns Validated parsed fragment, or `null` when invalid. 검증된 파싱 프래그먼트 또는 유효하지 않으면 `null`.
 */
export function readParsedFragment(
  value: Fragment | LegacyFragment,
  options: ReadFragmentOptions = {},
): ParsedFragment | null {
  const parsed = fragmentEnvelopeSchema.safeParse(value);
  if (!parsed.success) return null;
  return toParsedFragment(parsed.data, options);
}

function readManifest(
  value: StreamManifestInput | Manifest | undefined,
): Manifest | null {
  const parsed = manifestSchema.safeParse(value);
  if (!parsed.success) return null;
  return normalizeStreamManifest(parsed.data);
}

export const Fragment = {
  name(index: number): string {
    if (!positiveSafeIntSchema.safeParse(index).success) {
      throw new TypeError("Database backup fragment index must be positive");
    }

    return `${PREFIX}${String(index).padStart(12, "0")}.risudat`;
  },

  parseName(name: string): number | null {
    const match = /^database\.stream\/([0-9]{12})\.risudat$/.exec(name);
    if (!match) return null;
    const index = Number(match[1]);
    return positiveSafeIntSchema.safeParse(index).success ? index : null;
  },

  /** Builds the envelope without copying record payloads. */
  create(index: number, records: BackupRecord[]): Fragment {
    if (!positiveSafeIntSchema.safeParse(index).success) {
      throw new TypeError("Database backup fragment index must be positive");
    }

    if (records.length === 0 || records.length > MAX_FRAGMENT_RECORDS) {
      throw new TypeError("Database backup fragment record count is invalid");
    }

    return { format: "haejeok-stream-fragment", index, records };
  },

  /** Restore consumers validate individual records and sequencing. */
  read: readParsedFragment,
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
  read: readManifest,
};
