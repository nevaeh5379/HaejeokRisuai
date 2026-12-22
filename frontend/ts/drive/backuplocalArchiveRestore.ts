import { z } from "zod";
import { parseJsonObject } from "@risuai/protocol/jsonValue.ts";
import { legacyDatabaseSchema } from "../storage/database/legacyDatabaseSchema";
import { forageStorage } from "../core/globalApi.svelte";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import { decryptBuffer } from "../util/util";
import { alertNormalWait } from "../gui/alert";
import {
  confirmIncompleteColdStorageOperation,
  getColdStorageItem,
  isColdStorageBackupData,
  listColdDataKeys,
  setColdStorageItem,
} from "../process/coldstorage/coldstorage.svelte";
import {
  decodeInlayAssetBackup,
  setInlayAsset,
} from "../process/files/inlays";
import {
  restoreInlayBackupEntry as restoreInlayBackupEntryCore,
  type InlayRestoreDecode,
  type InlayRestoreResult,
  type InlayRestoreWrite,
} from "@risuai/backup-core/inlayRestore";
import {
  decodeStreamingBackupValue,
  type StreamingBackupValueDecodeOptions,
} from "./streamingBackupEncryption";
import {
  decryptLegacyAccountBackup,
  fetchLegacyBackupKey,
} from "./legacyBackupEncryption";
import { decodeRisuSave } from "../storage/backup/risuSave";
import { normalizeDatabaseDefaults } from "../storage/database/databaseDefaults";
import { restoreUpstreamPluginStorage } from "@risuai/backup-core/upstreamPluginStorage";
import {
  type PortableDatabaseStreamRestoreCapable,
  type PortableDatabaseStreamRestoreSession,
} from "../storage/backup/portableDatabaseStreamRestore";
import type { PortableDatabaseStreamManifest } from "../storage/backup/portableDatabaseStream";
import { restorePortableDatabaseBranchGraphs } from "../storage/sql/portableBranchRestore";
import type { LocalBackupSource } from "@risuai/backup-core/importSource";
import { BoundedAssetBatchWriter } from "@risuai/backup-core/restoreBatch";
import {
  BackupArchiveRestorer,
  type BackupArchiveDiagnostic,
  type BackupArchiveEncryptionState,
  type BackupArchiveReadProgress,
  type BackupArchiveRestoreHost,
  type BackupArchiveRestoreObserver,
  type RestoredBackupArchive,
} from "@risuai/backup-core/restoreArchive";
import { preparePortableDatabaseForBranchRestore } from "@risuai/backup-core/portableBranches";
import { normalizePortableBackupSnapshot } from "@risuai/backup-core/databasePreparation";
import { formatLocalBackupReadProgress } from "./localBackupProgress";
import { createLocalBackupAssetBatchWriter } from "./localBackupAssetRestore";
import {
  reportLocalBackupRestoreProgress,
  selectLocalBackupAssetRestoreMode,
  type LocalBackupSqlStorage,
} from "./localBackupShared";

const promptTemplateFieldSchema = z.object({
  promptTemplate: z.unknown(),
});

export interface LocalBackupRestoreOptions {
  beforeDatabaseApply?: () => Promise<void>;
}

export interface RestoreOutcome {
  storage: LocalBackupSqlStorage;
  invalidInlayCount: number;
}

export interface ParserProgressRange {
  start: number;
  end: number;
}

type LocalBackupStreamStorage = LocalBackupSqlStorage &
  Partial<PortableDatabaseStreamRestoreCapable>;

/**
 * Restores a single inlay backup entry using the configured decode and write hooks.
 * 지정된 디코딩 및 쓰기 훅을 사용해 단일 인레이 백업 엔트리를 복원합니다.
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
 * 단일 복원 세션에 대해 아카이브 I/O, 복호화, 스로틀된 진행률 보고, 진단 로깅을
 * 구현하는 브라우저/Tauri/Capacitor 호스트 어댑터입니다.
 */
