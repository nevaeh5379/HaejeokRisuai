import { z } from "zod";
import { parseJsonObject } from "@risuai/protocol/jsonValue.ts";

const promptTemplateFieldSchema = z.object({
  promptTemplate: z.unknown(),
});
import { legacyDatabaseSchema } from "../storage/database/legacyDatabaseSchema";
import { forageStorage } from "../core/globalApi.svelte";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import {
  decryptBuffer,
} from "../util/util";
import {
  confirmIncompleteColdStorageOperation,
  getColdStorageItem,
  isColdStorageBackupData,
  listColdDataKeys,
  setColdStorageItem,
} from "../process/coldstorage/coldstorage.svelte";
import {
  decodeStreamingBackupValue,
  type StreamingBackupValueDecodeOptions,
} from "./streamingBackupEncryption";
import { fetchLegacyBackupKey } from "./legacyBackupEncryption";
import { decryptLegacyAccountBackup } from "./legacyBackupEncryption";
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
import {
  restoreInlayBackupEntry,
} from "./backuplocalRestore";
import { BoundedAssetBatchWriter } from "@risuai/backup-core/restoreBatch";
import {
  restoreBackupArchive,
  type BackupArchiveEncryptionState,
  type BackupArchiveReadProgress,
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

export interface LocalBackupRestoreOptions {
  beforeDatabaseApply?: () => Promise<void>;
}

export interface RestoreSessionState {
  storage: LocalBackupSqlStorage | null;
  decryptionKey: Promise<string> | null;
  streamingRestoreFinished: boolean;
  lastUiUpdate: number;
  assetBatchWriter: BoundedAssetBatchWriter;
  archive: RestoredBackupArchive<PortableDatabaseStreamRestoreSession> | null;
}

export interface RestoredArchiveSummary {
  invalidInlayCount: number;
  ignoredExtensionEntries: number;
  restoredColdStorageKeys: Set<string>;
  encryption: BackupArchiveEncryptionState;
}

export interface RestoreOutcome {
  storage: LocalBackupSqlStorage;
}

export interface RestoreBranchContext {
  archive: RestoredBackupArchive<PortableDatabaseStreamRestoreSession>;
  summary: RestoredArchiveSummary;
  options: LocalBackupRestoreOptions;
  state: RestoreSessionState;
}

/**
 * Creates the mutable session state shared by all archive restore callbacks.
 * 모든 아카이브 복원 콜백이 공유하는 가변 세션 상태를 생성함.
 */
export function createRestoreSessionState(): RestoreSessionState {
  return {
    storage: null,
    decryptionKey: null,
    streamingRestoreFinished: false,
    lastUiUpdate: 0,
    assetBatchWriter: createLocalBackupAssetBatchWriter(
      selectLocalBackupAssetRestoreMode(forageStorage.realStorage),
    ),
    archive: null,
  };
}

type LocalBackupStreamStorage = LocalBackupSqlStorage &
  Partial<PortableDatabaseStreamRestoreCapable>;

function createArchiveDecodeCallbacks(state: RestoreSessionState) {
  return {
    async createStreamSink(): Promise<
      PortableDatabaseStreamRestoreSession | null
    > {
      const storage: LocalBackupStreamStorage = await getSqlStorage();
      if (typeof storage.beginPortableDatabaseStreamRestore !== "function") {
        return null;
      }
      state.storage = storage;
      return await storage.beginPortableDatabaseStreamRestore();
    },
    async decodeStreamValue(
      data: Uint8Array,
      entryName: string,
      encryption: BackupArchiveEncryptionState,
    ): Promise<unknown> {
      let decodeOptions: StreamingBackupValueDecodeOptions | undefined;
      if (encryption.type === "account" && encryption.time) {
        state.decryptionKey ??= fetchLegacyBackupKey(encryption.time);
        decodeOptions = {
          secret: await state.decryptionKey,
          async decryptLegacy(
            encrypted: Uint8Array,
            secret: string,
          ): Promise<Uint8Array> {
            return new Uint8Array(await decryptBuffer(encrypted, secret));
          },
        };
      }
      return await decodeStreamingBackupValue(
        data,
        entryName,
        async (encoded: Uint8Array): Promise<unknown> =>
          await decodeRisuSave(encoded),
        decodeOptions,
      );
    },
    decodeRawDatabase: async (data: Uint8Array): Promise<unknown> =>
      await decodeRisuSave(data),
  };
}

function createArchiveWriteCallbacks(state: RestoreSessionState) {
  return {
    restoreInlay: restoreInlayBackupEntry,
    async restoreColdStorage(key: string, value: unknown): Promise<boolean> {
      const restored: boolean = await setColdStorageItem(key, value);
      if (!restored) {
        console.error(`Failed to restore cold storage item ${key}`);
      }
      return restored;
    },
    async restoreAsset(path: string, data: Uint8Array): Promise<void> {
      await state.assetBatchWriter.add(path, data);
    },
    async flushAssets(): Promise<void> {
      if (state.assetBatchWriter.size === 0) return;
      reportLocalBackupRestoreProgress("reading", { percent: 90 });
      await state.assetBatchWriter.flush();
    },
  };
}

/**
 * Builds the throttled read-progress reporter for the archive restore.
 * 아카이브 복원을 위한 스로틀된 읽기 진행률 보고기를 생성함.
 */
function createArchiveProgressCallback(
  state: RestoreSessionState,
  parserProgress: { start: number; end: number },
) {
  return (progress: BackupArchiveReadProgress): void => {
    const now: number = Date.now();
    if (now - state.lastUiUpdate <= 30) return;
    state.lastUiUpdate = now;
    const readPercent: number =
      progress.totalBytes === 0
        ? parserProgress.end
        : parserProgress.start +
          (progress.totalBytesRead / progress.totalBytes) *
            (parserProgress.end - parserProgress.start);
    reportLocalBackupRestoreProgress("reading", {
      percent: readPercent,
      detail: formatLocalBackupReadProgress(
        progress.entryName,
        progress.totalBytesRead,
        progress.totalBytes,
      ),
    });
  };
}

function createArchiveLogCallbacks(state: RestoreSessionState) {
  return {
    onEncryptionParseError(error: unknown): void {
      console.error("Failed to parse encryption metadata:", error);
    },
    onInvalidInlay(key: string, error: unknown): void {
      console.warn(`Skipping invalid inlay item ${key}:`, error);
    },
    onInlayStorageError(key: string, error: unknown): void {
      console.error(`Failed to store inlay item ${key}:`, error);
    },
    onInvalidColdStorage(_key: string, entryName: string): void {
      console.warn(`Skipping invalid cold storage backup item ${entryName}`);
    },
    onColdStorageParseError(key: string, _entryName: string, error: unknown): void {
      console.error(`Failed to parse cold storage item ${key}:`, error);
    },
    onExtensionEntry(name: string): void {
      console.info(`Skipping unsupported backup extension entry: ${name}`);
    },
    onContainerFallback(error: unknown): void {
      state.storage = null;
      console.warn(
        "Stream backup container parsing failed, trying raw database.bin fallback:",
        error,
      );
    },
  };
}

/**
 * Restores the backup archive with all host callbacks wired to the session.
 * 세션에 모든 호스트 콜백을 연결해 백업 아카이브를 복원함.
 */
export async function restoreArchiveWithHandlers(
  file: LocalBackupSource,
  parserProgress: { start: number; end: number },
  state: RestoreSessionState,
): Promise<RestoredBackupArchive<PortableDatabaseStreamRestoreSession>> {
  return await restoreBackupArchive({
    source: file,
    restorePluginColdStorage: setColdStorageItem,
    ...createArchiveDecodeCallbacks(state),
    ...createArchiveWriteCallbacks(state),
    onProgress: createArchiveProgressCallback(state, parserProgress),
    ...createArchiveLogCallbacks(state),
  });
}

/**
 * Reads the user-facing counts and keys from a restored archive result.
 * 복원된 아카이브 결과에서 사용자에게 필요한 카운트와 키를 읽음.
 */
export function readRestoredArchiveSummary(
  archive: RestoredBackupArchive<PortableDatabaseStreamRestoreSession>,
): RestoredArchiveSummary {
  return {
    invalidInlayCount: archive.invalidInlayEntries.length,
    ignoredExtensionEntries: archive.ignoredExtensionEntries,
    restoredColdStorageKeys: archive.restoredColdStorageKeys,
    encryption: archive.encryption,
  };
}

export async function finishStreamingDatabaseRestore(
  session: PortableDatabaseStreamRestoreSession,
  context: RestoreBranchContext,
): Promise<RestoreOutcome | null> {
  const { archive, summary, options, state } = context;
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
    summary.restoredColdStorageKeys,
  );
  if (
    !(await confirmIncompleteColdStorageOperation(
      {
        characters: [
          ...archive.streamingColdStorage.coldStorageCharacters.values(),
        ],
      },
      missingColdStorageKeys,
      "restore",
    ))
  ) {
    return null;
  }

  logIgnoredExtensionEntries(summary.ignoredExtensionEntries);
  reportLocalBackupRestoreProgress("database", { percent: 97 });
  reportLocalBackupRestoreProgress("branches", { percent: 98 });
  await options.beforeDatabaseApply?.();
  await session.finish(streamingManifest);
  state.streamingRestoreFinished = true;
  reportLocalBackupRestoreProgress("branches", { percent: 99.5 });
  return { storage: state.storage ?? (await getSqlStorage()) };
}

