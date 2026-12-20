import {
  parseBufferedBackupContainer,
  type BackupContainerEntryInfo,
} from "./containerStream.ts";
import type { BackupEntryClassification } from "./entryPolicy.ts";
import {
  iterateLocalBackupSource,
  type LocalBackupSource,
} from "./importSource.ts";
import type { InlayRestoreResult } from "./inlayRestore.ts";
import {
  dispatchBackupRestoreEntry,
  type AccountBackupEncryptionMetadata,
  type BackupRestoreEntryHandlers,
} from "./restoreEntry.ts";
import {
  collectStreamingInventoryRecord,
  createStreamingColdStorageInventory,
  type StreamingColdStorageInventory,
} from "./stream/inventory.ts";
import { type Fragment, type BackupRecord } from "./stream/databaseBackup.ts";
import {
  PortableDatabaseStreamRestoreCoordinator,
  type PortableDatabaseStreamFragmentSink,
} from "./stream/restore.ts";

export interface AbortablePortableDatabaseStreamSink extends PortableDatabaseStreamFragmentSink {
  abort(): Promise<void>;
}

export interface BackupArchiveReadProgress {
  entryName: string;
  totalBytesRead: number;
  totalBytes: number;
}

export interface BackupArchiveEncryptionState {
  type: "none" | "account";
  time?: number;
}

export interface RestoreBackupArchiveOptions<
  TSink extends AbortablePortableDatabaseStreamSink,
> {
  source: LocalBackupSource;
  createStreamSink(): Promise<TSink | null>;
  decodeStreamValue(
    data: Uint8Array,
    entryName: string,
    encryption: BackupArchiveEncryptionState,
  ): Promise<unknown>;
  decodeRawDatabase(data: Uint8Array): Promise<unknown>;
  restoreInlay(key: string, data: Uint8Array): Promise<InlayRestoreResult>;
  restorePluginColdStorage?(key: string, value: unknown): Promise<boolean>;
  restoreColdStorage(key: string, value: unknown): Promise<boolean>;
  restoreAsset(path: string, data: Uint8Array): Promise<void>;
  flushAssets(): Promise<void>;
  onProgress?(progress: BackupArchiveReadProgress): void;
  onEncryptionParseError?(error: unknown): void;
  onInvalidInlay?(key: string, error: unknown): void;
  onInlayStorageError?(key: string, error: unknown): void;
  onInvalidColdStorage?(key: string, entryName: string): void;
  onColdStorageParseError?(
    key: string,
    entryName: string,
    error: unknown,
  ): void;
  onExtensionEntry?(name: string): void;
  onContainerFallback?(error: unknown): void;
}

export interface RestoredBackupArchive<
  TSink extends AbortablePortableDatabaseStreamSink,
> {
  encryption: BackupArchiveEncryptionState;
  pendingDatabase: Uint8Array | null;
  decodedDatabase: object | null;
  streamRestore: PortableDatabaseStreamRestoreCoordinator<TSink>;
  streamingColdStorage: StreamingColdStorageInventory;
  restoredColdStorageKeys: Set<string>;
  invalidInlayEntries: string[];
  ignoredExtensionEntries: number;
}

/** Owns the mutable state of one archive restore pass. */
class RestoreArchiveSession<
  TSink extends AbortablePortableDatabaseStreamSink,
