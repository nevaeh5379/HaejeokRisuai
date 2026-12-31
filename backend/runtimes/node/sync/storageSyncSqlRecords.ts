import * as fs from "node:fs";
import { z } from "zod";
import type { AuthorNoteRow } from "../../../../shared/protocol/src/authorNotes.ts";
import {
  characterDataSchema,
  chatDataSchema,
  messageDataSchema,
  moduleDataSchema,
  pluginDataSchema,
  presetDataSchema,
} from "../../../../shared/protocol/domain/recordSchemas.ts";
import { settingValueSchema } from "../../../../shared/protocol/domain/settingSchema.ts";
import { decodeStorageSyncValue } from "../../../../shared/protocol/storageSyncValueCodec.ts";
import {
  parseUntrustedJson,
  safeParseBoundaryValue,
} from "../boundaries/json.ts";

export type StorageSyncSqlRecordState = {
  sourceRevision: number | null;
  entityPhase: boolean;
};
/** Summary counts returned after validating a staged SQL record stream. 스테이징 SQL 레코드 스트림 검증 후 반환되는 요약 카운트. */
export interface StorageSyncSqlValidationResult {
  recordCount: number;
  sourceRevision: number | null;
  counts: Record<string, number>;
}

const MAX_RECORD_STRING_BYTES = 16 * 1024;

const nonNegativeSafeIntegerSchema = z.number().refine(
  (value) => Number.isSafeInteger(value) && value >= 0,
  "must be a non-negative safe integer",
);

const boundedStringSchema = z.string().refine(
  (value) =>
    value.length > 0 &&
    Buffer.byteLength(value, "utf8") <= MAX_RECORD_STRING_BYTES,
  "must be a non-empty string within the size limit",
);

const metaRecordSchema = z.strictObject({
  type: z.literal("meta"),
  formatVersion: z.literal(1),
  revision: nonNegativeSafeIntegerSchema,
});

const authorNoteDataSchema: z.ZodType<AuthorNoteRow> = z.strictObject({
  id: boundedStringSchema,
  name: z.string(),
  content: z.string(),
  contentHash: z.string(),
  updatedAt: nonNegativeSafeIntegerSchema,
});

const authorNoteRecordSchema = z.strictObject({
  type: z.literal("author-note"),
  data: authorNoteDataSchema,
});

const authorNoteSettingsRecordSchema = z.strictObject({
  type: z.literal("author-note-settings"),
  allowScriptWrite: z.boolean(),
});

const settingRecordSchema = z.strictObject({
  type: z.literal("setting"),
  key: boundedStringSchema,
  value: settingValueSchema.optional(),
});

const pluginStorageRecordSchema = z.strictObject({
  type: z.literal("plugin-storage"),
  key: boundedStringSchema,
  value: z.string().optional(),
});

const coldStorageRecordSchema = z.strictObject({
  type: z.literal("cold-storage"),
  key: boundedStringSchema,
  value: z.string().optional(),
});

const moduleRecordSchema = z.strictObject({
  type: z.literal("module"),
  position: nonNegativeSafeIntegerSchema,
  id: boundedStringSchema,
  data: moduleDataSchema.optional(),
});

const presetRecordSchema = z.strictObject({
  type: z.literal("preset"),
  position: nonNegativeSafeIntegerSchema,
  id: boundedStringSchema,
  data: presetDataSchema.optional(),
});

const characterRecordSchema = z.strictObject({
  type: z.literal("character"),
  position: nonNegativeSafeIntegerSchema,
  id: boundedStringSchema,
  data: characterDataSchema.optional(),
});

const pluginRecordSchema = z.strictObject({
  type: z.literal("plugin"),
  position: nonNegativeSafeIntegerSchema,
  id: boundedStringSchema,
  data: pluginDataSchema,
  script: z.string(),
});

const chatRecordSchema = z.strictObject({
  type: z.literal("chat"),
  characterId: boundedStringSchema,
  position: nonNegativeSafeIntegerSchema,
  id: boundedStringSchema,
  data: chatDataSchema.optional(),
});

const branchDataSchema = z.strictObject({
  id: boundedStringSchema,
  chatId: boundedStringSchema.optional(),
  parentBranchId: boundedStringSchema.nullish(),
  forkMessageId: boundedStringSchema.nullish(),
  headMessageId: boundedStringSchema.nullish(),
  reason: z.enum(["root", "manual", "reroll"]).optional(),
  createdAt: z.number().optional(),
});

const branchRecordSchema = z.strictObject({
  type: z.literal("branch"),
  chatId: boundedStringSchema,
  data: branchDataSchema,
});

