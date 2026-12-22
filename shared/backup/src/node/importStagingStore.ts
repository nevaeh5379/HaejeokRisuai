import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createWriteStream, promises as fs } from "node:fs";
import { join, resolve } from "node:path";
import {
  BackupContainerParser,
  type BackupContainerEntryInfo,
  type BackupContainerEvent,
} from "../containerStream.ts";
import { classifyBackupEntry, type BackupEntryKind } from "../entryPolicy.ts";

type SupportedEntryKind = Exclude<
  BackupEntryKind,
  "invalid" | "extension" | "encryption"
>;

export const BACKUP_IMPORT_MAX_NAME_BYTES = 16 * 1024;
export const BACKUP_IMPORT_MAX_ENTRIES = 1_000_000;
export const BACKUP_IMPORT_MAX_NATIVE_DATABASE_ENTRY_BYTES = 64 * 1024 * 1024;
export const BACKUP_IMPORT_MAX_COLD_STORAGE_ENTRY_BYTES = 64 * 1024 * 1024;
export const BACKUP_IMPORT_MAX_LEGACY_DATABASE_ENTRY_BYTES = 256 * 1024 * 1024;

export interface StreamedBackupEntry {
  index: number;
  name: string;
  size: number;
  kind: SupportedEntryKind;
}

export interface BufferedBackupEntry extends StreamedBackupEntry {
  filePath: string;
}

/** @deprecated Import execution uses BackupImportStreamSession. */
export type StagedBackupEntry = BufferedBackupEntry;

/** @deprecated Kept only for the pure import-plan compatibility helper. */
export interface StagedBackupContainer {
  entries: StagedBackupEntry[];
  bytesRead: number;
  ignoredExtensionEntries: number;
}