> {
  private readonly options: RestoreBackupArchiveOptions<TSink>;
  private readonly streamRestore: PortableDatabaseStreamRestoreCoordinator<TSink>;
  private readonly streamingColdStorage: StreamingColdStorageInventory;
  private readonly restoredColdStorageKeys: Set<string>;
  private readonly invalidInlayEntries: string[];
  private readonly failedInlayWrites: string[];
  private readonly encryption: BackupArchiveEncryptionState;
  private pendingDatabase: Uint8Array | null;
  private decodedDatabase: object | null;
  private ignoredExtensionEntries: number;
  private entryName: string;

  constructor(options: RestoreBackupArchiveOptions<TSink>) {
    this.options = options;
    this.streamingColdStorage = createStreamingColdStorageInventory();
    this.restoredColdStorageKeys = new Set<string>();
    this.invalidInlayEntries = [];
    this.failedInlayWrites = [];
    this.encryption = { type: "none" };
    this.pendingDatabase = null;
    this.decodedDatabase = null;
    this.ignoredExtensionEntries = 0;
    this.entryName = "";
    this.streamRestore = new PortableDatabaseStreamRestoreCoordinator<TSink>({
      createSink: options.createStreamSink,
      onSinkFragment: (fragment: Fragment): void => {
        fragment.records.forEach((record: BackupRecord): void => {
          collectStreamingInventoryRecord(this.streamingColdStorage, record);
        });
      },
    });
  }

  private handlersFor(name: string): BackupRestoreEntryHandlers {
    const options = this.options;
    const restorePluginColdStorage = options.restorePluginColdStorage;
    return {
      onEncryptionParseError: options.onEncryptionParseError,
      onEncryption: (metadata: AccountBackupEncryptionMetadata): void => {
        this.encryption.type = metadata.type;
        this.encryption.time = metadata.time;
      },
      onDatabase: (databaseData: Uint8Array): void => {
        this.pendingDatabase = databaseData;
      },
      onDatabaseStream: async (
        normalizedName: string,
        streamData: Uint8Array,
      ): Promise<void> => {
        const value: unknown = await options.decodeStreamValue(
          streamData,
          name,
          this.encryption,
        );
        await this.streamRestore.acceptEntry(normalizedName, value);
      },
      onInlay: async (key: string, inlayData: Uint8Array): Promise<void> => {
        const result: InlayRestoreResult = await options.restoreInlay(
          key,
          inlayData,
        );
        if (result.status === "invalid") {
          this.invalidInlayEntries.push(key);
          options.onInvalidInlay?.(key, result.error);
        } else if (result.status === "storage-error") {
          this.failedInlayWrites.push(key);
          options.onInlayStorageError?.(key, result.error);
        }
      },
      onColdStorage: async (key: string, value: unknown): Promise<void> => {
        if (await options.restoreColdStorage(key, value)) {
          this.restoredColdStorageKeys.add(key);
        }
      },
      onPluginColdStorage: restorePluginColdStorage
        ? async (key: string, value: unknown): Promise<void> => {
            if (await restorePluginColdStorage(key, value)) {
              this.restoredColdStorageKeys.add(key);
            }
          }
        : undefined,
      onInvalidColdStorage: options.onInvalidColdStorage,
      onColdStorageParseError: options.onColdStorageParseError,
      onAsset: options.restoreAsset,
    };
  }

  private async restoreEntry(
    name: string,
    data: Uint8Array,
    classification: BackupEntryClassification,
  ): Promise<void> {
    await dispatchBackupRestoreEntry(name, data, classification, {
      handlers: this.handlersFor(name),
    });
  }

  private async readArchive(): Promise<void> {
    try {
      await parseBufferedBackupContainer(
        iterateLocalBackupSource(this.options.source),
        {
          onEntryStart: (entry: BackupContainerEntryInfo): void => {
            this.entryName = entry.name;
          },
          onEntry: async (
            entry: BackupContainerEntryInfo,
            data: Uint8Array,
            classification: BackupEntryClassification,
          ): Promise<void> => {
            await this.restoreEntry(entry.name, data, classification);
          },
          onEntryEnd: (): void => {
            this.entryName = "";
          },
          onExtensionEntry: (entry: BackupContainerEntryInfo): void => {
            this.ignoredExtensionEntries += 1;
            this.options.onExtensionEntry?.(entry.name);
          },
          onChunk: (_chunk: Uint8Array, totalBytesRead: number): void => {
            this.options.onProgress?.({
              entryName: this.entryName,
              totalBytesRead,
              totalBytes: this.options.source.size,
            });
          },
        },
        {
          maxNameBytes: 1024 * 1024,
          maxEntryBytes: this.options.source.size,
        },
      );
    } catch (error: unknown) {
      await this.fallbackToRawDatabase(error);
    }
  }

  private async fallbackToRawDatabase(error: unknown): Promise<void> {
    const sink: TSink | null = this.streamRestore.sink;
    if (sink) await sink.abort().catch((): void => {});
    this.streamRestore.reset();
    this.options.onContainerFallback?.(error);
    try {
      const rawBytes: Uint8Array = new Uint8Array(
        await this.options.source.arrayBuffer(),
      );
      const rawDatabase: unknown = await this.options.decodeRawDatabase(
        rawBytes,
      );
      if (!rawDatabase || typeof rawDatabase !== "object") throw error;
      this.pendingDatabase = rawBytes;
      this.decodedDatabase = rawDatabase;
    } catch {
      throw error;
    }
  }

  private failedInlayMessage(): string | null {
    if (this.failedInlayWrites.length === 0) return null;
    return (
      `Failed to restore ${this.failedInlayWrites.length} inlay item(s) because local storage writes failed. ` +
      `The database replacement was not applied. First failed item: ${this.failedInlayWrites[0]}`
    );
  }

  async run(): Promise<RestoredBackupArchive<TSink>> {
    await this.readArchive();
    await this.options.flushAssets();
    const failure = this.failedInlayMessage();
    if (failure !== null) throw new Error(failure);
    return {
      encryption: this.encryption,
      pendingDatabase: this.pendingDatabase,
      decodedDatabase: this.decodedDatabase,
      streamRestore: this.streamRestore,
      streamingColdStorage: this.streamingColdStorage,
      restoredColdStorageKeys: this.restoredColdStorageKeys,
      invalidInlayEntries: this.invalidInlayEntries,
      ignoredExtensionEntries: this.ignoredExtensionEntries,
    };
  }
}

/** Parses and stages one backup archive while persistence stays host-injected. */
export async function restoreBackupArchive<
  TSink extends AbortablePortableDatabaseStreamSink,
>(
  options: RestoreBackupArchiveOptions<TSink>,
): Promise<RestoredBackupArchive<TSink>> {
  const session = new RestoreArchiveSession<TSink>(options);
  return session.run();
}