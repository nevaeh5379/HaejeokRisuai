import { z } from "zod";
import { parseJsonObject } from "@risuai/protocol/jsonValue.ts";
import { legacyDatabaseSchema } from "../../../storage/database/legacyDatabaseSchema";
import { forageStorage } from "../../../core/globalApi.svelte";
import { getSqlStorage } from "../../../storage/sql/sqlStorageFactory";
import { decryptBuffer } from "../../../util/util";
import { alertNormalWait } from "../../../gui/alert";
import {
  confirmIncompleteColdStorageOperation,
  getColdStorageItem,
  isColdStorageBackupData,
  listColdDataKeys,
  setColdStorageItem,
} from "../../../process/coldstorage/coldstorage.svelte";
import {
  decodeInlayAssetBackup,
  setInlayAsset,
} from "../../../process/files/inlays";
import {
  restoreInlayBackupEntry as restoreInlayBackupEntryCore,
  type InlayRestoreDecode,
  type InlayRestoreResult,
  type InlayRestoreWrite,
} from "@risuai/backup-core/restore/inlay";
import {
  decodeStreamingBackupValue,
  type StreamingBackupValueDecodeOptions,
} from "../../streamingBackupEncryption";
import {
  decryptLegacyAccountBackup,
  fetchLegacyBackupKey,
} from "../../legacyBackupEncryption";
import { decodeRisuSave } from "../../../storage/backup/risuSave";
import { normalizeDatabaseDefaults } from "../../../storage/database/databaseDefaults";
import { restoreUpstreamPluginStorage } from "@risuai/backup-core/format/upstreamPluginStorage";
import {
  createSqlPortableDatabaseStreamRestoreSession,
  type PortableDatabaseStreamRestoreCapable,
  type PortableDatabaseStreamRestoreProgress,
  type PortableDatabaseStreamRestoreSession,
} from "../../../storage/backup/portableDatabaseStreamRestore";
import type { PortableDatabaseStreamManifest } from "../../../storage/backup/portableDatabaseStream";
import { restorePortableDatabaseBranchGraphs } from "../../../storage/sql/portableBranchRestore";
import type { LocalBackupSource } from "@risuai/backup-core/container/importSource";
import { BoundedAssetBatchWriter } from "@risuai/backup-core/restore/batch";
import {
  ArchiveRestorer,
  type ArchiveDiagnostic,
  type EncryptionState,
  type ReadProgress,
  type ArchiveHost,
  type ArchiveObserver,
  type RestoredArchive,
} from "@risuai/backup-core/restore/archive";
import { preparePortableDatabaseForBranchRestore } from "@risuai/backup-core/format/portableBranches";
import { normalizePortableBackupSnapshot } from "@risuai/backup-core/format/databasePreparation";
import { formatLocalBackupReadProgress } from "./progress";
import { createLocalBackupAssetBatchWriter } from "./assetRestore";
import {
  reportLocalBackupRestoreProgress,
  selectLocalBackupAssetRestoreMode,
  type LocalBackupSqlStorage,
} from "./shared";

const promptTemplateSchema = z.object({
  promptTemplate: z.unknown(),
});

export interface RestoreOptions {
  beforeDatabaseApply?: () => Promise<void>;
}

export interface RestoreOutcome {
  storage: LocalBackupSqlStorage;
  invalidInlayCount: number;
}

export interface ProgressRange {
  start: number;
  end: number;
}

type StreamStorage = LocalBackupSqlStorage &
  Partial<PortableDatabaseStreamRestoreCapable>;

/**
 * Restores a single inlay backup entry using the configured decode and write hooks.
 * 지정된 디코딩·쓰기 훅으로 단일 인레이 백업 엔트리 복원.
 *
 * @param inlayKey - Target inlay asset key. 대상 인레이 에셋 키.
 * @param data - Raw inlay entry bytes. 원본 인레이 엔트리 바이트.
 * @param dependencies - Optional decode and write hook overrides. 선택적 디코딩·쓰기 훅 오버라이드.
 * @returns Restore result indicating success, invalid payload, or storage failure. 성공·손상·저장 실패 구분 복원 결과.
 *
 * @example
 * ```ts
 * // Restore one inlay entry and handle outcome / 단일 인레이 엔트리 복원 및 결과 분기
 * const result = await restoreInlayBackupEntry(inlayKey, data);
 * if (result.status !== "restored") {
 *   console.warn(`Inlay skipped (${result.status}):`, result.error);
 * }
 * ```
 */