export class LocalBackupArchiveHost
  implements
    BackupArchiveRestoreHost<PortableDatabaseStreamRestoreSession>,
    BackupArchiveRestoreObserver
{
  private readonly parserProgress: ParserProgressRange;
  private readonly assetBatchWriter: BoundedAssetBatchWriter;
  private storage: LocalBackupSqlStorage | null = null;
  private decryptionKey: Promise<string> | null = null;
  private lastUiUpdate = 0;

  constructor(parserProgress: ParserProgressRange) {
    this.parserProgress = parserProgress;
    this.assetBatchWriter = createLocalBackupAssetBatchWriter(
      selectLocalBackupAssetRestoreMode(forageStorage.realStorage),
    );
  }

  /**
   * Returns the SQL storage instance captured when streaming restore opened.
   * 스트리밍 복원이 열릴 때 확보한 SQL 스토리지 인스턴스를 반환합니다.
   */
  getStorage(): LocalBackupSqlStorage | null {
    return this.storage;
  }

  /**
   * Opens a bounded portable-database streaming restore session if supported.
   * 지원되는 경우 제한된 포터블 데이터베이스 스트리밍 복원 세션을 엽니다.
   */
  async createStreamSink(): Promise<PortableDatabaseStreamRestoreSession | null> {
    const storage: LocalBackupStreamStorage = await getSqlStorage();
    if (typeof storage.beginPortableDatabaseStreamRestore !== "function") {
      return null;
    }
    this.storage = storage;
    return await storage.beginPortableDatabaseStreamRestore();
  }

  /**
   * Clears the cached stream storage reference after a container fallback.
   * 컨테이너 폴백 이후 캐시된 스트림 스토리지 참조를 비웁니다.
   */
  resetStreamStorage(): void {
    this.storage = null;
  }

  /**
   * Decodes (and lazily decrypts) one streaming database entry payload.
   * 스트리밍 데이터베이스 엔트리 페이로드 하나를 디코딩하고 필요 시 복호화합니다.
   */
  async decodeStreamValue(
    data: Uint8Array,
    entryName: string,
    encryption: BackupArchiveEncryptionState,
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
   * 원시 폴백 `database.bin` 스냅샷을 디코딩합니다.
   */
  async decodeRawDatabase(data: Uint8Array): Promise<unknown> {
    return await decodeRisuSave(data);
  }

  /**
   * Restores a single inlay asset entry.
   * 단일 인레이 에셋 엔트리를 복원합니다.
   */
  restoreInlay(key: string, data: Uint8Array): Promise<InlayRestoreResult> {
    return restoreInlayBackupEntry(key, data);
  }

  /**
   * Restores a validated cold-storage entry and logs write failures.
   * 검증된 콜드 스토리지 엔트리를 복원하고 쓰기 실패를 기록합니다.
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
   * 업스트림 플러그인 콜드 스토리지 엔트리를 복원합니다.
   */
  restorePluginColdStorage(key: string, value: unknown): Promise<boolean> {
    return setColdStorageItem(key, value);
  }

  /**
   * Queues an asset entry into the bounded batch writer.
   * 제한된 배치 라이터에 에셋 엔트리를 추가합니다.
   */
  async restoreAsset(path: string, data: Uint8Array): Promise<void> {
    await this.assetBatchWriter.add(path, data);
  }

  /**
   * Flushes any pending batched assets to local storage.
   * 대기 중인 배치 에셋을 로컬 스토리지에 기록합니다.
   */
  async flushAssets(): Promise<void> {
    if (this.assetBatchWriter.size === 0) return;
    reportLocalBackupRestoreProgress("reading", { percent: 90 });
    await this.assetBatchWriter.flush();
  }

  /**
   * Reports throttled archive read progress to the restore UI.
   * 스로틀된 아카이브 읽기 진행률을 복원 UI에 보고합니다.
   */
  onProgress(progress: BackupArchiveReadProgress): void {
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
   * 구조화된 아카이브 복원 진단 이벤트를 기록합니다.
   */
  onDiagnostic(event: BackupArchiveDiagnostic): void {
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

type RestoredArchiveResult =
  RestoredBackupArchive<PortableDatabaseStreamRestoreSession>;

function countSnapshotArray(value: unknown): number | null {
  return Array.isArray(value) ? value.length : null;
}

function logIgnoredExtensionEntries(ignoredExtensionEntries: number): void {
  if (ignoredExtensionEntries > 0) {
    console.info(
      `[LocalBackupRestore] Skipped ${ignoredExtensionEntries} unsupported extension entries`,
    );
  }
}

async function collectMissingColdStorageKeys(
  keys: Iterable<string>,
  restoredColdStorageKeys: Set<string>,
): Promise<string[]> {
  const missingColdStorageKeys: string[] = [];
  for (const key of keys) {
    if (restoredColdStorageKeys.has(key)) continue;
    const existingColdStorage: unknown = await getColdStorageItem(key);
    if (!isColdStorageBackupData(existingColdStorage)) {
      missingColdStorageKeys.push(key);
    }
  }
  return missingColdStorageKeys;
}

async function decryptLegacyPendingDatabase(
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

function parseLegacySnapshotDatabase(value: unknown) {
  const parsed = legacyDatabaseSchema.safeParse(value);
  if (!parsed.success) throw new Error("Invalid database backup");
  return parsed.data;
}

/**
 * Coordinates one full local backup archive restore from reading through commit.
 * 읽기부터 커밋까지 단일 로컬 백업 아카이브 복원 전체를 조율합니다.
 */
export class LocalBackupRestoreSession {
  private readonly source: LocalBackupSource;
  private readonly options: LocalBackupRestoreOptions;
  private readonly host: LocalBackupArchiveHost;
  private readonly restorer: BackupArchiveRestorer<PortableDatabaseStreamRestoreSession>;
  private archive: RestoredArchiveResult | null = null;
  private streamingRestoreFinished = false;

  constructor(
    source: LocalBackupSource,
    parserProgress: ParserProgressRange,
    options: LocalBackupRestoreOptions = {},
  ) {
    this.source = source;
    this.options = options;
    this.host = new LocalBackupArchiveHost(parserProgress);
    this.restorer = new BackupArchiveRestorer(this.host, this.host);
  }

  /**
   * Executes the restore pass and aborts any unfinished streaming sink on exit.
   * 복원 패스를 실행하고 종료 시 완료되지 않은 스트리밍 싱크를 중단합니다.
   */
  async run(): Promise<RestoreOutcome | null> {
    try {
      const archive = await this.restorer.restore(this.source);
      this.archive = archive;
      const invalidInlayCount = archive.invalidInlayEntries.length;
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
      if (unfinishedSink && !this.streamingRestoreFinished) {
        await unfinishedSink.abort().catch((): void => {});
      }
    }
  }

  private async finishStreamingDatabase(
    session: PortableDatabaseStreamRestoreSession,
    archive: RestoredArchiveResult,
  ): Promise<LocalBackupSqlStorage | null> {
    if (archive.pendingDatabase || archive.decodedDatabase) {
      throw new Error("Backup mixes legacy and streaming database formats");
    }

    const streamingManifest: PortableDatabaseStreamManifest | null =
      archive.streamRestore.manifest;
    if (streamingManifest === null) {
      throw new Error("Streaming database manifest is missing");
    }

    const missingColdStorageKeys = await collectMissingColdStorageKeys(
      archive.streamingColdStorage.referencedColdStorageKeys,
      archive.restoredColdStorageKeys,
    );
    const confirmed = await confirmIncompleteColdStorageOperation(
      {
        characters: [
          ...archive.streamingColdStorage.coldStorageCharacters.values(),
        ],
      },
      missingColdStorageKeys,
      "restore",
    );
    if (!confirmed) return null;

    logIgnoredExtensionEntries(archive.ignoredExtensionEntries);
    reportLocalBackupRestoreProgress("database", { percent: 97 });
    reportLocalBackupRestoreProgress("branches", { percent: 98 });
    await this.options.beforeDatabaseApply?.();
    await session.finish(streamingManifest);
    this.streamingRestoreFinished = true;
    reportLocalBackupRestoreProgress("branches", { percent: 99.5 });
    return this.host.getStorage() ?? (await getSqlStorage());
  }

  private resolveLegacySnapshot(
    archive: RestoredArchiveResult,
  ): LegacySnapshotBytes {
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
    encryption: BackupArchiveEncryptionState,
  ): Promise<LegacySnapshotBytes> {
    if (
      snapshot.pendingDatabase === null ||
      encryption.type !== "account" ||
      !encryption.time
    ) {
      return snapshot;
    }
    return {
      pendingDatabase: await decryptLegacyPendingDatabase(
        snapshot.pendingDatabase,
        encryption.time,
      ),
      decodedDatabase: snapshot.decodedDatabase,
    };
  }

  private async prepareLegacySnapshot(
    pendingDatabase: Uint8Array | null,
    decodedDatabase: object | null,
    restoredColdStorageKeys: Set<string>,
    databaseByteLength: number,
  ) {
    let sourceValue: unknown = decodedDatabase;
    if (sourceValue === null) {
      if (pendingDatabase === null) {
        throw new Error("Backup does not contain a database entry");
      }
      sourceValue = await decodeRisuSave(pendingDatabase);
    }
    const decodedDb = parseLegacySnapshotDatabase(sourceValue);
    const prepared = preparePortableDatabaseForBranchRestore(
      normalizePortableBackupSnapshot(decodedDb),
    );
    const dbData = prepared.database;
    const promptTemplateField = promptTemplateFieldSchema.safeParse(dbData);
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
        return value === null && !restoredColdStorageKeys.has(key)
          ? undefined
          : value;
      },
    );
    return prepared;
  }

  private async finishLegacyDatabase(
    archive: RestoredArchiveResult,
  ): Promise<LocalBackupSqlStorage | null> {
    const snapshot = this.resolveLegacySnapshot(archive);
    const decrypted = await this.maybeDecryptLegacySnapshot(
      snapshot,
      archive.encryption,
    );

    logIgnoredExtensionEntries(archive.ignoredExtensionEntries);
    reportLocalBackupRestoreProgress("database", { percent: 90 });
    const prepared = await this.prepareLegacySnapshot(
      decrypted.pendingDatabase,
      decrypted.decodedDatabase,
      archive.restoredColdStorageKeys,
      snapshot.pendingDatabase?.byteLength ?? 0,
    );
    const dbData = prepared.database;
    const missingColdStorageKeys = await collectMissingColdStorageKeys(
      await listColdDataKeys(dbData),
      archive.restoredColdStorageKeys,
    );
    const confirmed = await confirmIncompleteColdStorageOperation(
      dbData,
      missingColdStorageKeys,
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
