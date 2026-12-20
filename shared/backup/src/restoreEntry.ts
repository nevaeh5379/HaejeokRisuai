import { isColdStorageBackupData } from "./coldStorage.ts";
import {
  getColdStorageBackupKey,
  getInlayBackupKey,
  normalizeBackupAssetPath,
  type BackupEntryClassification,
} from "./entryPolicy.ts";

export interface AccountBackupEncryptionMetadata {
  type: "account";
  time: number;
}

export interface BackupRestoreEntryHandlers {
  onEncryption(metadata: AccountBackupEncryptionMetadata): Promise<void> | void;
  onEncryptionParseError?(error: unknown): Promise<void> | void;
  onDatabase(data: Uint8Array): Promise<void> | void;
  onDatabaseStream(
    normalizedName: string,
    data: Uint8Array,
  ): Promise<void> | void;
  onInlay(inlayKey: string, data: Uint8Array): Promise<void> | void;
  onColdStorage(
    coldStorageKey: string,
    value: unknown,
    entryName: string,
  ): Promise<void> | void;
  onPluginColdStorage?(
    key: string,
    value: unknown,
    name: string,
  ): Promise<void> | void;
  onInvalidColdStorage?(
    coldStorageKey: string,
    entryName: string,
  ): Promise<void> | void;
  onColdStorageParseError?(
    coldStorageKey: string,
    entryName: string,
    error: unknown,
  ): Promise<void> | void;
  onAsset(assetPath: string, data: Uint8Array): Promise<void> | void;
}

function parseEncryptionTime(value: unknown): number | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  if (!("type" in value) || !("time" in value)) return null;
  if (value.type !== "account") return null;
  const time = value.time;
  if (typeof time !== "number" || !Number.isFinite(time) || time <= 0) {
    return null;
  }
  return time;
}

async function dispatchEncryptionEntry(
  data: Uint8Array,
  handlers: BackupRestoreEntryHandlers,
  textDecoder: TextDecoder,
): Promise<void> {
  let value: unknown;
  try {
    value = JSON.parse(textDecoder.decode(data));
  } catch (error: unknown) {
    await handlers.onEncryptionParseError?.(error);
    throw new Error(
      "This backup is encrypted, but its encryption metadata is invalid.",
      { cause: error },
    );
  }
  const time = parseEncryptionTime(value);
  if (time === null) {
    throw new Error(
      "This backup is encrypted, but its encryption metadata is incomplete.",
    );
  }

  const metadata: AccountBackupEncryptionMetadata = {
    type: "account",
    time,
  };
  await handlers.onEncryption(metadata);
}

async function dispatchColdStorageEntry(
  name: string,
  data: Uint8Array,
  handlers: BackupRestoreEntryHandlers,
  textDecoder: TextDecoder,
): Promise<void> {
  const coldStorageKey: string | null = getColdStorageBackupKey(name);
  if (!coldStorageKey) {
    throw new Error(`Invalid cold storage backup entry: ${name}`);
  }

  try {
    const value: unknown = JSON.parse(textDecoder.decode(data));
    if (!isColdStorageBackupData(value)) {
      if (handlers.onPluginColdStorage) {
        await handlers.onPluginColdStorage(coldStorageKey, value, name);
      } else await handlers.onInvalidColdStorage?.(coldStorageKey, name);
      return;
    }
    await handlers.onColdStorage(coldStorageKey, value, name);
  } catch (error: unknown) {
    await handlers.onColdStorageParseError?.(coldStorageKey, name, error);
  }
}

async function dispatchDatabaseStreamEntry(
  name: string,
  data: Uint8Array,
  normalized: string | null,
  handlers: BackupRestoreEntryHandlers,
): Promise<void> {
  if (!normalized) {
    throw new Error(`Invalid streaming database entry name: ${name}`);
  }

  await handlers.onDatabaseStream(normalized, data);
}

async function dispatchInlayEntry(
  name: string,
  data: Uint8Array,
  handlers: BackupRestoreEntryHandlers,
): Promise<void> {
  const inlayKey: string | null = getInlayBackupKey(name);
  if (!inlayKey) throw new Error(`Invalid inlay backup entry: ${name}`);
  await handlers.onInlay(inlayKey, data);
}

export interface DispatchBackupRestoreEntryOptions {
  handlers: BackupRestoreEntryHandlers;
  textDecoder?: TextDecoder;
}

/**
 * Dispatches a classified backup entry to host-provided persistence hooks.
 * Format validation and logical target derivation stay in backup-core while
 * platform-specific writes remain in the host. Payload bytes are never copied.
 */
export async function dispatchBackupRestoreEntry(
  name: string,
  data: Uint8Array,
  classification: BackupEntryClassification,
  options: DispatchBackupRestoreEntryOptions,
): Promise<void> {
  const { handlers } = options;
  const textDecoder = options.textDecoder ?? new TextDecoder();
  switch (classification.kind) {
    case "encryption":
      await dispatchEncryptionEntry(data, handlers, textDecoder);
      return;
    case "database":
      await handlers.onDatabase(data);
      return;
    case "databaseStream":
      await dispatchDatabaseStreamEntry(
        name,
        data,
        classification.normalized,
        handlers,
      );
      return;
    case "inlay":
      await dispatchInlayEntry(name, data, handlers);
      return;
    case "coldStorage":
      await dispatchColdStorageEntry(name, data, handlers, textDecoder);
      return;
    case "asset": {
      const assetPath: string = normalizeBackupAssetPath(name);
      await handlers.onAsset(assetPath, data);
      return;
    }
    case "extension":
      throw new Error(`Unsupported backup extension entry: ${name}`);
    case "invalid":
      throw new Error(`Invalid backup entry path: ${name}`);
  }
}
