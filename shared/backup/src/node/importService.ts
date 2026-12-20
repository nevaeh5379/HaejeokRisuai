import { restoreUpstreamPluginStorage } from "../upstreamPluginStorage.ts";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import type {
  LocalBackupImportJobCreated,
  LocalBackupImportJobCompletion,
  LocalBackupImportJobProgress,
  LocalBackupImportProgress,
  LocalBackupImportUploadState,
} from "../api.ts";
import type { JsonObject } from "../../../protocol/json.ts";
import {
  getColdStorageBackupKey,
  isColdStorageBackupData,
} from "../coldStorage.ts";
import { normalizeBackupAssetPath } from "../entryPolicy.ts";
import {
  iterateLegacyBackupSqlRecords,
  type LegacyBackupSqlRecord,
} from "../legacyRecords.ts";
import { Fragment, Manifest, MANIFEST_NAME } from "../stream/databaseBackup.ts";
import { decodeLegacyBackupDatabase } from "./legacyFormat.ts";
import {
  LocalBackupImportJobError,
  LocalBackupImportJobStore,
} from "./importJobStore.ts";
import {
  BACKUP_IMPORT_MAX_LEGACY_DATABASE_ENTRY_BYTES,
  BACKUP_IMPORT_MAX_NATIVE_DATABASE_ENTRY_BYTES,
  BackupImportStagingStore,
  type BackupImportEntryWriter,
  type BackupImportStreamHandlers,
  type BackupImportStreamSession,
  type BufferedBackupEntry,
  type StreamedBackupEntry,
} from "./importStagingStore.ts";
import {
  BackupImportUploadError,
  BackupImportUploadStore,
} from "./importUploadStore.ts";
import { ValidatingInlayWriter } from "./importInlayWriter.ts";
import {
  acceptDatabaseRecords,
  type DatabaseImportState,
} from "./importRecordValidation.ts";
import { validateDatabase } from "./importDatabaseValidation.ts";

const DATABASE_STAGE_BATCH_RECORDS = 64;
const DEFAULT_IMPORT_IDLE_TIMEOUT_MS = 60 * 60 * 1000;
const DEFAULT_MAX_ACTIVE_IMPORTS = 1;

export interface LocalBackupImportRestoreResult {
  revision?: number;
  recordCount?: number;
}

export interface LocalBackupImportPreparedState {
  sourceRevision: number;
  databaseRecordCount: number;
}

export interface LocalBackupImportFinalizeProgress {
  phase: "applying" | "committing";
  current: number;
  total: number;
  detail?: string;
}

export interface LocalBackupImportRestoreSession {
  stageDatabaseRecords(
    records: readonly LegacyBackupSqlRecord[],
  ): Promise<void>;
  stageColdStorage(key: string, value: unknown): Promise<void>;
  openAsset(key: string, size: number): Promise<BackupImportEntryWriter>;
  complete(
    prepared: LocalBackupImportPreparedState,
    sourceClientId: unknown,
    onProgress?: (progress: LocalBackupImportFinalizeProgress) => void,
  ): Promise<LocalBackupImportRestoreResult>;
  abort(): Promise<void>;
}

export interface LocalBackupImportAdapter {
  beginRestore(id: string): Promise<LocalBackupImportRestoreSession>;
}

export interface LocalBackupImportRequestOptions {
  totalBytes?: number;
  sourceClientId?: unknown;
}

interface ActiveImport {
  restore: LocalBackupImportRestoreSession;
  parser: BackupImportStreamSession;
  database: DatabaseImportState;
  sourceKind: "direct" | "chunked";
  finalizing: boolean;
  coldEntries: Map<string, string>;
  deferredLegacy?: BufferedBackupEntry;
}

/** Decoded legacy database view; only the cold-storage slot needs a record view. */
interface ImportLegacyDatabase {
  pluginCustomStorage?: JsonObject;
}

function parseImportLegacyDatabase(
  value: unknown,
): ImportLegacyDatabase | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value;
}

interface LocalBackupImportServiceOptions {
  uploads?: BackupImportUploadStore;
  idleTimeoutMs?: number;
  maxActiveImports?: number;
  onProgress?: (
    id: string,
    state: LocalBackupImportJobProgress,
  ) => void;
}

