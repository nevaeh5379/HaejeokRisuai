import {
  LOCAL_BACKUP_DATABASE_RECORD_TYPES,
  LOCAL_BACKUP_DATABASE_STREAM_MAX_FRAGMENT_RECORDS,
} from "../databaseStreamStore.ts";
import type { BackupDatabaseEncoder } from "../../boundaries/nodeBackup.ts";

const LOCAL_BACKUP_DATABASE_RECORD_TYPE_STRINGS: readonly string[] =
  LOCAL_BACKUP_DATABASE_RECORD_TYPES;
import { createLocalBackupEntryHeader } from "../legacy/format.ts";
import type { LegacyBackupSqlRecord } from "../../format/legacyRecords.ts";
import {
  Fragment,
  Manifest,
} from "../../stream/databaseBackup.ts";

export {
  MANIFEST_NAME as PORTABLE_DATABASE_STREAM_MANIFEST,
  PREFIX as PORTABLE_DATABASE_STREAM_PREFIX,
} from "../../stream/databaseBackup.ts";
export { type Manifest as PortableDatabaseStreamManifest } from "../../stream/databaseBackup.ts";
export const PORTABLE_DATABASE_STREAM_DEFAULT_FRAGMENT_RECORDS = 128;

export type BackupEntrySource = Uint8Array | AsyncIterable<Uint8Array>;

export type BackupChunkWriter = (chunk: Uint8Array) => Promise<void>;

export interface PortableDatabaseExportWriterOptions {
  revision: number;
  expectedRecords?: number;
  fragmentRecords?: number;
  encodeDatabase: BackupDatabaseEncoder;
  writeEntry(
    name: string,
    source: BackupEntrySource,
    size: number,
  ): Promise<void>;
  onRecord?: (record: LegacyBackupSqlRecord) => void;
  onProgress?: (current: number, total: number) => void;
}

export async function writeBackupContainerEntry(
  writeChunk: BackupChunkWriter,
  name: string,
  source: BackupEntrySource,
  size: number,
): Promise<void> {
  await writeChunk(createLocalBackupEntryHeader(name, size));
  if (source instanceof Uint8Array) {
    await writeChunk(source);
    return;
  }
  for await (const chunk of source) {
    await writeChunk(
      chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk),
    );
  }
}

function normalizeFragmentRecords(value: number | undefined): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return PORTABLE_DATABASE_STREAM_DEFAULT_FRAGMENT_RECORDS;
  }

  return Math.max(
    1,
    Math.min(
      LOCAL_BACKUP_DATABASE_STREAM_MAX_FRAGMENT_RECORDS,
      Math.round(numeric),
    ),
  );
}

function createCounts(): Record<string, number> {
  return Object.fromEntries(
    LOCAL_BACKUP_DATABASE_RECORD_TYPES.map((type) => [type, 0]),
  );
}

export class PortableDatabaseExportWriter {
  private readonly counts = createCounts();
  private readonly fragmentRecordLimit: number;
  private readonly expectedRecords: number;
  private fragmentIndex = 0;
  private totalRecords = 0;
  private fragmentRecords: LegacyBackupSqlRecord[] = [];

  private readonly options: PortableDatabaseExportWriterOptions;
  constructor(options: PortableDatabaseExportWriterOptions) {
    this.options = options;
    if (!Number.isSafeInteger(options.revision) || options.revision < 0) {
      throw new TypeError("Portable database revision must be non-negative");
    }

    this.fragmentRecordLimit = normalizeFragmentRecords(
      options.fragmentRecords,
    );
    this.expectedRecords = Math.max(
      0,
      Number.isSafeInteger(options.expectedRecords)
        ? Number(options.expectedRecords)
        : 0,
    );
  }

  private async flush(): Promise<void> {
    if (this.fragmentRecords.length === 0) return;
    const fragment = Fragment.create(
      ++this.fragmentIndex,
      this.fragmentRecords,
    );
    this.fragmentRecords = [];
    const encoded = await this.options.encodeDatabase(fragment);
    await this.options.writeEntry(
      Fragment.name(fragment.index),
      encoded,
      encoded.byteLength,
    );
  }

  async emit(record: LegacyBackupSqlRecord): Promise<void> {
    if (!LOCAL_BACKUP_DATABASE_RECORD_TYPE_STRINGS.includes(record.type)) {
      throw new Error(
        `Unsupported portable database record type '${record.type}'`,
      );
    }

    this.fragmentRecords.push(record);
    this.totalRecords++;
    this.counts[record.type] = (this.counts[record.type] ?? 0) + 1;
    this.options.onRecord?.(record);
    this.options.onProgress?.(this.totalRecords, this.expectedRecords);
    if (this.fragmentRecords.length >= this.fragmentRecordLimit) {
      await this.flush();
    }
  }

  async finalize(): Promise<Manifest> {
    await this.flush();
    return Manifest.create({
      revision: this.options.revision,
      totalFragments: this.fragmentIndex,
      totalRecords: this.totalRecords,
      counts: { ...this.counts },
    });
  }
}
