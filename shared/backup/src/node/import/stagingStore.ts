import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createWriteStream, promises as fs } from "node:fs";
import { join, resolve } from "node:path";
import {
  ContainerParser,
  type ContainerEvent,
  type EntryInfo,
} from "../../container/stream.ts";
import { classifyBackupEntry, type BackupEntryKind } from "../../container/entryPolicy.ts";

type SupportedEntryKind = Exclude<
  BackupEntryKind,
  "invalid" | "extension" | "encryption"
>;

export const BACKUP_IMPORT_MAX_NAME_BYTES = 16 * 1024;
export const BACKUP_IMPORT_MAX_ENTRIES = 1_000_000;
export const BACKUP_IMPORT_MAX_NATIVE_DATABASE_ENTRY_BYTES = 64 * 1024 * 1024;
export const BACKUP_IMPORT_MAX_COLD_STORAGE_ENTRY_BYTES = 64 * 1024 * 1024;
export const BACKUP_IMPORT_MAX_LEGACY_DATABASE_ENTRY_BYTES = 256 * 1024 * 1024;

export interface StreamedEntry {
  index: number;
  name: string;
  size: number;
  kind: SupportedEntryKind;
}

export interface BufferedEntry extends StreamedEntry {
  filePath: string;
}

/**
 * Legacy staged entry alias.
 * 레거시 스테이징 엔트리 별칭.
 *
 * @deprecated Import execution uses `StagingSession`. 가져오기 실행은 `StagingSession` 사용.
 */
export type StagedBackupEntry = BufferedEntry;

/**
 * Legacy staged container summary kept for the import-plan helper.
 * import-plan 헬퍼 호환용 레거시 스테이징 컨테이너 요약.
 *
 * @deprecated Kept only for the pure import-plan compatibility helper. 순수 import-plan 호환 헬퍼 전용.
 */
export interface StagedBackupContainer {
  entries: StagedBackupEntry[];
  bytesRead: number;
  ignoredExtensionEntries: number;
}