interface LegacySnapshotBytes {
  pendingDatabase: Uint8Array | null;
  decodedDatabase: object | null;
}

/**
 * Resolves the legacy pending/decoded database pair from the archive.
 * 아카이브에서 레거시 대기/디코딩된 데이터베이스 쌍을 해석함.
 */
function resolveLegacySnapshot(
  context: RestoreBranchContext,
): LegacySnapshotBytes {
  const { archive } = context;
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

/**
 * Decrypts the pending legacy database when account encryption applies.
 * 계정 암호화가 적용될 때 대기 중인 레거시 데이터베이스를 복호화함.
 */
async function maybeDecryptLegacySnapshot(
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

export async function finishLegacyDatabaseRestore(
  context: RestoreBranchContext,
): Promise<RestoreOutcome | null> {
  const { summary } = context;
  const snapshot = resolveLegacySnapshot(context);
  const decrypted = await maybeDecryptLegacySnapshot(
    snapshot,
    summary.encryption,
  );

  logIgnoredExtensionEntries(summary.ignoredExtensionEntries);
  reportLocalBackupRestoreProgress("database", { percent: 90 });
  const databaseByteLength = snapshot.pendingDatabase?.byteLength ?? 0;
  const prepared = await prepareLegacyDatabaseSnapshot(
    decrypted.pendingDatabase,
    decrypted.decodedDatabase,
    summary.restoredColdStorageKeys,
    databaseByteLength,
  );
  return await commitLegacyDatabaseRestore(context, prepared);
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

async function decodeLegacySnapshotBytes(
  pendingDatabase: Uint8Array | null,
): Promise<unknown> {
  if (pendingDatabase === null) {
    throw new Error("Backup does not contain a database entry");
  }
  return await decodeRisuSave(pendingDatabase);
}

/**
 * Validates a decoded legacy snapshot as a loose database object.
 * 디코딩된 레거시 스냅샷을 느슨한 데이터베이스 객체로 검증함.
 */
function parseLegacySnapshotDatabase(value: unknown) {
  const parsed = legacyDatabaseSchema.safeParse(value);
  if (!parsed.success) throw new Error("Invalid database backup");
  return parsed.data;
}

async function prepareLegacyDatabaseSnapshot(
  pendingDatabase: Uint8Array | null,
  decodedDatabase: object | null,
  restoredColdStorageKeys: Set<string>,
  databaseByteLength: number,
) {
  const decodedDb = parseLegacySnapshotDatabase(
    decodedDatabase ?? (await decodeLegacySnapshotBytes(pendingDatabase)),
  );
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

type PreparedLegacySnapshot = Awaited<
  ReturnType<typeof prepareLegacyDatabaseSnapshot>
>;

/**
 * Counts the entries of a snapshot array field, or `null` when absent.
 * 스냅샷 배열 필드의 항목 수를 세고 없으면 `null`을 반환함.
 */
function countSnapshotArray(value: unknown): number | null {
  if (!Array.isArray(value)) return null;
  return value.length;
}

function logIgnoredExtensionEntries(ignoredExtensionEntries: number): void {
  if (ignoredExtensionEntries > 0) {
    console.info(
      `[LocalBackupRestore] Skipped ${ignoredExtensionEntries} unsupported extension entries`,
    );
  }
}

/**
 * Collects referenced cold storage keys that were not restored already.
 * 이미 복원되지 않은 참조 콜드 스토리지 키를 수집함.
 */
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

async function commitLegacyDatabaseRestore(
  context: RestoreBranchContext,
  prepared: PreparedLegacySnapshot,
): Promise<RestoreOutcome | null> {
  const { summary, options } = context;
  const dbData = prepared.database;
  const missingColdStorageKeys = await collectMissingColdStorageKeys(
    await listColdDataKeys(dbData),
    summary.restoredColdStorageKeys,
  );
  if (
    !(await confirmIncompleteColdStorageOperation(
      dbData,
      missingColdStorageKeys,
      "restore",
    ))
  ) {
    return null;
  }

  reportLocalBackupRestoreProgress("database", { percent: 91 });
  const storage = await getSqlStorage();
  await options.beforeDatabaseApply?.();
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
  return { storage };
}