export interface BackupImportEntryWriter {
  write(chunk: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

export interface BackupImportReadProgress {
  bytesRead: number;
  totalBytes: number;
  entryName?: string;
}

/**
 * Consumer port that receives streamed assets and buffered entries from one staging session.
 * 단일 스테이징 세션에서 스트리밍된 에셋과 버퍼링된 엔트리를 수신하는 컨슈머 포트입니다.
 */
export interface BackupImportStreamConsumer {
  /** Resolve references between entries before scratch files are removed. */
  onBeforeFinish?(): Promise<void>;
  consumeBufferedEntry(entry: BufferedBackupEntry): Promise<void>;
  openAssetEntry(entry: StreamedBackupEntry): Promise<BackupImportEntryWriter>;
  onReadProgress?(progress: BackupImportReadProgress): void;
}

/**
 * Disposable scratch directory lease owned by one staging session.
 * 단일 스테이징 세션이 소유하는 일회용 임시 디렉터리 리스입니다.
 */
export interface BackupImportStagingLease {
  readonly directory: string;
  release(): Promise<void>;
}

export interface StreamedBackupContainer {
  bytesRead: number;
  entriesHandled: number;
  ignoredExtensionEntries: number;
}

export class BackupImportStagingError extends Error {
  readonly code:
    | "invalid_job_id"
    | "invalid_entry"
    | "duplicate_entry"
    | "entry_limit_exceeded"
    | "buffered_entry_too_large"
    | "encrypted_backup_unsupported"
    | "staging_error";
  constructor(
    message: string,
    code:
      | "invalid_job_id"
      | "invalid_entry"
      | "duplicate_entry"
      | "entry_limit_exceeded"
      | "buffered_entry_too_large"
      | "encrypted_backup_unsupported"
      | "staging_error" = "staging_error",
  ) {
    super(message);
    this.code = code;
    this.name = "BackupImportStagingError";
  }
}

function bufferedLimitForKind(kind: BackupEntryKind): number | null {
  switch (kind) {
    case "database":
      return BACKUP_IMPORT_MAX_LEGACY_DATABASE_ENTRY_BYTES;
    case "databaseStream":
      return BACKUP_IMPORT_MAX_NATIVE_DATABASE_ENTRY_BYTES;
    case "coldStorage":
      return BACKUP_IMPORT_MAX_COLD_STORAGE_ENTRY_BYTES;
    default:
      return null;
  }
}

interface ActiveEntry {
  info: BackupContainerEntryInfo;
  entry: StreamedBackupEntry | null;
  bufferedPath: string | null;
  fileWriter: ReturnType<typeof createWriteStream> | null;
  fileDone: Promise<void> | null;
  destination: BackupImportEntryWriter | null;
}

export class BackupImportStreamSession {
  private readonly seenNameDigests = new Set<string>();
  private readonly parser: BackupContainerParser;
  private active: ActiveEntry | null = null;
  private bytesRead = 0;
  private entriesHandled = 0;
  private ignoredExtensionEntries = 0;
  private entryIndex = 0;
  private finished = false;

  private readonly lease: BackupImportStagingLease;
  private readonly consumer: BackupImportStreamConsumer;
  private readonly totalBytes: number;
  constructor(
    lease: BackupImportStagingLease,
    consumer: BackupImportStreamConsumer,
    totalBytes: number,
  ) {
    this.lease = lease;
    this.consumer = consumer;
    this.totalBytes = totalBytes;
    this.parser = new BackupContainerParser({
      maxNameBytes: BACKUP_IMPORT_MAX_NAME_BYTES,
    });
  }

  private async handleParserEvent(event: BackupContainerEvent): Promise<void> {
    switch (event.type) {
      case "entryStart":
        await this.startEntry(event.entry);
        return;
      case "entryChunk":
        await this.writeEntryChunk(event.chunk);
        return;
      case "entryEnd":
        await this.endEntry();
        return;
    }
  }

  private trackEntryName(name: string): void {
    if (this.seenNameDigests.size >= BACKUP_IMPORT_MAX_ENTRIES) {
      throw new BackupImportStagingError(
        `Backup contains more than ${BACKUP_IMPORT_MAX_ENTRIES} entries`,
        "entry_limit_exceeded",
      );
    }

    const nameDigest = createHash("sha256").update(name).digest("base64url");
    if (this.seenNameDigests.has(nameDigest)) {
      throw new BackupImportStagingError(
        `Backup contains duplicate entry '${name}'`,
        "duplicate_entry",
      );
    }

    this.seenNameDigests.add(nameDigest);
  }

  private requireBufferedEntrySize(
    kind: BackupEntryKind,
    name: string,
    size: number,
  ): void {
    const bufferedLimit = bufferedLimitForKind(kind);
    if (bufferedLimit !== null && size > bufferedLimit) {
      throw new BackupImportStagingError(
        `Backup entry '${name}' exceeds the ${bufferedLimit}-byte buffered-entry limit`,
        "buffered_entry_too_large",
      );
    }
  }

  private createEmptyActiveEntry(
    info: BackupContainerEntryInfo,
  ): ActiveEntry {
    return {
      info,
      entry: null,
      bufferedPath: null,
      fileWriter: null,
      fileDone: null,
      destination: null,
    };
  }

  private async startBufferedEntry(
    info: BackupContainerEntryInfo,
    entry: StreamedBackupEntry,
  ): Promise<void> {
    const bufferedPath = join(this.lease.directory, "current-entry.part");
    await fs.rm(bufferedPath, { force: true });
    const fileWriter = createWriteStream(bufferedPath, {
      flags: "wx",
      mode: 0o600,
    });
    const fileDone = new Promise<void>((resolveDone, rejectDone) => {
      fileWriter.once("close", resolveDone);
      fileWriter.once("error", rejectDone);
    });
    this.active = {
      info,
      entry,
      bufferedPath,
      fileWriter,
      fileDone,
      destination: null,
    };
  }

  private async startEntry(info: BackupContainerEntryInfo): Promise<void> {
    const classification = classifyBackupEntry(info.name);
    if (classification.kind === "invalid" || !classification.normalized) {
      throw new BackupImportStagingError(
        `Invalid backup entry path: ${info.name}`,
        "invalid_entry",
      );
    }

    const name = classification.normalized;
    this.trackEntryName(name);

    if (classification.kind === "encryption") {
      throw new BackupImportStagingError(
        "Account-encrypted backups are intentionally unsupported.",
        "encrypted_backup_unsupported",
      );
    }

    if (classification.kind === "extension") {
      this.ignoredExtensionEntries++;
      this.active = this.createEmptyActiveEntry(info);
      return;
    }

    this.requireBufferedEntrySize(classification.kind, name, info.size);

    const entry: StreamedBackupEntry = {
      index: this.entryIndex++,
      name,
      size: info.size,
      kind: classification.kind,
    };
    if (entry.kind === "asset" || entry.kind === "inlay") {
      this.active = {
        ...this.createEmptyActiveEntry(info),
        entry,
        destination: await this.consumer.openAssetEntry(entry),
      };
      return;
    }

    await this.startBufferedEntry(info, entry);
  }

  private async writeEntryChunk(chunk: Uint8Array): Promise<void> {
    if (this.active?.destination) {
      await this.active.destination.write(chunk);
      return;
    }
    if (this.active?.fileWriter && !this.active.fileWriter.write(chunk)) {
      await once(this.active.fileWriter, "drain");
    }
  }

  private async endEntry(): Promise<void> {
    const current = this.active;
    this.active = null;
    if (!current?.entry) return;

    if (current.destination) {
      await current.destination.close();
      this.entriesHandled++;
      return;
    }
    if (!current.fileWriter || !current.fileDone || !current.bufferedPath) {
      throw new BackupImportStagingError(
        `Backup entry ${current.entry.name} lost its destination`,
      );
    }

    current.fileWriter.end();
    await current.fileDone;
    try {
      await this.consumer.consumeBufferedEntry({
        ...current.entry,
        filePath: current.bufferedPath,
      });
      this.entriesHandled++;
    } finally {
      await fs.rm(current.bufferedPath, { force: true }).catch(() => {});
    }
  }

  async write(chunk: Uint8Array): Promise<void> {
    if (this.finished) {
      throw new BackupImportStagingError("Backup parser is already finished");
    }

    this.bytesRead += chunk.byteLength;
    for (const event of this.parser.push(chunk)) {
      await this.handleParserEvent(event);
    }
    this.consumer.onReadProgress?.({
      bytesRead: this.bytesRead,
      totalBytes: this.totalBytes,
      entryName: this.active?.info.name,
    });
  }

  async writeAll(chunks: AsyncIterable<Uint8Array>): Promise<void> {
    for await (const rawChunk of chunks) {
      await this.write(
        rawChunk instanceof Uint8Array
          ? rawChunk
          : new Uint8Array(rawChunk),
      );
    }
  }

  async finish(): Promise<StreamedBackupContainer> {
    if (this.finished) {
      throw new BackupImportStagingError("Backup parser is already finished");
    }

    this.parser.finish();
    await this.consumer.onBeforeFinish?.();
    this.finished = true;
    await this.lease.release();
    return {
      bytesRead: this.bytesRead,
      entriesHandled: this.entriesHandled,
      ignoredExtensionEntries: this.ignoredExtensionEntries,
    };
  }

  async abort(): Promise<void> {
    if (this.finished) return;
    this.finished = true;
    const current = this.active;
    this.active = null;
    current?.fileWriter?.destroy();
    await current?.fileDone?.catch(() => {});
    await current?.destination?.abort().catch(() => {});
    await this.lease.release();
  }
}

/**
 * Owns only current-entry scratch space. Asset bodies are sent directly to the
 * destination supplied by the restore adapter and are never staged here.
 */
export class BackupImportStagingStore {
  private readonly rootPath: string;
  private readonly jobDirectories = new Map<string, string>();

  constructor(rootPath: string) {
    this.rootPath = resolve(rootPath);
  }

  private validateJobId(id: string): void {
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(id)) {
      throw new BackupImportStagingError(
        "Invalid local backup import job id",
        "invalid_job_id",
      );
    }
  }

  private createLease(id: string, directory: string): BackupImportStagingLease {
    return {
      directory,
      release: async (): Promise<void> => {
        await fs.rm(directory, { recursive: true, force: true });
        if (this.jobDirectories.get(id) === directory) {
          this.jobDirectories.delete(id);
        }
      },
    };
  }

  /**
   * Allocates a staging directory lease and returns a session bound to `consumer`.
   * 스테이징 디렉터리 리스를 할당하고 `consumer`에 바인딩된 세션을 반환합니다.
   */
  async createSession(
    id: string,
    consumer: BackupImportStreamConsumer,
    options: { totalBytes?: number } = {},
  ): Promise<BackupImportStreamSession> {
    this.validateJobId(id);
    if (this.jobDirectories.has(id)) {
      throw new BackupImportStagingError(
        "A backup parser session already exists for this job",
      );
    }

    const directory = join(this.rootPath, randomUUID());
    await fs.mkdir(directory, { recursive: true });
    this.jobDirectories.set(id, directory);
    return new BackupImportStreamSession(
      this.createLease(id, directory),
      consumer,
      Math.max(0, options.totalBytes ?? 0),
    );
  }

  async cleanup(id: string): Promise<void> {
    this.validateJobId(id);
    const directory = this.jobDirectories.get(id);
    this.jobDirectories.delete(id);
    if (directory) await fs.rm(directory, { recursive: true, force: true });
  }
}
