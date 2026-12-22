import { ArchiveReader, type ArchiveItem } from "../container/stream.ts";
import {
  iterateLocalBackupSource,
  type LocalBackupSource,
} from "../container/importSource.ts";
import type { InlayRestoreResult } from "./inlay.ts";
import {
  EncryptionMetaError,
  EntryDecoder,
  type DecodedEntry,
} from "./entry.ts";
import {
  collectStreamingInventoryRecord,
  createStreamingColdStorageInventory,
  type StreamingColdStorageInventory,
} from "../stream/inventory.ts";
import { type BackupRecord, type Fragment } from "../stream/databaseBackup.ts";
import {
  StreamRestore,
  type FragmentSink,
  type SinkFactory,
} from "../stream/restore.ts";

export interface AbortableSink extends FragmentSink {
  abort(): Promise<void>;
}

export interface ReadProgress {
  entryName: string;
  totalBytesRead: number;
  totalBytes: number;
}

export interface EncryptionState {
  type: "none" | "account";
  time?: number;
}

/**
 * Host persistence and decoding port consumed by {@link ArchiveRestorer}.
 * {@link ArchiveRestorer}가 사용하는 호스트 영속화 및 디코딩 포트입니다.
 */
export interface ArchiveHost<TSink extends AbortableSink>
  extends SinkFactory<TSink> {
  decodeStreamValue(
    data: Uint8Array,
    entryName: string,
    encryption: EncryptionState,
  ): Promise<unknown>;
  decodeRawDatabase(data: Uint8Array): Promise<unknown>;
  restoreInlay(key: string, data: Uint8Array): Promise<InlayRestoreResult>;
  restoreColdStorage(key: string, value: unknown): Promise<boolean>;
  restorePluginColdStorage?(key: string, value: unknown): Promise<boolean>;
  restoreAsset(path: string, data: Uint8Array): Promise<void>;
  flushAssets(): Promise<void>;
  resetStreamStorage?(): void;
}

export type ArchiveDiagnostic =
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
export interface ArchiveObserver {
  onProgress?(progress: ReadProgress): void;
  onDiagnostic?(event: ArchiveDiagnostic): void;
}

export interface RestoredArchive<TSink extends AbortableSink> {
  encryption: EncryptionState;
  pendingDatabase: Uint8Array | null;
  decodedDatabase: object | null;
  streamRestore: StreamRestore<TSink>;
  coldInventory: StreamingColdStorageInventory;
  restoredColdKeys: Set<string>;
  invalidInlays: string[];
  skippedExtensions: number;
}

/** Owns the mutable state of one archive restore pass. */
class RestorePass<TSink extends AbortableSink> {
  private readonly host: ArchiveHost<TSink>;
  private readonly observer: ArchiveObserver | undefined;
  private readonly decoder: EntryDecoder;
  private readonly streamRestore: StreamRestore<TSink>;
  private readonly coldInventory: StreamingColdStorageInventory;
  private readonly restoredColdKeys: Set<string>;
  private readonly invalidInlays: string[];
  private readonly failedInlays: string[];
  private readonly encryption: EncryptionState;
  private pendingDatabase: Uint8Array | null = null;
  private decodedDatabase: object | null = null;
  private skippedExtensions = 0;

  constructor(host: ArchiveHost<TSink>, observer?: ArchiveObserver) {
    this.host = host;
    this.observer = observer;
    this.decoder = new EntryDecoder();
    this.streamRestore = new StreamRestore<TSink>(host);
    this.coldInventory = createStreamingColdStorageInventory();
    this.restoredColdKeys = new Set<string>();
    this.invalidInlays = [];
    this.failedInlays = [];
    this.encryption = { type: "none" };
  }

  private emit(event: ArchiveDiagnostic): void {
    this.observer?.onDiagnostic?.(event);
  }

  private async handleDatabaseStream(
    decoded: Extract<DecodedEntry, { kind: "databaseStream" }>,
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
      collectStreamingInventoryRecord(this.coldInventory, record);
    });
  }

  private async handleInlay(key: string, data: Uint8Array): Promise<void> {
    const result: InlayRestoreResult = await this.host.restoreInlay(key, data);
    if (result.status === "invalid") {
      this.invalidInlays.push(key);
      this.emit({ kind: "invalidInlay", key, error: result.error });
    } else if (result.status === "storage-error") {
      this.failedInlays.push(key);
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
      this.restoredColdKeys.add(key);
    }
  }

  private async applyEntry(decoded: DecodedEntry): Promise<void> {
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
          this.restoredColdKeys.add(decoded.key);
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
    item: ArchiveItem,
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
      this.skippedExtensions += 1;
      this.emit({ kind: "extensionEntry", name: item.entry.name });
      return;
    }

    let decoded: DecodedEntry;
    try {
      decoded = this.decoder.decode(
        item.entry.name,
        item.data,
        item.classification,
      );
    } catch (error: unknown) {
      if (error instanceof EncryptionMetaError && error.reason === "parse") {
        this.emit({ kind: "encryptionParseError", error: error.cause });
      }
      throw error;
    }
    await this.applyEntry(decoded);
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
    if (this.failedInlays.length === 0) return null;
    return (
      `Failed to restore ${this.failedInlays.length} inlay item(s) because local storage writes failed. ` +
      `The database replacement was not applied. First failed item: ${this.failedInlays[0]}`
    );
  }

  async run(source: LocalBackupSource): Promise<RestoredArchive<TSink>> {
    const reader = new ArchiveReader({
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
      coldInventory: this.coldInventory,
      restoredColdKeys: this.restoredColdKeys,
      invalidInlays: this.invalidInlays,
      skippedExtensions: this.skippedExtensions,
    };
  }
}

/**
 * Restores a backup archive using pull-based container iteration and typed entry
 * decoding while delegating persistence and decoding details to a host port.
 * 풀(pull) 기반 컨테이너 순회와 타입 지정 엔트리 디코딩을 사용해 백업 아카이브를
 * 복원하며, 영속화 및 디코딩 세부 사항은 호스트 포트에 위임합니다.
 */
export class ArchiveRestorer<TSink extends AbortableSink> {
  private readonly host: ArchiveHost<TSink>;
  private readonly observer: ArchiveObserver | undefined;

  constructor(host: ArchiveHost<TSink>, observer?: ArchiveObserver) {
    this.host = host;
    this.observer = observer;
  }

  /**
   * Executes one isolated restore pass over the given backup source.
   * 지정된 백업 소스에 대해 격리된 복원 패스를 한 번 실행합니다.
   */
  async restore(source: LocalBackupSource): Promise<RestoredArchive<TSink>> {
    return await new RestorePass<TSink>(this.host, this.observer).run(source);
  }
}