export class LocalBackupImportService {
  private readonly active = new Map<string, Promise<ActiveImport>>();
  private readonly finalizations = new Map<
    string,
    Promise<LocalBackupImportJobCompletion>
  >();
  private readonly idleTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private readonly idleTimeoutMs: number;
  private readonly maxActiveImports: number;
  private readonly onProgress?: (
    id: string,
    state: LocalBackupImportJobProgress,
  ) => void;

  readonly jobs: LocalBackupImportJobStore;
  readonly staging: BackupImportStagingStore;
  private readonly adapter: LocalBackupImportAdapter;
  readonly uploads?: BackupImportUploadStore;
  constructor(
    jobs: LocalBackupImportJobStore,
    staging: BackupImportStagingStore,
    adapter: LocalBackupImportAdapter,
    options: LocalBackupImportServiceOptions = {},
  ) {
    this.jobs = jobs;
    this.staging = staging;
    this.adapter = adapter;
    this.uploads = options.uploads;
    this.onProgress = options.onProgress;
    this.idleTimeoutMs =
      options.idleTimeoutMs ?? DEFAULT_IMPORT_IDLE_TIMEOUT_MS;
    if (!Number.isSafeInteger(this.idleTimeoutMs) || this.idleTimeoutMs <= 0) {
      throw new TypeError("Local backup import idle timeout must be positive");
    }

    this.maxActiveImports =
      options.maxActiveImports ?? DEFAULT_MAX_ACTIVE_IMPORTS;
    if (
      !Number.isSafeInteger(this.maxActiveImports) ||
      this.maxActiveImports <= 0
    ) {
      throw new TypeError("Local backup active import limit must be positive");
    }
  }

  createJob(): LocalBackupImportJobCreated {
    return this.jobs.create();
  }

  authorizeDirectUpload(id: string, uploadToken: string): boolean {
    return this.jobs.authorizeDirectUpload(id, uploadToken);
  }

  progress(id: string): LocalBackupImportJobProgress {
    return this.jobs.progress(id);
  }

  hasActiveImports(): boolean {
    return this.active.size > 0 || this.finalizations.size > 0;
  }

  async wait(id: string): Promise<LocalBackupImportJobCompletion> {
    return await this.jobs.wait(id);
  }

  remove(id: string): void {
    this.clearIdleTimer(id);
    this.jobs.remove(id);
  }

  private clearIdleTimer(id: string): void {
    const timer = this.idleTimers.get(id);
    if (timer) clearTimeout(timer);
    this.idleTimers.delete(id);
  }

  private armIdleTimer(id: string): void {
    this.clearIdleTimer(id);
    const timer = setTimeout(() => {
      void this.expireIdleImport(id);
    }, this.idleTimeoutMs);
    timer.unref();
    this.idleTimers.set(id, timer);
  }

  private async expireIdleImport(id: string): Promise<void> {
    this.clearIdleTimer(id);
    await this.uploads?.cleanup(id).catch(() => {});
    await this.abortActive(id);
    await this.staging.cleanup(id).catch(() => {});
    this.jobs.remove(id);
  }

  private update(input: {
    id: string;
    stage: LocalBackupImportProgress["stage"];
    current: number;
    total: number;
    detail?: string;
  }): void {
    this.jobs.updateProgress(input.id, {
      stage: input.stage,
      current: Math.max(0, input.current),
      total: Math.max(0, input.total),
      ...(input.detail ? { detail: input.detail } : {}),
    });
    this.notifyProgress(input.id);
  }

  private notifyProgress(id: string): void {
    if (!this.onProgress) return;
    try {
      this.onProgress(id, this.jobs.progress(id));
    } catch {
      // Progress reporting is best-effort.
    }
  }

  private beginUpload(id: string, totalBytes: number): void {
    this.jobs.beginUpload(id, totalBytes);
    this.notifyProgress(id);
  }

  private markRestoring(id: string): void {
    this.jobs.markRestoring(id);
    this.notifyProgress(id);
  }

  private settle(
    id: string,
    status: "complete" | "error",
    result: { error?: string | null; revision?: number; recordCount?: number },
  ): void {
    this.jobs.settle(id, status, result);
    this.notifyProgress(id);
  }

