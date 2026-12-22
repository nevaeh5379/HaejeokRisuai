import {
  alertClear,
  alertNormal,
  alertMd,
} from "../../../gui/alert";
import { LocalWriter, forageStorage } from "../../../core/globalApi.svelte";
import { isCapacitor, isTauri } from "src/ts/core/platform";
import { encodeRisuSaveLegacyAsync } from "../../../storage/backup/risuSave";
import { sleep } from "../../../util/util";
import {
  collectColdStorageBackupPayloads,
  confirmIncompleteColdStorageOperation,
  getColdStorageBackupName,
  isColdStorageBackupData,
  type ColdStorageBackupPayload,
} from "../../../process/coldstorage/coldstorage.svelte";
import type { ColdStorageCharacterReference } from "../../../process/coldstorage/coldstorageData";
import { NodeStorage } from "../../../storage/files/nodeStorage";
import { getSqlStorage } from "../../../storage/sql/sqlStorageFactory";
import type { Database } from "@risuai/protocol/domain/legacy/database.ts";
import { LEGACY_DATABASE_ENTRY_NAME } from "@risuai/backup-core/container/entryPolicy";
import {
  type BackupAssetInfo,
  type BackupAssetMap,
  type BackupAssetScope,
} from "@risuai/backup-core/export/assetScope";
import { StreamingBackupExportInventory } from "@risuai/backup-core/stream/inventory";
import { collectAllDomainAssets } from "../../../storage/database/domainRegistry.svelte";
import {
  listInlayAssets,
  encodeInlayAssetBackup,
} from "../../../process/files/inlays";
import { streamBackupInlays } from "@risuai/backup-core/export/inlay";
import {
  exportNativeBackupAssets,
  exportStoredBackupAssets,
  formatMissingBackupAssets,
  selectBackupAssetKeys,
  type BackupAssetExportProgress,
} from "@risuai/backup-core/export/assets";
import {
  prepareColdStorageBackup,
  writeColdStorageBackup,
  type ColdStorageBackupCollection,
} from "@risuai/backup-core/export/coldStorage";
import {
  createNodeBackupAssetRequest,
  streamNodeBackupAssets,
  type NodeBackupAssetStreamProgress,
} from "@risuai/backup-core/node/export/assets";
import {
  exportPortableDatabaseStream,
  PORTABLE_DATABASE_STREAM_MANIFEST,
  type PortableDatabaseStreamExportHooks,
  type PortableDatabaseStreamFragment,
  type PortableDatabaseStreamManifest,
} from "../../../storage/backup/portableDatabaseStream";
import { Fragment } from "@risuai/backup-core/stream/databaseBackup";
import { encodeStreamingBackupValue } from "../../streamingBackupEncryption";
import type { LocalBackupPerformanceSettings } from "../../../storage/backup/localBackupPerformance";
import {
  buildPortableLocalBackupDatabase,
  createBackupDatabaseSnapshot,
  getLocalBackupPerformance,
  initializeLocalBackupWriter,
  reportLocalBackupProgress,
  type LocalBackupMode,
} from "./shared";

interface LocalBackupExportOptions {
  mode: LocalBackupMode;
  partial: boolean;
  assetScope: BackupAssetScope;
}

type BackupAssetKeyStorage = Pick<
  typeof forageStorage,
  "keys" | "listAssetKeys"
>;

export async function listBackupAssetKeys(
  storage: BackupAssetKeyStorage = forageStorage,
  useRecursiveListing = isTauri,
): Promise<string[]> {
  if (useRecursiveListing) return await storage.listAssetKeys("assets/");

  return (await storage.keys()).filter((key) => key.startsWith("assets/"));
}

function reportBackupAssetProgress(current: number, total: number): void {
  reportLocalBackupProgress("assets", { current, total });
}

type LocalBackupInlayEntries = Awaited<ReturnType<typeof listInlayAssets>>;
type LocalBackupInlayAsset = LocalBackupInlayEntries[number][1];