const activeBranchRecordSchema = z.strictObject({
  type: z.literal("active-branch"),
  chatId: boundedStringSchema,
  branchId: boundedStringSchema,
});

const messageRecordSchema = z.strictObject({
  type: z.literal("message"),
  chatId: boundedStringSchema,
  id: boundedStringSchema,
  position: nonNegativeSafeIntegerSchema,
  parentMessageId: boundedStringSchema.optional(),
  originBranchId: boundedStringSchema,
  data: messageDataSchema.optional(),
});

export const storageSyncSqlRecordSchema = z.discriminatedUnion("type", [
  metaRecordSchema,
  authorNoteRecordSchema,
  authorNoteSettingsRecordSchema,
  settingRecordSchema,
  pluginStorageRecordSchema,
  coldStorageRecordSchema,
  moduleRecordSchema,
  presetRecordSchema,
  characterRecordSchema,
  pluginRecordSchema,
  chatRecordSchema,
  branchRecordSchema,
  activeBranchRecordSchema,
  messageRecordSchema,
]);
export type StorageSyncSqlRecord = z.infer<
  typeof storageSyncSqlRecordSchema
>;

interface StorageSyncSqlRecordOptions {
  expectedRecordCount?: number;
  expectedSourceRevision?: number | null;
  onRecord?: (
    record: StorageSyncSqlRecord,
    index: number,
  ) => void | Promise<void>;
}

const STORAGE_SYNC_SQL_RECORD_MAX_BYTES = 16 * 1024 * 1024;
export const STORAGE_SYNC_SQL_READ_CHUNK_BYTES = 256 * 1024;
const ROOT_RECORD_TYPES = new Set<string>([
  "author-note",
  "author-note-settings",
  "setting",
  "plugin-storage",
  "plugin",
  "module",
  "preset",
  "cold-storage",
]);
const ENTITY_RECORD_TYPES = new Set<string>([
  "character",
  "chat",
  "branch",
  "active-branch",
  "message",
]);

export class StorageSyncSqlRecordError extends Error {
  readonly code: string;
  readonly recordIndex: number | null;
  constructor(
    message: string,
    code = "invalid_sql_record",
    recordIndex: number | null = null,
  ) {
    super(message);
    this.name = "StorageSyncSqlRecordError";
    this.code = code;
    this.recordIndex = recordIndex;
  }
}

function recordError(
  message: string,
  index: number,
  code = "invalid_sql_record",
): StorageSyncSqlRecordError {
  return new StorageSyncSqlRecordError(message, code, index);
}

function invalidSqlRecordError(index: number): StorageSyncSqlRecordError {
  return recordError(
    index === 0
      ? "Storage sync SQL stream must begin with a valid v1 meta record"
      : "Invalid storage sync SQL record",
    index,
    index === 0 ? "invalid_sql_meta" : "invalid_sql_record",
  );
}

function validateMetaRecord(
  record: StorageSyncSqlRecord,
  index: number,
  state: StorageSyncSqlRecordState,
): StorageSyncSqlRecord {
  if (record.type !== "meta") {
    throw recordError(
      "Storage sync SQL stream must begin with a valid v1 meta record",
      index,
      "invalid_sql_meta",
    );
  }
  state.sourceRevision = record.revision;
  return record;
}

function validateRecord(
  record: StorageSyncSqlRecord,
  index: number,
  state: StorageSyncSqlRecordState,
): StorageSyncSqlRecord {
  if (index === 0) return validateMetaRecord(record, index, state);
  if (record.type === "meta") {
    throw recordError(
      "Storage sync SQL stream contains more than one meta record",
      index,
      "invalid_sql_meta",
    );
  }
  const isRoot = ROOT_RECORD_TYPES.has(record.type);
  const isEntity = ENTITY_RECORD_TYPES.has(record.type);
  if (isRoot && state.entityPhase) {
    throw recordError(
      "Root SQL records cannot appear after entity records",
      index,
      "invalid_sql_record_order",
    );
  }
  if (isEntity) state.entityPhase = true;
  return record;
}

function validateExpectedCount(value: number | undefined): void {
  if (
    value !== undefined &&
    (!Number.isSafeInteger(value) || value < 0)
  ) {
    throw new TypeError(
      "expectedRecordCount must be a non-negative safe integer",
    );
  }
}