  private async stageRecords(
    id: string,
    active: ActiveImport,
    records: readonly LegacyBackupSqlRecord[],
    detail: string,
  ): Promise<void> {
    const baseRecordCount = active.database.recordCount - records.length;
    for (
      let offset = 0;
      offset < records.length;
      offset += DATABASE_STAGE_BATCH_RECORDS
    ) {
      const batch = records.slice(
        offset,
        offset + DATABASE_STAGE_BATCH_RECORDS,
      );
      await active.restore.stageDatabaseRecords(batch);
      this.update({
        id,
        stage: "database",
        current: baseRecordCount + Math.min(records.length, offset + batch.length),
        total: 0,
        detail,
      });
    }
  }

  private async decodeLegacyDatabaseEntry(
    entry: BufferedBackupEntry,
  ): Promise<ImportLegacyDatabase> {
    const decoded = parseImportLegacyDatabase(
      decodeLegacyBackupDatabase(
        new Uint8Array(await fs.readFile(entry.filePath)),
        {
          maxOutputBytes: BACKUP_IMPORT_MAX_LEGACY_DATABASE_ENTRY_BYTES * 2,
        },
      ),
    );
    if (decoded === null) {
      throw new Error("Legacy backup database must be an object");
    }
    return decoded;
  }

  private async deferLegacyEntry(
    active: ActiveImport,
    entry: BufferedBackupEntry,
  ): Promise<void> {
    const retained = `${entry.filePath}.${entry.index}.upstream`;
    await fs.rename(entry.filePath, retained);
    active.deferredLegacy = { ...entry, filePath: retained };
  }

  private async restoreUpstreamColdStorage(
    active: ActiveImport,
    decoded: ImportLegacyDatabase,
    pluginStorage: JsonObject,
  ): Promise<void> {
    decoded.pluginCustomStorage = await restoreUpstreamPluginStorage(
      pluginStorage,
      async (key) => {
        const path = active.coldEntries.get(key);
        if (!path) return undefined;
        const value: unknown = JSON.parse(await fs.readFile(path, "utf8"));
        return value;
      },
    );
  }

  private async stageRecordBatch(
    id: string,
    active: ActiveImport,
    batch: LegacyBackupSqlRecord[],
  ): Promise<void> {
    acceptDatabaseRecords(active.database, batch);
    await active.restore.stageDatabaseRecords(batch);
    this.update({
      id,
      stage: "database",
      current: active.database.recordCount,
      total: 0,
      detail: "Preparing legacy database",
    });
  }

  private async stageLegacyRecords(
    id: string,
    active: ActiveImport,
    decoded: ImportLegacyDatabase,
  ): Promise<void> {
    const batch: LegacyBackupSqlRecord[] = [];
    for (const record of iterateLegacyBackupSqlRecords(decoded, {
      sourceRevision: 0,
      idFactory: randomUUID,
    })) {
      batch.push(record);
      if (batch.length < DATABASE_STAGE_BATCH_RECORDS) continue;
      await this.stageRecordBatch(id, active, batch);
      batch.length = 0;
    }
    if (batch.length > 0) {
      acceptDatabaseRecords(active.database, batch);
      await active.restore.stageDatabaseRecords(batch);
    }
  }

  private async stageLegacyDatabase(
    id: string,
    active: ActiveImport,
    entry: BufferedBackupEntry,
  ): Promise<void> {
    if (active.database.mode !== "unknown" && active.deferredLegacy !== entry) {
      throw new Error("Backup mixes or duplicates database formats");
    }

    active.database.mode = "legacy";
    const decoded = await this.decodeLegacyDatabaseEntry(entry);
    const pluginStorage = decoded.pluginCustomStorage;
    if (
      pluginStorage &&
      (pluginStorage._coldpluginIndex || pluginStorage._coldplugin)
    ) {
      if (!active.finalizing) {
        await this.deferLegacyEntry(active, entry);
        return;
      }
      await this.restoreUpstreamColdStorage(active, decoded, pluginStorage);
    }
    await this.stageLegacyRecords(id, active, decoded);
  }