export async function restoreInlayBackupEntry(
  inlayKey: string,
  data: Uint8Array,
  dependencies: {
    decode?: typeof decodeInlayAssetBackup;
    write?: typeof setInlayAsset;
  } = {},
): Promise<InlayRestoreResult> {
  const decode: InlayRestoreDecode =
    dependencies.decode ?? decodeInlayAssetBackup;
  const write: InlayRestoreWrite = dependencies.write ?? setInlayAsset;
  return await restoreInlayBackupEntryCore(inlayKey, data, { decode, write });
}

/**
 * Browser/Tauri/Capacitor host adapter implementing archive I/O, decryption,
 * throttled progress reporting, and diagnostic logging for one restore session.
 * 단일 복원 세션의 아카이브 I/O·복호화·스로틀 진행 보고·진단 로깅 담당 호스트 어댑터.
 */
export class LocalArchiveHost
  implements
    ArchiveHost<PortableDatabaseStreamRestoreSession>,
    ArchiveObserver
{
  private readonly parserProgress: ProgressRange;
  private readonly assetWriter: BoundedAssetBatchWriter;
  private storage: LocalBackupSqlStorage | null = null;
  private decryptionKey: Promise<string> | null = null;
  private lastUiUpdate = 0;
  private lastApplyUiUpdate = 0;

  /**
   * Creates a local archive host adapter for one restore progress range.
   * 단일 복원 진행 구간용 로컬 아카이브 호스트 어댑터 생성.
   *
   * @param parserProgress - Start and end percentages allocated to archive reading. 아카이브 읽기에 배정된 시작·종료 진행률 구간.
   */
  constructor(parserProgress: ProgressRange) {
    this.parserProgress = parserProgress;
    this.assetWriter = createLocalBackupAssetBatchWriter(
      selectLocalBackupAssetRestoreMode(forageStorage.realStorage),
    );
  }

  /**
   * Returns the SQL storage instance captured when streaming restore opened.
   * 스트리밍 복원 오픈 시 확보한 SQL 스토리지 반환.
   *
   * @returns Captured SQL storage instance, or `null` if not opened. 확보한 SQL 스토리지 인스턴스, 미오픈 시 `null`.
   */
  getStorage(): LocalBackupSqlStorage | null {
    return this.storage;
  }

  /**
   * Reports throttled database apply progress after asset staging finishes.
   * 에셋 스테이징 완료 후 스로틀된 데이터베이스 적용 진행률을 보고한다.
   *
   * @param progress - Streaming restore progress snapshot. 스트리밍 복원 진행률 스냅샷.
   */
  private handleStreamApplyProgress(
    progress: PortableDatabaseStreamRestoreProgress,
  ): void {
    if (progress.phase === "staging") return;
    if (progress.phase === "committing") {
      reportLocalBackupRestoreProgress("branches", { percent: 99 });
      return;
    }
    const now = Date.now();
    const total = progress.totalRecords ?? 0;
    const isEdge =
      progress.appliedRecords === 0 ||
      (total > 0 && progress.appliedRecords >= total);
    if (!isEdge && now - this.lastApplyUiUpdate < 80) return;
    this.lastApplyUiUpdate = now;
    reportLocalBackupRestoreProgress("database", {
      current: progress.appliedRecords,
      total: progress.totalRecords,
    });
  }

  /**
   * Opens a bounded portable-database streaming restore session if supported.
   * 지원 시 제한된 포터블 DB 스트리밍 복원 세션 오픈.
   *
   * @returns Streaming restore session, or `null` when unsupported by storage. 스트리밍 복원 세션, 미지원 스토리지면 `null`.
   */
  async createStreamSink(): Promise<PortableDatabaseStreamRestoreSession | null> {
    const storage: StreamStorage = await getSqlStorage();
    this.storage = storage;
    const onProgress = (progress: PortableDatabaseStreamRestoreProgress): void =>
      this.handleStreamApplyProgress(progress);
    if (typeof storage.beginPortableDatabaseStreamRestore === "function") {
      return await storage.beginPortableDatabaseStreamRestore(onProgress);
    }
    return await createSqlPortableDatabaseStreamRestoreSession(
      storage,
      onProgress,
    );
  }

  /**
   * Clears the cached stream storage reference after a container fallback.
   * 컨테이너 폴백 후 캐시된 스트림 스토리지 참조 초기화.
   */
  resetStreamStorage(): void {
    this.storage = null;
  }

  /**
   * Decodes (and lazily decrypts) one streaming database entry payload.
   * 스트림 DB 엔트리 페이로드 디코딩 및 필요 시 지연 복호화.
   *
   * @param data - Raw entry payload bytes. 원본 엔트리 페이로드 바이트.
   * @param entryName - Streaming entry path name. 스트림 엔트리 경로 이름.
   * @param encryption - Archive account encryption state. 아카이브 계정 암호화 상태.
   * @returns Decoded streaming entry value. 디코딩된 스트림 엔트리 값.
   */
  async decodeStreamValue(
    data: Uint8Array,
    entryName: string,
    encryption: EncryptionState,
  ): Promise<unknown> {
    let decodeOptions: StreamingBackupValueDecodeOptions | undefined;
    if (encryption.type === "account" && encryption.time) {
      this.decryptionKey ??= fetchLegacyBackupKey(encryption.time);
      decodeOptions = {
        secret: await this.decryptionKey,
        decryptLegacy: async (
          encrypted: Uint8Array,
          secret: string,
        ): Promise<Uint8Array> =>
          new Uint8Array(await decryptBuffer(encrypted, secret)),
      };
    }
    return await decodeStreamingBackupValue(
      data,
      entryName,
      async (encoded: Uint8Array): Promise<unknown> =>
        await decodeRisuSave(encoded),
      decodeOptions,
    );
  }

  /**
   * Decodes a raw fallback `database.bin` snapshot.
   * 폴백용 원시 `database.bin` 스냅샷 디코딩.
   *
   * @param data - Raw `database.bin` bytes. 원본 `database.bin` 바이트.
   * @returns Decoded database value. 디코딩된 데이터베이스 값.
   */
  async decodeRawDatabase(data: Uint8Array): Promise<unknown> {
    return await decodeRisuSave(data);
  }

  /**
   * Restores a single inlay asset entry.
   * 단일 인레이 에셋 엔트리 복원.
   *
   * @param key - Target inlay key. 대상 인레이 키.
   * @param data - Raw inlay payload bytes. 원본 인레이 페이로드 바이트.
   * @returns Inlay restore outcome. 인레이 복원 결과.
   */
  restoreInlay(key: string, data: Uint8Array): Promise<InlayRestoreResult> {
    return restoreInlayBackupEntry(key, data);
  }

  /**
   * Restores a validated cold-storage entry and logs write failures.
   * 검증된 콜드 스토리지 엔트리 복원 및 쓰기 실패 로그.
   *
   * @param key - Cold-storage item key. 콜드 스토리지 항목 키.
   * @param value - Validated cold-storage payload. 검증된 콜드 스토리지 페이로드.
   * @returns `true` when stored successfully. 저장 성공 시 `true`.
   */
  async restoreColdStorage(key: string, value: unknown): Promise<boolean> {
    const restored: boolean = await setColdStorageItem(key, value);
    if (!restored) {
      console.error(`Failed to restore cold storage item ${key}`);
    }
    return restored;
  }

  /**
   * Restores an upstream plugin cold-storage entry.
   * 업스트림 플러그인 콜드 스토리지 엔트리 복원.
   *
   * @param key - Plugin cold-storage item key. 플러그인 콜드 스토리지 항목 키.
   * @param value - Raw plugin cold-storage payload. 원본 플러그인 콜드 스토리지 페이로드.
   * @returns `true` when stored successfully. 저장 성공 시 `true`.
   */
  restorePluginColdStorage(key: string, value: unknown): Promise<boolean> {
    return setColdStorageItem(key, value);
  }

  /**
   * Queues an asset entry into the bounded batch writer.
   * 제한된 배치 라이터에 에셋 엔트리 추가.
   *
   * @param path - Normalized asset path. 정규화된 에셋 경로.
   * @param data - Raw asset bytes. 원본 에셋 바이트.
   */
  async restoreAsset(path: string, data: Uint8Array): Promise<void> {
    await this.assetWriter.add(path, data);
  }

  /**
   * Flushes any pending batched assets to local storage.
   * 대기 중 배치 에셋을 로컬 스토리지에 플러시.
   */
  async flushAssets(): Promise<void> {
    if (this.assetWriter.size === 0) return;
    reportLocalBackupRestoreProgress("reading", { percent: 90 });
    await this.assetWriter.flush();
  }

  /**
   * Reports throttled archive read progress to the restore UI.
   * 스로틀된 아카이브 읽기 진행률 UI 보고.
   *
   * @param progress - Current entry name and read byte totals. 현재 엔트리 이름과 읽은 바이트 수.
   */
  onProgress(progress: ReadProgress): void {
    const now: number = Date.now();
    if (now - this.lastUiUpdate <= 30) return;
    this.lastUiUpdate = now;
    const readPercent: number =
      progress.totalBytes === 0
        ? this.parserProgress.end
        : this.parserProgress.start +
          (progress.totalBytesRead / progress.totalBytes) *
            (this.parserProgress.end - this.parserProgress.start);
    reportLocalBackupRestoreProgress("reading", {
      percent: readPercent,
      detail: formatLocalBackupReadProgress(
        progress.entryName,
        progress.totalBytesRead,
        progress.totalBytes,
      ),
    });
  }

  /**
   * Logs structured archive restore diagnostics.
   * 구조화된 아카이브 복원 진단 로그 기록.
   *
   * @param event - Non-fatal diagnostic event emitted by {@link ArchiveRestorer}. {@link ArchiveRestorer}가 방출한 비치명 진단 이벤트.
   */
  onDiagnostic(event: ArchiveDiagnostic): void {
    switch (event.kind) {
      case "encryptionParseError":
        console.error("Failed to parse encryption metadata:", event.error);
        return;
      case "invalidInlay":
        console.warn(`Skipping invalid inlay item ${event.key}:`, event.error);
        return;
      case "inlayStorageError":
        console.error(`Failed to store inlay item ${event.key}:`, event.error);
        return;
      case "invalidColdStorage":
        console.warn(
          `Skipping invalid cold storage backup item ${event.entryName}`,
        );
        return;
      case "coldStorageParseError":
        console.error(
          `Failed to parse cold storage item ${event.key}:`,
          event.error,
        );
        return;
      case "extensionEntry":
        console.info(
          `Skipping unsupported backup extension entry: ${event.name}`,
        );
        return;
      case "containerFallback":
        console.warn(
          "Stream backup container parsing failed, trying raw database.bin fallback:",
          event.error,
        );
        return;
    }
  }
}

