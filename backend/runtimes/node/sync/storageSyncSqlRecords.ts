import * as fs from "node:fs";
import { decodeStorageSyncValue } from "../../../../shared/protocol/storageSyncValueCodec.ts";
import type { JsonObject, JsonRecord } from "../../../../shared/protocol/json.ts";
import { parseJsonObject } from "../../../../shared/protocol/jsonValue.ts";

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

export type StorageSyncSqlRecord = JsonRecord & { type: string };
interface StorageSyncSqlRecordOptions {
  expectedRecordCount?: number;
  expectedSourceRevision?: number | null;
  onRecord?: (
    record: StorageSyncSqlRecord,
    index: number,
  ) => unknown | Promise<unknown>;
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

type RecordValidator = (record: JsonRecord, index: number) => void;

function recordError(
  message: string,
  index: number,
  code = "invalid_sql_record",
): StorageSyncSqlRecordError {
  return new StorageSyncSqlRecordError(message, code, index);
}

function requireNestedObject(
  record: JsonRecord,
  key: string,
  index: number,
): JsonObject {
  const value = record[key];
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw recordError(`${key} must be an object`, index);
  }
  return value;
}

interface StringValidationOptions {
  label: string;
  allowEmpty?: boolean;
}

function requireStringValue(
  record: JsonRecord,
  key: string,
  index: number,
  options: StringValidationOptions,
): string {
  const value = record[key];
  const allowEmpty = options.allowEmpty ?? false;
  if (typeof value !== "string" || (!allowEmpty && value.length === 0)) {
    throw recordError(
      `${options.label} must be a ${allowEmpty ? "string" : "non-empty string"}`,
      index,
    );
  }
  if (Buffer.byteLength(value, "utf8") > 16 * 1024) {
    throw recordError(`${options.label} is too long`, index);
  }
  return value;
}

function requirePositionValue(
  record: JsonRecord,
  key: string,
  label: string,
  index: number,
): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw recordError(`${label} must be a non-negative safe integer`, index);
  }
  return value;
}

function requireAuthorNote(record: JsonRecord, index: number): void {
  const data = requireNestedObject(record, "data", index);
  requireStringValue(data, "id", index, { label: "author-note.id" });
  if (
    typeof data.name !== "string" ||
    typeof data.content !== "string" ||
    typeof data.updatedAt !== "number" ||
    !Number.isSafeInteger(data.updatedAt) ||
    data.updatedAt < 0
  ) {
    throw new StorageSyncSqlRecordError("Invalid author note row");
  }
}

function requireAuthorNoteSettings(record: JsonRecord): void {
  if (typeof record.allowScriptWrite !== "boolean") {
    throw new StorageSyncSqlRecordError("Invalid author note settings");
  }
}

function requireKeyedRecord(record: JsonRecord, index: number): void {
  requireStringValue(record, "key", index, {
    label: `${record.type}.key`,
  });
}

function requirePositionedRecord(record: JsonRecord, index: number): void {
  requirePositionValue(record, "position", `${record.type}.position`, index);
  requireStringValue(record, "id", index, {
    label: `${record.type}.id`,
  });
}

function requirePlugin(record: JsonRecord, index: number): void {
  requirePositionValue(record, "position", "plugin.position", index);
  requireStringValue(record, "id", index, { label: "plugin.id" });
  requireNestedObject(record, "data", index);
  if (typeof record.script !== "string") {
    throw recordError("plugin.script must be a string", index);
  }
}

function requireChat(record: JsonRecord, index: number): void {
  requireStringValue(record, "characterId", index, {
    label: "chat.characterId",
  });
  requirePositionValue(record, "position", "chat.position", index);
  requireStringValue(record, "id", index, { label: "chat.id" });
}

function requireBranch(record: JsonRecord, index: number): void {
  requireStringValue(record, "chatId", index, { label: "branch.chatId" });
  const data = requireNestedObject(record, "data", index);
  requireStringValue(data, "id", index, { label: "branch.data.id" });
}