async function writeLocalBackupInlays(writer: LocalWriter): Promise<void> {
  const inlays: LocalBackupInlayEntries = await listInlayAssets();
  const updateInterval: number = (await getLocalBackupPerformance())
    .progressUpdateMs;
  let lastUiUpdate: number = 0;
  await streamBackupInlays({
    entries: inlays,
    async encode(asset: LocalBackupInlayAsset): Promise<Uint8Array> {
      return await encodeInlayAssetBackup(asset);
    },
    async write(name: string, data: Uint8Array): Promise<void> {
      await writer.writeBackup(name, data);
    },
    async onProgress(current: number, total: number): Promise<void> {
      const now: number = Date.now();
      if (
        current === 1 ||
        current === total ||
        now - lastUiUpdate >= updateInterval
      ) {
        lastUiUpdate = now;
        reportLocalBackupProgress("inlays", { current, total });
        await sleep(0);
      }
    },
    onUnsupportedKey(id: string): void {
      console.warn(`Skipping inlay with unsupported backup key: ${id}`);
    },
  });
}

/**
 * Streams Node-storage assets into the backup writer and reports progress.
 * Node 스토리지 에셋을 백업 라이터로 스트리밍하고 진행률을 보고함.
 */
async function streamNodeExportedAssets(
  nodeStorage: NodeStorage,
  writer: LocalWriter,
  options: LocalBackupExportOptions,
  assetMap: BackupAssetMap,
): Promise<string[]> {
  reportLocalBackupProgress("assets");
  await sleep(10);
  const request = await createNodeBackupAssetRequest(
    nodeStorage,
    options.assetScope,
    assetMap,
  );

  const streamed = await streamNodeBackupAssets({
    storage: nodeStorage,
    writer,
    keys: request.keys,
    onProgress: (progress: NodeBackupAssetStreamProgress): void => {
      const current = Math.min(
        progress.completedFiles + (progress.currentFile ? 1 : 0),
        progress.totalFiles,
      );
      reportBackupAssetProgress(current, progress.totalFiles);
    },
    options: request.options,
  });
  return streamed.missingKeys;
}

/**
 * Exports assets through the Capacitor native transfer channel.
 * 에셋을 Capacitor 네이티브 전송 채널로 내보냄.
 */
async function exportNativeAssetsToWriter(
  writer: LocalWriter,
  keys: string[],
): Promise<string[]> {
  return await exportNativeBackupAssets({
    keys,
    writeBatch: async (batch: string[]): Promise<{ missing: string[] }> =>
      await writer.writeNativeAssets(batch),
    onProgress(progress: BackupAssetExportProgress): void {
      reportBackupAssetProgress(progress.current, progress.total);
    },
    yieldControl: async (): Promise<void> => {
      await sleep(0);
    },
  });
}

/**
 * Exports assets by reading them one by one from the local asset storage.
 * 로컬 에셋 스토리지에서 하나씩 읽어 에셋을 내보냄.
 */
async function exportStoredAssetsToWriter(
  writer: LocalWriter,
  keys: string[],
  updateInterval: number,
): Promise<string[]> {
  return await exportStoredBackupAssets({
    keys,
    async read(key: string): Promise<Uint8Array | undefined> {
      return await forageStorage.getItem(key);
    },
    async write(key: string, data: Uint8Array): Promise<void> {
      await writer.writeBackup(key, data);
    },
    onProgress(progress: BackupAssetExportProgress): void {
      reportBackupAssetProgress(progress.current, progress.total);
    },
    yieldControl: async (): Promise<void> => {
      await sleep(0);
    },
    delay: async (milliseconds: number): Promise<void> => {
      await sleep(milliseconds);
    },
    delayAfterUncachedMs: 0,
    progressUpdateMs: updateInterval,
  });
}

async function writeLocalBackupAssets(
  writer: LocalWriter,
  db: Database | null,
  options: LocalBackupExportOptions,
  precomputedAssetMap?: BackupAssetMap,
): Promise<{
  missingAssets: string[];
  assetMap: BackupAssetMap;
}> {
  const assetMap: BackupAssetMap =
    precomputedAssetMap ??
    (db === null
      ? new Map<string, BackupAssetInfo>()
      : collectAllDomainAssets(db, options.assetScope));
  const missingAssets: string[] = [];
  reportLocalBackupProgress("assets");
  await sleep(0);
  const updateInterval: number = (await getLocalBackupPerformance())
    .progressUpdateMs;

  await forageStorage.Init();
  const nodeStorage =
    forageStorage.realStorage instanceof NodeStorage
      ? forageStorage.realStorage
      : null;

  if (nodeStorage) {
    missingAssets.push(
      ...await streamNodeExportedAssets(nodeStorage, writer, options, assetMap),
    );
    return { missingAssets, assetMap };
  }

  const listedKeys: string[] = await listBackupAssetKeys();
  const keys: string[] = selectBackupAssetKeys(
    listedKeys,
    options.assetScope,
    assetMap,
  );

  if (isCapacitor && writer.supportsNativeAssetTransfer()) {
    missingAssets.push(...await exportNativeAssetsToWriter(writer, keys));
    return { missingAssets, assetMap };
  }

  missingAssets.push(
    ...await exportStoredAssetsToWriter(writer, keys, updateInterval),
  );
  return { missingAssets, assetMap };
}