interface LegacySnapshotBytes {
  pendingDatabase: Uint8Array | null;
  decodedDatabase: object | null;
}

type ArchiveResult = RestoredArchive<PortableDatabaseStreamRestoreSession>;

/**
 * Returns array length or `null` when absent.
 * 배열 길이 반환. 배열이 아니면 `null`.
 *
 * @param value - Candidate snapshot field value. 검사할 스냅샷 필드 값.
 * @returns Array length when `value` is an array, otherwise `null`. 배열이면 길이, 아니면 `null`.
 */
function countSnapshotArray(value: unknown): number | null {
  return Array.isArray(value) ? value.length : null;
}

/**
 * Logs skipped unsupported extension entry count when non-zero.
 * 건너뛴 미지원 확장 엔트리 수가 0 초과 시 로그 기록.
 *
 * @param skippedExtensions - Count of skipped extension entries. 건너뛴 확장 엔트리 수.
 */
function logSkippedExtensions(skippedExtensions: number): void {
  if (skippedExtensions > 0) {
    console.info(
      `[LocalBackupRestore] Skipped ${skippedExtensions} unsupported extension entries`,
    );
  }
}

/**
 * Collects referenced cold-storage keys missing from both archive and storage.
 * 아카이브와 스토리지 모두에 없는 참조 콜드 스토리지 키 수집.
 *
 * @param keys - Referenced cold-storage keys. 참조된 콜드 스토리지 키 목록.
 * @param restoredColdKeys - Keys already restored from the archive. 아카이브에서 이미 복원된 키 집합.
 * @returns Keys missing valid cold-storage data. 유효한 콜드 스토리지 데이터가 누락된 키 목록.
 */