  private async stageDatabaseStreamEntry(
    id: string,
    active: ActiveImport,
    entry: BufferedBackupEntry,
  ): Promise<void> {
    if (active.database.mode === "legacy") {
      throw new Error("Backup mixes legacy and streaming database formats");
    }

    active.database.mode = "stream";
    const decoded = decodeLegacyBackupDatabase(
      new Uint8Array(await fs.readFile(entry.filePath)),
      { maxOutputBytes: BACKUP_IMPORT_MAX_NATIVE_DATABASE_ENTRY_BYTES * 2 },
    );

    if (entry.name === MANIFEST_NAME) {
      if (active.database.manifest) {
        throw new Error("Backup contains more than one streaming manifest");
      }

      const manifest = Manifest.read(decoded);
      if (!manifest) {
        throw new Error("Portable database stream manifest is invalid");
      }

      active.database.manifest = manifest;
      return;
    }

    if (active.database.manifest) {
      throw new Error("Database stream fragment appears after the manifest");
    }

    const nameIndex = Fragment.parseName(entry.name);
    if (nameIndex !== active.database.expectedFragmentIndex) {
      throw new Error(
        `Streaming backup fragment order is incomplete; expected ${active.database.expectedFragmentIndex}, got ${String(nameIndex)}`,
      );
    }

    const fragment = Fragment.read(decoded, {
      expectedIndex: active.database.expectedFragmentIndex,
    });
    if (!fragment) {
      throw new Error(`Invalid portable database fragment: ${entry.name}`);
    }

    const records = fragment.records;
    const before = active.database.recordCount;
    acceptDatabaseRecords(active.database, records);
    try {
      await this.stageRecords(id, active, records, entry.name);
    } catch (error) {
      active.database.recordCount = before;
      throw error;
    }
    active.database.expectedFragmentIndex++;
  }

  private async stageColdStorageEntry(
    id: string,
    active: ActiveImport,
    entry: BufferedBackupEntry,
  ): Promise<void> {
    const key = getColdStorageBackupKey(entry.name);
    if (!key) {
      throw new Error(`Invalid cold storage backup entry '${entry.name}'`);
    }
    const value: unknown = JSON.parse(
      await fs.readFile(entry.filePath, "utf8"),
    );
    const retained = `${entry.filePath}.${entry.index}.upstream`;
    await fs.rename(entry.filePath, retained);
    active.coldEntries.set(key, retained);
    if (isColdStorageBackupData(value)) {
      await active.restore.stageColdStorage(key, value);
    }
    this.update({ id, stage: "coldStorage", current: 1, total: 0, detail: entry.name });
  }

  private async handleBufferedEntry(
    id: string,
    active: ActiveImport,
    entry: BufferedBackupEntry,
  ): Promise<void> {
    switch (entry.kind) {
      case "database":
        await this.stageLegacyDatabase(id, active, entry);
        return;
      case "databaseStream":
        await this.stageDatabaseStreamEntry(id, active, entry);
        return;
      case "coldStorage":
        await this.stageColdStorageEntry(id, active, entry);
        return;
      case "inlay":
        throw new Error("Inlay entries must use the streaming destination");
      case "asset":
        throw new Error("Asset entries must use the streaming destination");
    }
  }

  private requireReadyActive(
    getActive: () => ActiveImport | null,
  ): ActiveImport {
    const current = getActive();
    if (!current) {
      throw new Error("Import session is not ready");
    }
    return current;
  }

  private async openAssetEntryHandler(
    restore: LocalBackupImportRestoreSession,
    id: string,
    entry: StreamedBackupEntry,
  ): Promise<BackupImportEntryWriter> {
    if (entry.kind === "inlay") {
      const destination = await restore.openAsset(
        entry.name,
        entry.size,
      );
      this.update({
        id,
        stage: "inlays",
        current: entry.index,
        total: 0,
        detail: entry.name,
      });
      return new ValidatingInlayWriter(destination, entry.size);
    }
    const key = normalizeBackupAssetPath(entry.name);
    const destination = await restore.openAsset(key, entry.size);
    this.update({
      id,
      stage: "assets",
      current: entry.index,
      total: 0,
      detail: entry.name,
    });
    return destination;
  }