function requireActiveBranch(record: JsonRecord, index: number): void {
  requireStringValue(record, "chatId", index, {
    label: "active-branch.chatId",
  });
  requireStringValue(record, "branchId", index, {
    label: "active-branch.branchId",
  });
}

function requireMessage(record: JsonRecord, index: number): void {
  requireStringValue(record, "chatId", index, { label: "message.chatId" });
  requireStringValue(record, "id", index, { label: "message.id" });
  requirePositionValue(record, "position", "message.position", index);
  requireStringValue(record, "originBranchId", index, {
    label: "message.originBranchId",
  });
  if (record.parentMessageId !== undefined) {
    requireStringValue(record, "parentMessageId", index, {
      label: "message.parentMessageId",
    });
  }
}

const ROOT_VALIDATORS = new Map<string, RecordValidator>([
  ["author-note", requireAuthorNote],
  ["author-note-settings", requireAuthorNoteSettings],
  ["setting", requireKeyedRecord],
  ["plugin-storage", requireKeyedRecord],
  ["cold-storage", requireKeyedRecord],
  ["module", requirePositionedRecord],
  ["preset", requirePositionedRecord],
  ["plugin", requirePlugin],
]);
const ENTITY_VALIDATORS = new Map<string, RecordValidator>([
  ["character", requirePositionedRecord],
  ["chat", requireChat],
  ["branch", requireBranch],
  ["active-branch", requireActiveBranch],
  ["message", requireMessage],
]);

function validateMeta(record: JsonRecord, index: number): void {
  if (
    record.type !== "meta" ||
    record.formatVersion !== 1 ||
    typeof record.revision !== "number" ||
    !Number.isSafeInteger(record.revision) ||
    record.revision < 0
  ) {
    throw recordError(
      "Storage sync SQL stream must begin with a valid v1 meta record",
      index,
      "invalid_sql_meta",
    );
  }
}

function validateRecordCategory(
  record: StorageSyncSqlRecord,
  index: number,
  state: StorageSyncSqlRecordState,
): void {
  if (ROOT_RECORD_TYPES.has(record.type)) {
    if (state.entityPhase) {
      throw recordError(
        "Root SQL records cannot appear after entity records",
        index,
        "invalid_sql_record_order",
      );
    }
    const validator = ROOT_VALIDATORS.get(record.type);
    validator?.(record, index);
    return;
  }
  if (ENTITY_RECORD_TYPES.has(record.type)) {
    state.entityPhase = true;
    const validator = ENTITY_VALIDATORS.get(record.type);
    validator?.(record, index);
    return;
  }
  throw recordError(
    `Unsupported storage sync SQL record type '${record.type}'`,
    index,
    "unsupported_sql_record",
  );
}

function validateRecord(
  record: StorageSyncSqlRecord,
  index: number,
  state: StorageSyncSqlRecordState,
): void {
  requireStringValue(record, "type", index, { label: "record.type" });
  if (index === 0) {
    validateMeta(record, index);
    state.sourceRevision = Number(record.revision);
    return;
  }
  if (record.type === "meta") {
    throw recordError(
      "Storage sync SQL stream contains more than one meta record",
      index,
      "invalid_sql_meta",
    );
  }
  validateRecordCategory(record, index, state);
}

function decodeRecord(value: unknown, index: number): StorageSyncSqlRecord {
  const record = parseJsonObject(value);
  const type = record?.type;
  if (!record || typeof type !== "string") {
    throw recordError("Storage sync SQL record must be an object", index);
  }
  return { ...record, type };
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
    let parsed: unknown;
    try {
      parsed = JSON.parse(this.decoder.decode(line));
    } catch (error) {
      throw recordError(
        `Storage sync SQL record ${this.recordCount} is not valid UTF-8 JSON: ${error instanceof Error ? error.message : String(error)}`,
        this.recordCount,
        "invalid_sql_json",
      );
    }
    const record = decodeRecord(decodeStorageSyncValue(parsed), this.recordCount);
    validateRecord(record, this.recordCount, this.state);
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

export { validateRecord as validateStorageSyncSqlRecord };