async function findMissingColdKeys(
  keys: Iterable<string>,
  restoredColdKeys: Set<string>,
): Promise<string[]> {
  const missingColdKeys: string[] = [];
  for (const key of keys) {
    if (restoredColdKeys.has(key)) continue;
    const existingColdStorage: unknown = await getColdStorageItem(key);
    if (!isColdStorageBackupData(existingColdStorage)) {
      missingColdKeys.push(key);
    }
  }
  return missingColdKeys;
}

/**
 * Decrypts a legacy account-encrypted database payload.
 * 계정 암호화된 레거시 DB 페이로드 복호화.
 *
 * @param db - Encrypted database bytes. 암호화된 DB 바이트.
 * @param time - Encryption metadata timestamp used for key lookup. 키 조회용 암호화 메타데이터 시각.
 * @returns Decrypted database bytes. 복호화된 DB 바이트.
 * @throws Error when account decryption fails. 계정 복호화 실패 시.
 */
async function decryptLegacyDb(
  db: Uint8Array,
  time: number,
): Promise<Uint8Array> {
  try {
    return await decryptLegacyAccountBackup(db, time, decryptBuffer);
  } catch (error) {
    console.error("Failed to decrypt database backup:", error);
    const detail = error instanceof Error ? error.message : `${error}`;
    throw new Error(
      `This backup is encrypted and could not be decrypted. ${detail}`,
      { cause: error },
    );
  }
}

