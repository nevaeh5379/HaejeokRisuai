import * as fs from "node:fs";
import {
  storageSyncSqlRecordSchema,
  type StorageSyncSqlRecord,
} from "../../../../shared/protocol/domain/storageSyncSqlRecord.ts";
import { decodeStorageSyncValue } from "../../../../shared/protocol/storageSyncValueCodec.ts";

export { storageSyncSqlRecordSchema, type StorageSyncSqlRecord };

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
      const validated = storageSyncSqlRecordSchema.safeParse(
        decodeStorageSyncValue(JSON.parse(this.decoder.decode(line))),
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