async function collectBackupColdStorage(
  db: Database,
): Promise<ColdStorageBackupCollection<ColdStorageBackupPayload> | null> {
  return await prepareColdStorageBackup({
    database: db,
    collect: async (
      onProgress,
    ): Promise<ColdStorageBackupCollection<ColdStorageBackupPayload>> =>
      await collectColdStorageBackupPayloads(db, onProgress),
    confirm: async (
      database: Database,
      unavailableKeys: readonly string[],
    ): Promise<boolean> =>
      await confirmIncompleteColdStorageOperation(
        database,
        unavailableKeys,
        "backup",
      ),
    onProgress(current: number, total: number): void {
      reportLocalBackupProgress("coldStorage", { current, total });
    },
    yieldControl: async (): Promise<void> => {
      await sleep(10);
    },
  });
}

async function writeBackupColdStorage(
  writer: LocalWriter,
  coldStoragePayloads: ColdStorageBackupCollection<ColdStorageBackupPayload>,
): Promise<void> {
  await writeColdStorageBackup({
    payloads: coldStoragePayloads.payloads,
    name: (payload: ColdStorageBackupPayload): string => payload.backupName,
    encode: (payload: ColdStorageBackupPayload): Uint8Array => payload.encoded,
    write: async (name: string, data: Uint8Array): Promise<void> =>
      await writer.writeBackup(name, data),
    onProgress(current: number, total: number): void {
      reportLocalBackupProgress("coldStorage", { current, total });
    },
    yieldControl: async (): Promise<void> => {
      await sleep(0);
    },
  });
}

async function writeStreamingColdStorage(
  inventory: StreamingBackupExportInventory,
): Promise<boolean> {
  reportLocalBackupProgress("coldStorage", { percent: 67 });
  const unavailableKeys: ReadonlySet<string> =
    inventory.finalizeUnavailableColdStorageKeys();
  const characters: ColdStorageCharacterReference[] = [];
  for (const char of inventory.coldStorageCharacters.values()) {
    characters.push(char);
  }

  return await confirmIncompleteColdStorageOperation(
    {
      characters,
    },
    unavailableKeys,
    "backup",
  );
}

async function encodeStreamingDatabaseValue(
  value: PortableDatabaseStreamFragment | PortableDatabaseStreamManifest,
  entryName: string,
  encryptionKey?: string,
): Promise<Uint8Array> {
  return await encodeStreamingBackupValue(
    value,
    entryName,
    async (data: unknown): Promise<Uint8Array> =>
      await encodeRisuSaveLegacyAsync(data, "compression"),
    encryptionKey,
  );
}

function showMissingBackupAssets(
  missingAssets: string[],
  assetMap: BackupAssetMap,
  partial: boolean,
): void {
  const result = formatMissingBackupAssets(missingAssets, assetMap, partial);
  if (result.success) {
    alertNormal("Success");
    return;
  }
  alertMd(result.message ?? "Backup completed with missing assets.");
}

/**
 * Creates the SQL stream export hooks for a streaming database backup.
 * 스트리밍 데이터베이스 백업을 위한 SQL 스트림 내보내기 훅을 생성함.
 */