/**
 * Parses a decoded legacy database value against the schema.
 * 디코딩된 레거시 DB 값을 스키마로 검증·파싱.
 *
 * @param value - Decoded raw database payload. 디코딩된 원본 DB 페이로드.
 * @returns Schema-validated legacy database object. 스키마 검증 완료 레거시 DB 객체.
 * @throws Error when schema validation fails. 스키마 검증 실패 시.
 */
function parseLegacyDb(value: unknown) {
  const parsed = legacyDatabaseSchema.safeParse(value);
  if (!parsed.success) throw new Error("Invalid database backup");
  return parsed.data;
}

/**
 * Coordinates one full local backup archive restore from reading through commit.
 * 읽기부터 커밋까지 단일 로컬 백업 아카이브 복원 조율.
 *
 * @example
 * ```ts
 * // Run local archive restore session / 로컬 아카이브 복원 세션 실행
 * const session = new LocalRestoreSession(source, { start: 2, end: 90 }, {
 *   beforeDatabaseApply: async () => await commitNativeAssets(),
 * });
 * const outcome = await session.run();
 * if (outcome) {
 *   console.info("Restored with skipped inlays:", outcome.invalidInlayCount);
 * }
 * ```
 */
export class LocalRestoreSession {
  private readonly source: LocalBackupSource;
  private readonly options: RestoreOptions;
  private readonly host: LocalArchiveHost;
  private readonly restorer: ArchiveRestorer<PortableDatabaseStreamRestoreSession>;
  private archive: ArchiveResult | null = null;
  private streamFinished = false;