class SqlRecordStreamReader {
  private readonly filePath: string;
  private readonly options: StorageSyncSqlRecordOptions;
  private readonly state: StorageSyncSqlRecordState = {
    sourceRevision: null,
    entityPhase: false,
  };
  private readonly counts = new Map<string, number>();
  private readonly decoder = new TextDecoder("utf-8", { fatal: true });
  private lineChunks: Buffer[] = [];
  private lineBytes = 0;
  private recordCount = 0;

  constructor(filePath: string, options: StorageSyncSqlRecordOptions) {
    this.filePath = filePath;
    this.options = options;
  }

  async consumeLine(): Promise<void> {
    if (this.lineBytes === 0) {
      throw recordError(
        "Storage sync SQL stream contains an empty record",
        this.recordCount,
      );
    }
    const chunks = this.lineChunks;
    const line = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
    this.lineChunks = [];
    this.lineBytes = 0;
    let decodedRecord: StorageSyncSqlRecord;
    try {
      const parsed = parseUntrustedJson(this.decoder.decode(line));
      const validated = safeParseBoundaryValue(
        decodeStorageSyncValue(parsed),
        storageSyncSqlRecordSchema,
      );
      if (!validated.success) {
        throw invalidSqlRecordError(this.recordCount);
      }
      decodedRecord = validated.data;
    } catch (error) {
      if (error instanceof StorageSyncSqlRecordError) throw error;
      throw recordError(
        `Storage sync SQL record ${this.recordCount} is not valid UTF-8 JSON: ${error instanceof Error ? error.message : String(error)}`,
        this.recordCount,
        "invalid_sql_json",
      );
    }
    const record = validateRecord(decodedRecord, this.recordCount, this.state);
    this.counts.set(record.type, (this.counts.get(record.type) || 0) + 1);
    await this.options.onRecord?.(record, this.recordCount);
    this.recordCount++;
  }

  async processChunk(chunk: Buffer): Promise<void> {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(0x0a, start);
      const end = newline === -1 ? chunk.length : newline;
      if (end > start) {
        const slice = chunk.subarray(start, end);
        this.lineChunks.push(slice);
        this.lineBytes += slice.length;
        if (this.lineBytes > STORAGE_SYNC_SQL_RECORD_MAX_BYTES) {
          throw recordError(
            `Storage sync SQL record exceeds ${STORAGE_SYNC_SQL_RECORD_MAX_BYTES} bytes`,
            this.recordCount,
            "sql_record_too_large",
          );
        }
      }
      if (newline === -1) return;
      await this.consumeLine();
      start = newline + 1;
    }
  }

  finish(): StorageSyncSqlValidationResult {
    if (this.lineBytes !== 0) {
      throw recordError(
        "Storage sync SQL stream ends with an unterminated record",
        this.recordCount,
        "unterminated_sql_record",
      );
    }
    if (this.recordCount === 0) {
      throw recordError(
        "Storage sync SQL stream is empty",
        0,
        "invalid_sql_meta",
      );
    }
    const expected = this.options.expectedRecordCount;
    if (expected !== undefined && this.recordCount !== expected) {
      throw recordError(
        `Storage sync SQL record count mismatch; expected ${expected}, got ${this.recordCount}`,
        this.recordCount,
        "sql_record_count_mismatch",
      );
    }
    const expectedSource = this.options.expectedSourceRevision;
    if (
      expectedSource !== undefined &&
      this.state.sourceRevision !== expectedSource
    ) {
      throw recordError(
        `Storage sync SQL source revision mismatch; expected ${expectedSource}, got ${this.state.sourceRevision}`,
        0,
        "sql_source_revision_mismatch",
      );
    }
    return {
      recordCount: this.recordCount,
      sourceRevision: this.state.sourceRevision,
      counts: Object.fromEntries(this.counts),
    };
  }
}

export async function readStorageSyncSqlRecords(
  filePath: string,
  options: StorageSyncSqlRecordOptions = {},
): Promise<StorageSyncSqlValidationResult> {
  validateExpectedCount(options.expectedRecordCount);
  const reader = new SqlRecordStreamReader(filePath, options);
  const stream = fs.createReadStream(filePath, {
    highWaterMark: STORAGE_SYNC_SQL_READ_CHUNK_BYTES,
  });
  try {
    const chunks: AsyncIterable<Buffer> = stream;
    for await (const chunk of chunks) {
      await reader.processChunk(chunk);
    }
    return reader.finish();
  } catch (error) {
    stream.destroy();
    throw error;
  }
}

export function validateStorageSyncSqlRecord(
  record: StorageSyncSqlRecord,
  index: number,
  state: StorageSyncSqlRecordState,
): void {
  validateRecord(record, index, state);
}