export interface EntryWriter {
  write(chunk: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

export interface ReadProgress {
  bytesRead: number;
  totalBytes: number;
  entryName?: string;
}

/**
 * Consumer port that receives streamed assets and buffered entries from one staging session.
 * 단일 스테이징 세션의 스트림 에셋과 버퍼 엔트리를 받는 컨슈머 포트.
 */
export interface StreamConsumer {
  /**
   * Resolves references between entries before scratch files are removed.
   * 임시 파일 삭제 전에 엔트리 간 참조 해소.
   */
  onBeforeFinish?(): Promise<void>;
  consumeBufferedEntry(entry: BufferedEntry): Promise<void>;
  openAssetEntry(entry: StreamedEntry): Promise<EntryWriter>;
  onReadProgress?(progress: ReadProgress): void;
}

/**
 * Disposable scratch directory lease owned by one staging session.
 * 단일 스테이징 세션이 소유하는 일회용 임시 디렉터리 리스.
 */
export interface StagingLease {
  readonly directory: string;
  release(): Promise<void>;
}

export interface StreamedContainer {
  bytesRead: number;
  entriesHandled: number;
  ignoredExtensionEntries: number;
}

/**
 * Error raised for invalid or oversized staging entries.
 * 잘못되었거나 크기 제한을 넘은 스테이징 엔트리 오류.
 */
export class BackupImportStagingError extends Error {
  readonly code:
    | "invalid_job_id"
    | "invalid_entry"
    | "duplicate_entry"
    | "entry_limit_exceeded"
    | "buffered_entry_too_large"
    | "encrypted_backup_unsupported"
    | "staging_error";
  /**
   * Creates a staging validation error with an error code.
   * 오류 코드를 포함한 스테이징 검증 오류 생성.
   *
   * @param message - Human-readable error message. 오류 메시지.
   * @param code - Machine-readable staging failure code. 기계 판독용 스테이징 실패 코드.
   */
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

/**
 * Returns the maximum allowed buffered entry size for a given entry kind.
 * 엔트리 종류별 최대 버퍼 엔트리 크기 반환.
 *
 * @param kind - Classified backup entry kind. 분류된 백업 엔트리 종류.
 * @returns Byte limit for buffered entries, or `null` when streamed directly. 버퍼 엔트리 바이트 한도, 직접 스트리밍이면 `null`.
 */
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
  info: EntryInfo;
  entry: StreamedEntry | null;
  bufferedPath: string | null;
  fileWriter: ReturnType<typeof createWriteStream> | null;
  fileDone: Promise<void> | null;
  destination: EntryWriter | null;
}

/**
 * Parses streamed backup chunks into single-entry scratch files or direct asset writers.
 * 스트리밍 백업 청크를 단일 임시 파일이나 직접 에셋 라이터로 파싱.
 */
export class StagingSession {
  private readonly seenNameDigests = new Set<string>();
  private readonly parser: ContainerParser;
  private active: ActiveEntry | null = null;
  private bytesRead = 0;
  private entriesHandled = 0;
  private ignoredExtensionEntries = 0;
  private entryIndex = 0;
  private finished = false;

  private readonly lease: StagingLease;
  private readonly consumer: StreamConsumer;
  private readonly totalBytes: number;
  /**
   * Creates a staging parser session bound to a scratch lease and consumer.
   * 임시 리스와 컨슈머에 바인딩된 스테이징 파서 세션 생성.
   *
   * @param lease - Scratch directory lease owned by this session. 세션이 소유할 임시 디렉터리 리스.
   * @param consumer - Downstream receiver for streamed and buffered entries. 스트림·버퍼 엔트리 수신 컨슈머.
   * @param totalBytes - Expected total backup byte size for progress reporting. 진행률 보고용 전체 백업 바이트 크기.
   */
  constructor(
    lease: StagingLease,
    consumer: StreamConsumer,
    totalBytes: number,
  ) {
    this.lease = lease;
    this.consumer = consumer;
    this.totalBytes = totalBytes;
    this.parser = new ContainerParser({
      maxNameBytes: BACKUP_IMPORT_MAX_NAME_BYTES,
    });
  }

  private async handleParserEvent(event: ContainerEvent): Promise<void> {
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
    info: EntryInfo,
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
    info: EntryInfo,
    entry: StreamedEntry,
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

  private async startEntry(info: EntryInfo): Promise<void> {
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

    const entry: StreamedEntry = {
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

  /**
   * Feeds a single chunk through the parser and reports read progress.
   * 청크 1개를 파서에 통과시키고 읽기 진행률 보고.
   *
   * @param chunk - Next raw backup byte chunk. 다음 원본 백업 바이트 청크.
   * @throws {@link BackupImportStagingError} When the session is finished or an entry violates staging policy. 세션 종료 상태이거나 엔트리 정책 위반 시.
   */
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

  /**
   * Feeds all chunks from an async iterable sequentially.
   * 비동기 이터러블의 모든 청크를 순차 공급.
   *
   * @param chunks - Async stream of backup byte chunks. 백업 바이트 청크 비동기 스트림.
   * @throws {@link BackupImportStagingError} When any chunk fails staging validation. 청크 스테이징 검증 실패 시.
   */
  async writeAll(chunks: AsyncIterable<Uint8Array>): Promise<void> {
    for await (const rawChunk of chunks) {
      await this.write(
        rawChunk instanceof Uint8Array
          ? rawChunk
          : new Uint8Array(rawChunk),
      );
    }
  }

  /**
   * Finalizes parsing, invokes deferred resolution, and releases scratch storage.
   * 파싱 완료, 지연 참조 해소 호출, 임시 저장소 해제.
   *
   * @returns Summary of read bytes, handled entries, and ignored extensions. 읽은 바이트·처리 엔트리·무시된 확장 요약.
   * @throws {@link BackupImportStagingError} When the parser was already finished. 이미 완료된 파서 재호출 시.
   */
  async finish(): Promise<StreamedContainer> {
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

  /**
   * Aborts active writers and releases scratch storage immediately.
   * 활성 라이터를 중단하고 임시 저장소 즉시 해제.
   */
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
 * 현재 엔트리 임시 공간만 소유. 에셋 본문은 스테이징 없이 복원 어댑터 대상으로 직접 전송.
 *
 * @example
 * ```ts
 * // Stream a backup into one staging session / 단일 스테이징 세션으로 백업 스트리밍
 * const staging = new StagingStore(scratchRoot);
 * const session = await staging.createSession(jobId, consumer, { totalBytes });
 * try {
 *   await session.writeAll(chunks);
 *   const summary = await session.finish();
 * } catch (error) {
 *   await session.abort();
 *   throw error;
 * }
 * ```
 */
export class StagingStore {
  private readonly rootPath: string;
  private readonly jobDirectories = new Map<string, string>();

  /**
   * Creates a staging store rooted at `rootPath`.
   * `rootPath`를 루트로 하는 스테이징 저장소 생성.
   *
   * @param rootPath - Directory path for per-job scratch folders. 작업별 임시 폴더 상위 경로.
   */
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

  private createLease(id: string, directory: string): StagingLease {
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
   * 스테이징 디렉터리 리스 할당 후 `consumer`에 바인딩된 세션 반환.
   *
   * @param id - Validated import job identifier. 검증된 가져오기 작업 ID.
   * @param consumer - Entry consumer for this session. 이 세션의 엔트리 컨슈머.
   * @param options - Optional expected total byte size. 선택적 예상 전체 바이트 크기.
   * @returns Newly created staging session. 새로 생성된 스테이징 세션.
   * @throws {@link BackupImportStagingError} When `id` is invalid or already has an active session. `id` 형식 오류 또는 기존 세션 중복 시.
   */
  async createSession(
    id: string,
    consumer: StreamConsumer,
    options: { totalBytes?: number } = {},
  ): Promise<StagingSession> {
    this.validateJobId(id);
    if (this.jobDirectories.has(id)) {
      throw new BackupImportStagingError(
        "A backup parser session already exists for this job",
      );
    }

    const directory = join(this.rootPath, randomUUID());
    await fs.mkdir(directory, { recursive: true });
    this.jobDirectories.set(id, directory);
    return new StagingSession(
      this.createLease(id, directory),
      consumer,
      Math.max(0, options.totalBytes ?? 0),
    );
  }

  /**
   * Removes any remaining staging directory tracked for the job id.
   * 작업 ID에 매핑된 잔여 스테이징 디렉터리 삭제.
   *
   * @param id - Import job identifier to clean up. 정리할 가져오기 작업 ID.
   * @throws {@link BackupImportStagingError} When `id` format is invalid. `id` 형식 오류 시.
   */
  async cleanup(id: string): Promise<void> {
    this.validateJobId(id);
    const directory = this.jobDirectories.get(id);
    this.jobDirectories.delete(id);
    if (directory) await fs.rm(directory, { recursive: true, force: true });
  }
}