  /**
   * Creates a local archive restore session for the supplied backup source.
   * 지정 백업 소스용 로컬 아카이브 복원 세션 생성.
   *
   * @param source - Local backup archive source to read. 읽을 로컬 백업 아카이브 소스.
   * @param parserProgress - Start and end percentages for reading progress. 읽기 진행률 시작·종료 구간.
   * @param options - Optional pre-apply hook. 선택적 DB 적용 전 훅.
   */
  constructor(
    source: LocalBackupSource,
    parserProgress: ProgressRange,
    options: RestoreOptions = {},
  ) {
    this.source = source;
    this.options = options;
    this.host = new LocalArchiveHost(parserProgress);
    this.restorer = new ArchiveRestorer(this.host, this.host);
  }

  /**
   * Executes the restore pass and aborts any unfinished streaming sink on exit.
   * 복원 패스 실행. 종료 시 미완료 스트림 싱크 중단.
   *
   * @returns Restore outcome with target storage and skipped inlay count, or `null` if cancelled. 대상 스토리지·무시된 인레이 수 결과, 취소 시 `null`.
   * @throws Error when archive parsing, validation, or storage application fails. 아카이브 파싱·검증·저장소 적용 실패 시.
   */
  async run(): Promise<RestoreOutcome | null> {
    try {
      const archive = await this.restorer.restore(this.source);
      this.archive = archive;
      const invalidInlayCount = archive.invalidInlays.length;
      if (invalidInlayCount > 0) {
        await alertNormalWait(
          `This backup contains ${invalidInlayCount} invalid inlay item(s). ` +
            "Those items will be skipped, but the database restore can continue.",
        );
      }

      const session = archive.streamRestore.sink;
      const storage = session
        ? await this.finishStreamingDatabase(session, archive)
        : await this.finishLegacyDatabase(archive);
      return storage ? { storage, invalidInlayCount } : null;
    } finally {
      const unfinishedSink = this.archive?.streamRestore.sink ?? null;
      if (unfinishedSink && !this.streamFinished) {
        await unfinishedSink.abort().catch((): void => {});
      }
    }
  }

  private async finishStreamingDatabase(
    session: PortableDatabaseStreamRestoreSession,
    archive: ArchiveResult,
  ): Promise<LocalBackupSqlStorage | null> {
    if (archive.pendingDatabase || archive.decodedDatabase) {
      throw new Error("Backup mixes legacy and streaming database formats");
    }

    const streamingManifest: PortableDatabaseStreamManifest | null =
      archive.streamRestore.manifest;
    if (streamingManifest === null) {
      throw new Error("Streaming database manifest is missing");
    }

    const missingColdKeys = await findMissingColdKeys(
      archive.coldInventory.referencedColdStorageKeys,
      archive.restoredColdKeys,
    );
    const confirmed = await confirmIncompleteColdStorageOperation(
      {
        characters: [...archive.coldInventory.coldStorageCharacters.values()],
      },
      missingColdKeys,
      "restore",
    );
    if (!confirmed) return null;

    logSkippedExtensions(archive.skippedExtensions);
    await this.options.beforeDatabaseApply?.();
    reportLocalBackupRestoreProgress("database", {
      current: 0,
      total: streamingManifest.totalRecords,
    });
    await session.finish(streamingManifest);
    this.streamFinished = true;
    reportLocalBackupRestoreProgress("branches", { percent: 99.5 });
    return this.host.getStorage() ?? (await getSqlStorage());
  }

  private resolveLegacySnapshot(archive: ArchiveResult): LegacySnapshotBytes {
    const collectedDatabase = archive.streamRestore.finishCollected();
    let decodedDatabase: object | null = archive.decodedDatabase;
    if (collectedDatabase) {
      if (archive.pendingDatabase || decodedDatabase) {
        throw new Error("Backup mixes legacy and streaming database formats");
      }
      decodedDatabase = collectedDatabase;
    }

    const pendingDatabase: Uint8Array | null = archive.pendingDatabase;
    if (!pendingDatabase && !decodedDatabase) {
      throw new Error("Backup does not contain a database entry");
    }
    return { pendingDatabase, decodedDatabase };
  }

