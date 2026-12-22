import {
  BackupArchiveReader,
  type BackupArchiveItem,
} from "./containerStream.ts";
import {
  iterateLocalBackupSource,
  type LocalBackupSource,
} from "./importSource.ts";
import type { InlayRestoreResult } from "./inlayRestore.ts";
import {
  BackupEncryptionMetadataError,
  BackupEntryDecoder,
  type DecodedBackupEntry,
} from "./restoreEntry.ts";
import {
  collectStreamingInventoryRecord,
  createStreamingColdStorageInventory,
  type StreamingColdStorageInventory,
} from "./stream/inventory.ts";
import { type BackupRecord, type Fragment } from "./stream/databaseBackup.ts";
import {
  PortableDatabaseStreamRestoreCoordinator,
  type PortableDatabaseStreamFragmentSink,
  type PortableDatabaseStreamSinkFactory,
} from "./stream/restore.ts";

export interface AbortablePortableDatabaseStreamSink
  extends PortableDatabaseStreamFragmentSink {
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

/**
 * Host persistence and decoding port consumed by {@link BackupArchiveRestorer}.
 * {@link BackupArchiveRestorer}가 사용하는 호스트 영속화 및 디코딩 포트입니다.
 */
export interface BackupArchiveRestoreHost<
  TSink extends AbortablePortableDatabaseStreamSink,
> extends PortableDatabaseStreamSinkFactory<TSink> {
  decodeStreamValue(
    data: Uint8Array,
    entryName: string,
    encryption: BackupArchiveEncryptionState,
  ): Promise<unknown>;
  decodeRawDatabase(data: Uint8Array): Promise<unknown>;
  restoreInlay(key: string, data: Uint8Array): Promise<InlayRestoreResult>;
  restoreColdStorage(key: string, value: unknown): Promise<boolean>;
  restorePluginColdStorage?(key: string, value: unknown): Promise<boolean>;
  restoreAsset(path: string, data: Uint8Array): Promise<void>;
  flushAssets(): Promise<void>;
  resetStreamStorage?(): void;
}

export type BackupArchiveDiagnostic =
  | { readonly kind: "encryptionParseError"; readonly error: unknown }
  | {
      readonly kind: "invalidInlay";
      readonly key: string;
      readonly error: unknown;
    }
  | {
      readonly kind: "inlayStorageError";
      readonly key: string;
      readonly error: unknown;
    }
  | {
      readonly kind: "invalidColdStorage";
      readonly key: string;
      readonly entryName: string;
    }
  | {
      readonly kind: "coldStorageParseError";
      readonly key: string;
      readonly entryName: string;
      readonly error: unknown;
    }
  | { readonly kind: "extensionEntry"; readonly name: string }
  | { readonly kind: "containerFallback"; readonly error: unknown };

/**
 * Observer receiving progress snapshots and non-fatal diagnostics during archive restore.
 * 아카이브 복원 중 진행률 스냅샷과 비치명적 진단 이벤트를 수신하는 옵저버입니다.
 */
export interface BackupArchiveRestoreObserver {
  onProgress?(progress: BackupArchiveReadProgress): void;
  onDiagnostic?(event: BackupArchiveDiagnostic): void;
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
class RestoreArchivePass<TSink extends AbortablePortableDatabaseStreamSink> {
  private readonly host: BackupArchiveRestoreHost<TSink>;
  private readonly observer: BackupArchiveRestoreObserver | undefined;
  private readonly decoder: BackupEntryDecoder;
  private readonly streamRestore: PortableDatabaseStreamRestoreCoordinator<TSink>;
  private readonly streamingColdStorage: StreamingColdStorageInventory;
  private readonly restoredColdStorageKeys: Set<string>;
  private readonly invalidInlayEntries: string[];
  private readonly failedInlayWrites: string[];
  private readonly encryption: BackupArchiveEncryptionState;
  private pendingDatabase: Uint8Array | null = null;
  private decodedDatabase: object | null = null;
  private ignoredExtensionEntries = 0;

  constructor(
    host: BackupArchiveRestoreHost<TSink>,
    observer?: BackupArchiveRestoreObserver,
  ) {
    this.host = host;
    this.observer = observer;
    this.decoder = new BackupEntryDecoder();
    this.streamRestore = new PortableDatabaseStreamRestoreCoordinator<TSink>(
      host,
    );
    this.streamingColdStorage = createStreamingColdStorageInventory();
    this.restoredColdStorageKeys = new Set<string>();
    this.invalidInlayEntries = [];
    this.failedInlayWrites = [];
    this.encryption = { type: "none" };
  }

  private emit(event: BackupArchiveDiagnostic): void {
    this.observer?.onDiagnostic?.(event);
  }

  private async handleDatabaseStream(
    decoded: Extract<DecodedBackupEntry, { kind: "databaseStream" }>,
  ): Promise<void> {
    const value: unknown = await this.host.decodeStreamValue(
      decoded.data,
      decoded.name,
      this.encryption,
    );
    const accepted: Fragment | null = await this.streamRestore.acceptEntry(
      decoded.normalizedName,
      value,
    );
    if (!accepted) return;
    accepted.records.forEach((record: BackupRecord): void => {
      collectStreamingInventoryRecord(this.streamingColdStorage, record);
    });
  }

  private async handleInlay(key: string, data: Uint8Array): Promise<void> {
    const result: InlayRestoreResult = await this.host.restoreInlay(key, data);
    if (result.status === "invalid") {
      this.invalidInlayEntries.push(key);
      this.emit({ kind: "invalidInlay", key, error: result.error });
    } else if (result.status === "storage-error") {
      this.failedInlayWrites.push(key);
      this.emit({ kind: "inlayStorageError", key, error: result.error });
    }
  }

  private async handlePluginColdStorage(
    key: string,
    name: string,
    value: unknown,
  ): Promise<void> {
    if (!this.host.restorePluginColdStorage) {
      this.emit({ kind: "invalidColdStorage", key, entryName: name });
      return;
    }
    if (await this.host.restorePluginColdStorage(key, value)) {
      this.restoredColdStorageKeys.add(key);
    }
  }

  private async applyDecodedEntry(decoded: DecodedBackupEntry): Promise<void> {
    switch (decoded.kind) {
      case "encryption":
        this.encryption.type = decoded.metadata.type;
        this.encryption.time = decoded.metadata.time;
        return;
      case "database":
        this.pendingDatabase = decoded.data;
        return;
      case "databaseStream":
        await this.handleDatabaseStream(decoded);
        return;
      case "inlay":
        await this.handleInlay(decoded.key, decoded.data);
        return;
      case "coldStorage":
        if (await this.host.restoreColdStorage(decoded.key, decoded.value)) {
          this.restoredColdStorageKeys.add(decoded.key);
        }
        return;
      case "pluginColdStorage":
        await this.handlePluginColdStorage(
          decoded.key,
          decoded.name,
          decoded.value,
        );
        return;
      case "coldStorageParseError":
        this.emit({
          kind: "coldStorageParseError",
          key: decoded.key,
          entryName: decoded.name,
          error: decoded.error,
        });
        return;
      case "asset":
        await this.host.restoreAsset(decoded.path, decoded.data);
        return;
    }
  }

  private async handleItem(
    item: BackupArchiveItem,
    totalBytes: number,
  ): Promise<void> {
    if (item.type === "progress") {
      this.observer?.onProgress?.({
        entryName: item.entryName,
        totalBytesRead: item.bytesRead,
        totalBytes,
      });
      return;
    }
    if (item.type === "extension") {
      this.ignoredExtensionEntries += 1;
      this.emit({ kind: "extensionEntry", name: item.entry.name });
      return;
    }

    let decoded: DecodedBackupEntry;
    try {
      decoded = this.decoder.decode(
        item.entry.name,
        item.data,
        item.classification,
      );
    } catch (error: unknown) {
      if (
        error instanceof BackupEncryptionMetadataError &&
        error.reason === "parse"
      ) {
        this.emit({ kind: "encryptionParseError", error: error.cause });
      }
      throw error;
    }
    await this.applyDecodedEntry(decoded);
  }

  private async fallbackToRawDatabase(
    source: LocalBackupSource,
    error: unknown,
  ): Promise<void> {
    const sink: TSink | null = this.streamRestore.sink;
    if (sink) await sink.abort().catch((): void => {});
    this.streamRestore.reset();
    this.host.resetStreamStorage?.();
    this.emit({ kind: "containerFallback", error });
    try {
      const rawBytes = new Uint8Array(await source.arrayBuffer());
      const rawDatabase: unknown = await this.host.decodeRawDatabase(rawBytes);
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

  async run(
    source: LocalBackupSource,
  ): Promise<RestoredBackupArchive<TSink>> {
    const reader = new BackupArchiveReader({
      maxNameBytes: 1024 * 1024,
      maxEntryBytes: source.size,
    });
    try {
      for await (const item of reader.read(iterateLocalBackupSource(source))) {
        await this.handleItem(item, source.size);
      }
    } catch (error: unknown) {
      await this.fallbackToRawDatabase(source, error);
    }

    await this.host.flushAssets();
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

/**
 * Restores a backup archive using pull-based container iteration and typed entry
 * decoding while delegating persistence and decoding details to a host port.
 * 풀(pull) 기반 컨테이너 순회와 타입 지정 엔트리 디코딩을 사용해 백업 아카이브를
 * 복원하며, 영속화 및 디코딩 세부 사항은 호스트 포트에 위임합니다.
 */
export class BackupArchiveRestorer<
  TSink extends AbortablePortableDatabaseStreamSink,
> {
  private readonly host: BackupArchiveRestoreHost<TSink>;
  private readonly observer: BackupArchiveRestoreObserver | undefined;

  constructor(
    host: BackupArchiveRestoreHost<TSink>,
    observer?: BackupArchiveRestoreObserver,
  ) {
    this.host = host;
    this.observer = observer;
  }

  /**
   * Executes one isolated restore pass over the given backup source.
   * 지정된 백업 소스에 대해 격리된 복원 패스를 한 번 실행합니다.
   */
  async restore(
    source: LocalBackupSource,
  ): Promise<RestoredBackupArchive<TSink>> {
    return await new RestoreArchivePass<TSink>(this.host, this.observer).run(
      source,
    );
  }
}