  private createSessionHandlers(
    id: string,
    restore: LocalBackupImportRestoreSession,
    sourceKind: ActiveImport["sourceKind"],
    getActive: () => ActiveImport | null,
  ): BackupImportStreamHandlers {
    return {
      onBeforeFinish: async (): Promise<void> => {
        const current = this.requireReadyActive(getActive);
        if (current.deferredLegacy) {
          await this.stageLegacyDatabase(
            id,
            current,
            current.deferredLegacy,
          );
        }
      },
      onBufferedEntry: async (entry: BufferedBackupEntry): Promise<void> => {
        const current = this.requireReadyActive(getActive);
        await this.handleBufferedEntry(id, current, entry);
      },
      openAssetEntry: async (
        entry: StreamedBackupEntry,
      ): Promise<BackupImportEntryWriter> =>
        await this.openAssetEntryHandler(restore, id, entry),
      onProgress: (progress): void => {
        const stage = sourceKind === "direct" ? "reading" : "uploading";
        this.update({
          id,
          stage,
          current: progress.bytesRead,
          total: progress.totalBytes,
          detail: progress.entryName,
        });
      },
    };
  }

  private async createActive(
    id: string,
    totalBytes: number,
    sourceKind: ActiveImport["sourceKind"],
  ): Promise<ActiveImport> {
    const restore = await this.adapter.beginRestore(id);
    const database: DatabaseImportState = {
      mode: "unknown",
      expectedFragmentIndex: 1,
      recordCount: 0,
      counts: {},
      sourceRevision: null,
      manifest: null,
    };
    const shell = {
      restore,
      database,
      sourceKind,
      finalizing: false,
      coldEntries: new Map<string, string>(),
    };
    let active: ActiveImport | null = null;
    try {
      const parser = await this.staging.createSession(
        id,
        this.createSessionHandlers(id, restore, sourceKind, () => active),
        { totalBytes },
      );
      active = { ...shell, parser };
      return active;
    } catch (error) {
      await restore.abort().catch(() => {});
      throw error;
    }
  }

  private async activeImport(
    id: string,
    totalBytes: number,
    sourceKind: ActiveImport["sourceKind"],
  ): Promise<ActiveImport> {
    let active = this.active.get(id);
    if (!active) {
      if (this.active.size >= this.maxActiveImports) {
        throw new LocalBackupImportJobError(
          "Another local backup import is already active",
        );
      }

      active = this.createActive(id, totalBytes, sourceKind);
      this.active.set(id, active);
    }
    let resolved: ActiveImport;
    try {
      resolved = await active;
    } catch (error) {
      if (this.active.get(id) === active) this.active.delete(id);
      throw error;
    }
    if (resolved.sourceKind !== sourceKind) {
      throw new LocalBackupImportJobError(
        "Local backup import upload mode cannot change after it starts",
      );
    }

    return resolved;
  }

  private async abortActive(id: string): Promise<void> {
    this.clearIdleTimer(id);
    const activePromise = this.active.get(id);
    this.active.delete(id);
    if (!activePromise) return;
    const active = await activePromise.catch(() => null);
    if (!active) return;
    await active.parser.abort().catch(() => {});
    await active.restore.abort().catch(() => {});
  }

  private async completeActive(
    id: string,
    sourceClientId: unknown,
  ): Promise<LocalBackupImportJobCompletion> {
    const activePromise = this.active.get(id);
    if (!activePromise) {
      throw new LocalBackupImportJobError(
        "Local backup import has no active stream",
      );
    }

    const active = await activePromise;
    active.finalizing = true;
    try {
      await active.parser.finish();
      const prepared = validateDatabase(active.database);
      const applyTotal = Math.max(1, prepared.databaseRecordCount - 1);
      this.update({
        id,
        stage: "database",
        current: 0,
        total: applyTotal,
        detail: "Applying prepared database",
      });
      const result = await active.restore.complete(
        prepared,
        sourceClientId,
        (progress): void => {
          this.update({
            id,
            stage: progress.phase === "committing" ? "finalizing" : "database",
            current: progress.current,
            total: progress.total,
            detail: progress.detail,
          });
        },
      );
      this.settle(id, "complete", result);
      return await this.jobs.wait(id);
    } catch (error) {
      await active.parser.abort().catch(() => {});
      await active.restore.abort().catch(() => {});
      const message = error instanceof Error ? error.message : String(error);
      try {
        this.settle(id, "error", { error: message });
      } catch {
        // Settlement is best-effort; the original error is rethrown below.
      }
      throw error;
    } finally {
      this.clearIdleTimer(id);
      this.active.delete(id);
      await this.staging.cleanup(id).catch(() => {});
    }
  }