  private async maybeDecryptLegacySnapshot(
    snapshot: LegacySnapshotBytes,
    encryption: EncryptionState,
  ): Promise<LegacySnapshotBytes> {
    if (
      snapshot.pendingDatabase === null ||
      encryption.type !== "account" ||
      !encryption.time
    ) {
      return snapshot;
    }
    return {
      pendingDatabase: await decryptLegacyDb(
        snapshot.pendingDatabase,
        encryption.time,
      ),
      decodedDatabase: snapshot.decodedDatabase,
    };
  }

  private async prepareLegacySnapshot(
    pendingDatabase: Uint8Array | null,
    decodedDatabase: object | null,
    restoredColdKeys: Set<string>,
    databaseByteLength: number,
  ) {
    let sourceValue: unknown = decodedDatabase;
    if (sourceValue === null) {
      if (pendingDatabase === null) {
        throw new Error("Backup does not contain a database entry");
      }
      sourceValue = await decodeRisuSave(pendingDatabase);
    }
    const decodedDb = parseLegacyDb(sourceValue);
    const prepared = preparePortableDatabaseForBranchRestore(
      normalizePortableBackupSnapshot(decodedDb),
    );
    const dbData = prepared.database;
    const promptTemplateField = promptTemplateSchema.safeParse(dbData);
    console.info("[LocalBackupRestore] Decoded database summary", {
      databaseBytes: databaseByteLength,
      characters: countSnapshotArray(dbData.characters),
      personas: countSnapshotArray(dbData.personas),
      modules: countSnapshotArray(dbData.modules),
      botPresets: countSnapshotArray(dbData.botPresets),
      promptTemplate: promptTemplateField.success
        ? countSnapshotArray(promptTemplateField.data.promptTemplate)
        : null,
    });
    normalizeDatabaseDefaults(dbData);
    dbData.pluginCustomStorage = await restoreUpstreamPluginStorage(
      parseJsonObject(dbData.pluginCustomStorage) ?? undefined,
      async (key) => {
        const value: unknown = await getColdStorageItem(key);
        return value === null && !restoredColdKeys.has(key)
          ? undefined
          : value;
      },
    );
    return prepared;
  }

  private async finishLegacyDatabase(
    archive: ArchiveResult,
  ): Promise<LocalBackupSqlStorage | null> {
    const snapshot = this.resolveLegacySnapshot(archive);
    const decrypted = await this.maybeDecryptLegacySnapshot(
      snapshot,
      archive.encryption,
    );

    logSkippedExtensions(archive.skippedExtensions);
    reportLocalBackupRestoreProgress("database", { percent: 90 });
    const prepared = await this.prepareLegacySnapshot(
      decrypted.pendingDatabase,
      decrypted.decodedDatabase,
      archive.restoredColdKeys,
      snapshot.pendingDatabase?.byteLength ?? 0,
    );
    const dbData = prepared.database;
    const missingColdKeys = await findMissingColdKeys(
      await listColdDataKeys(dbData),
      archive.restoredColdKeys,
    );
    const confirmed = await confirmIncompleteColdStorageOperation(
      dbData,
      missingColdKeys,
      "restore",
    );
    if (!confirmed) return null;

    reportLocalBackupRestoreProgress("database", { percent: 91 });
    const storage = await getSqlStorage();
    await this.options.beforeDatabaseApply?.();
    await storage.replace(dbData, (_step, syncProgress) => {
      const ratio =
        syncProgress === undefined
          ? 0
          : Math.max(0, Math.min(1, syncProgress));
      reportLocalBackupRestoreProgress("database", {
        percent: 91 + ratio * 7,
      });
    });
    if (Object.keys(prepared.branchGraphs).length > 0) {
      reportLocalBackupRestoreProgress("branches", { percent: 98 });
      await restorePortableDatabaseBranchGraphs(
        await getSqlStorage(),
        prepared.branchGraphs,
      );
    }
    return storage;
  }
}