function createStreamExportHandlers(
  inventory: StreamingBackupExportInventory,
  writer: LocalWriter,
  performance: LocalBackupPerformanceSettings,
): PortableDatabaseStreamExportHooks {
  let lastProgressUpdate = 0;
  return {
    async writeFragment(fragment: PortableDatabaseStreamFragment) {
      const entryName = Fragment.name(fragment.index);
      const encoded = await encodeStreamingDatabaseValue(
        fragment,
        entryName,
        undefined,
      );
      await writer.writeBackup(entryName, encoded);
    },
    async writeColdStorage(key: string, value: unknown) {
      if (!isColdStorageBackupData(value)) {
        inventory.markColdStorageUnavailable(key);
        return;
      }
      inventory.markColdStorageExported(key);
      await writer.writeBackup(
        getColdStorageBackupName(key),
        new TextEncoder().encode(JSON.stringify(value)),
      );
    },
    onRecord(record) {
      inventory.collect(record);
    },
    onProgress({ current, total }) {
      const now = Date.now();
      if (
        current !== total &&
        now - lastProgressUpdate < performance.progressUpdateMs
      ) {
        return;
      }

      lastProgressUpdate = now;
      reportLocalBackupProgress("database", { current, total });
    },
  };
}

export async function saveLocalBackupWithOptions(
  options: LocalBackupExportOptions,
): Promise<void> {
  if (options.mode === "native") {
    await saveStreamingLocalBackupWithOptions(options);
    return;
  }

  const writer = new LocalWriter();
  if (
    !(await initializeLocalBackupWriter(writer, options.partial, options.mode))
  ) {
    alertClear();
    return;
  }

  reportLocalBackupProgress("preparing", { percent: 3 });
  await sleep(10);
  const db = await createBackupDatabaseSnapshot((msg) => {
    reportLocalBackupProgress("database", { detail: msg, percent: 5 });
  });
  const coldStoragePayloads = await collectBackupColdStorage(db);
  if (!coldStoragePayloads) {
    alertClear();
    return;
  }

  const coldStorageValues = new Map(
    coldStoragePayloads.payloads.map(
      (payload) => [payload.key, payload.value] as const,
    ),
  );
  const cleanDb = buildPortableLocalBackupDatabase(
    db,
    options.mode,
    coldStorageValues,
  );
  reportLocalBackupProgress("database", { percent: 55 });
  const dbData = await encodeRisuSaveLegacyAsync(cleanDb, "compression");

  reportLocalBackupProgress("database", { percent: 59 });
  await sleep(10);
  await writer.writeBackup(LEGACY_DATABASE_ENTRY_NAME, dbData);
  reportLocalBackupProgress("database", { percent: 60 });

  await writeBackupColdStorage(writer, coldStoragePayloads);
  const { missingAssets, assetMap } = await writeLocalBackupAssets(
    writer,
    db,
    options,
  );

  reportLocalBackupProgress("finalizing", { percent: 100 });
  await sleep(10);
  await writer.close();
  showMissingBackupAssets(missingAssets, assetMap, options.partial);
}

async function saveStreamingLocalBackupWithOptions(
  options: LocalBackupExportOptions,
): Promise<void> {
  const storage = await getSqlStorage();
  if (!storage.isEnabled()) {
    const initialized = await storage.init();
    if (!initialized || !storage.isEnabled()) {
      throw new Error("Failed to initialize SQL storage for streaming backup");
    }
  }

  const writer = new LocalWriter();
  if (
    !(await initializeLocalBackupWriter(writer, options.partial, options.mode))
  ) {
    alertClear();
    return;
  }

  const inventory: StreamingBackupExportInventory =
    new StreamingBackupExportInventory(options.assetScope);
  const performance = await getLocalBackupPerformance();
  try {
    const manifest = await exportPortableDatabaseStream(
      storage,
      createStreamExportHandlers(inventory, writer, performance),
      {
        pageSize: performance.databasePageRecords,
        fragmentRecords: performance.fragmentRecords,
      },
    );

    if (!(await writeStreamingColdStorage(inventory))) {
      await writer.close();
      alertClear();
      return;
    }

    const { missingAssets, assetMap } = await writeLocalBackupAssets(
      writer,
      // Asset selection has already been reduced to its bounded key map.
      null,
      options,
      inventory.assetMap,
    );
    if (!options.partial) await writeLocalBackupInlays(writer);

    reportLocalBackupProgress("finalizing", { percent: 98 });
    await writer.writeBackup(
      PORTABLE_DATABASE_STREAM_MANIFEST,
      await encodeStreamingDatabaseValue(
        manifest,
        PORTABLE_DATABASE_STREAM_MANIFEST,
        undefined,
      ),
    );
    await writer.close();
    showMissingBackupAssets(missingAssets, assetMap, options.partial);
  } catch (error) {
    await writer.close().catch(() => {});
    throw error;
  }
}