  async importStream(
    id: string,
    chunks: AsyncIterable<Uint8Array>,
    options: LocalBackupImportRequestOptions = {},
  ): Promise<LocalBackupImportJobCompletion> {
    const totalBytes = Math.max(0, options.totalBytes ?? 0);
    this.beginUpload(id, totalBytes);
    try {
      const active = await this.activeImport(id, totalBytes, "direct");
      await active.parser.writeAll(chunks);
      this.markRestoring(id);
      return await this.completeActive(id, options.sourceClientId);
    } catch (error) {
      await this.abortActive(id);
      const message = error instanceof Error ? error.message : String(error);
      try {
        this.settle(id, "error", { error: message });
      } catch {
        // Settlement is best-effort; the original error is rethrown below.
      }
      throw error;
    }
  }

  async appendUploadChunk(
    id: string,
    offset: number,
    chunks: AsyncIterable<Uint8Array>,
    totalBytes: number,
  ): Promise<LocalBackupImportUploadState> {
    if (!this.uploads) {
      throw new Error("Chunked local backup uploads are not configured");
    }

    const status = this.jobs.progress(id).status;
    if (status !== "pending" && status !== "uploading") {
      throw new LocalBackupImportJobError(
        "Local backup import is not accepting upload chunks",
      );
    }

    if (status === "pending") this.beginUpload(id, totalBytes);
    this.clearIdleTimer(id);

    try {
      const active = await this.activeImport(id, totalBytes, "chunked");
      const state = await this.uploads.append({
        id,
        offset,
        chunks,
        totalBytes,
        consume: async (acceptedChunks): Promise<void> =>
          await active.parser.writeAll(acceptedChunks),
      });
      this.update({
        id,
        stage: "uploading",
        current: state.receivedBytes,
        total: state.totalBytes,
      });
      this.armIdleTimer(id);
      return state;
    } catch (error) {
      if (
        error instanceof BackupImportUploadError ||
        error instanceof LocalBackupImportJobError
      ) {
        this.armIdleTimer(id);
        throw error;
      }
      await this.abortActive(id);
      const message = error instanceof Error ? error.message : String(error);
      try {
        this.settle(id, "error", { error: message });
      } catch {
        // Settlement is best-effort; the original error is rethrown below.
      }
      throw error;
    }
  }

  private isTerminalImportStatus(status: string): boolean {
    return status === "restoring" || status === "complete" || status === "error";
  }

  private async finalizeUploadOnce(
    id: string,
    options: Pick<LocalBackupImportRequestOptions, "sourceClientId"> = {},
  ): Promise<LocalBackupImportJobCompletion> {
    if (!this.uploads) {
      throw new Error("Chunked local backup uploads are not configured");
    }

    const initialStatus = this.jobs.progress(id).status;
    if (this.isTerminalImportStatus(initialStatus)) {
      return await this.jobs.wait(id);
    }

    try {
      await this.uploads.finalize(id);
    } catch (error) {
      if (
        error instanceof BackupImportUploadError &&
        error.code === "upload_finalized" &&
        this.isTerminalImportStatus(this.jobs.progress(id).status)
      ) {
        return await this.jobs.wait(id);
      }
      this.armIdleTimer(id);
      throw error;
    }
    this.markRestoring(id);
    try {
      return await this.completeActive(id, options.sourceClientId);
    } finally {
      await this.uploads.cleanup(id).catch(() => {});
    }
  }

  async finalizeUpload(
    id: string,
    options: Pick<LocalBackupImportRequestOptions, "sourceClientId"> = {},
  ): Promise<LocalBackupImportJobCompletion> {
    this.clearIdleTimer(id);
    const existing = this.finalizations.get(id);
    if (existing) return await existing;
    const operation = this.finalizeUploadOnce(id, options);
    this.finalizations.set(id, operation);
    try {
      return await operation;
    } finally {
      if (this.finalizations.get(id) === operation) {
        this.finalizations.delete(id);
      }
    }
  }

  async cancel(id: string): Promise<void> {
    this.clearIdleTimer(id);
    await this.uploads?.cleanup(id).catch(() => {});
    const active = await this.active.get(id)?.catch(() => null);
    if (active?.finalizing) {
      await this.jobs.wait(id).catch(() => {});
      this.jobs.remove(id);
      return;
    }
    await this.abortActive(id);
    await this.staging.cleanup(id).catch(() => {});
    this.jobs.remove(id);
  }
}