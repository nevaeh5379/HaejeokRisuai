import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import type { LocalBackupImportProgress } from "../api.ts";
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
import { restoreUpstreamPluginStorage } from "../upstreamPluginStorage.ts";
import { decodeLegacyBackupDatabase } from "./legacyFormat.ts";
import {
  BACKUP_IMPORT_MAX_LEGACY_DATABASE_ENTRY_BYTES,
  BACKUP_IMPORT_MAX_NATIVE_DATABASE_ENTRY_BYTES,
  type BackupImportEntryWriter,
  type BackupImportReadProgress,
  type BackupImportStagingStore,
  type BackupImportStreamConsumer,
  type BackupImportStreamSession,
  type BufferedBackupEntry,
  type StreamedBackupEntry,
} from "./importStagingStore.ts";
import { ValidatingInlayWriter } from "./importInlayWriter.ts";
import {
  acceptDatabaseRecords,
  type DatabaseImportState,
} from "./importRecordValidation.ts";
import { validateDatabase } from "./importDatabaseValidation.ts";
import type {
  LocalBackupImportFinalizeProgress,
  LocalBackupImportRestoreResult,
  LocalBackupImportRestoreSession,
} from "./importService.ts";

const DATABASE_STAGE_BATCH_RECORDS = 64;

export type BackupImportSourceKind = "direct" | "chunked";

export interface BackupImportProgressUpdate {
  id: string;
  stage: LocalBackupImportProgress["stage"];
  current: number;
  total: number;
  detail?: string;
}

/**
 * Receives normalized progress updates produced by an {@link ActiveBackupImport}.
 * {@link ActiveBackupImport}가 생성한 정규화된 진행률 업데이트를 수신합니다.
 */
export interface BackupImportProgressReporter {
  reportProgress(update: BackupImportProgressUpdate): void;
}

export interface ActiveBackupImportOpenParams {
  id: string;
  restore: LocalBackupImportRestoreSession;
  staging: BackupImportStagingStore;
  sourceKind: BackupImportSourceKind;
  totalBytes: number;
  progress: BackupImportProgressReporter;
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

function createInitialDatabaseState(): DatabaseImportState {
  return {
    mode: "unknown",
    expectedFragmentIndex: 1,
    recordCount: 0,
    counts: {},
    sourceRevision: null,
    manifest: null,
  };
}

/**
 * Owns the staging parser, database validation state, and entry handlers for
 * one active Node backup import job. Passing `this` directly as the
 * {@link BackupImportStreamConsumer} removes deferred closure indirection.
 * 단일 활성 Node 백업 가져오기 작업의 스테이징 파서, 데이터베이스 검증 상태 및
 * 엔트리 핸들러를 소유합니다. `this`를 {@link BackupImportStreamConsumer}로 직접
 * 전달해 지연 클로저 간접 참조를 제거합니다.
 */
export class ActiveBackupImport implements BackupImportStreamConsumer {
  readonly id: string;
  readonly sourceKind: BackupImportSourceKind;
  private readonly restore: LocalBackupImportRestoreSession;
  private readonly progress: BackupImportProgressReporter;
  private readonly database: DatabaseImportState;
  private readonly coldEntries = new Map<string, string>();
  private deferredLegacy: BufferedBackupEntry | undefined;
  private parser: BackupImportStreamSession | null = null;
  private finalizing = false;

  private constructor(
    id: string,
    restore: LocalBackupImportRestoreSession,
    sourceKind: BackupImportSourceKind,
    progress: BackupImportProgressReporter,
  ) {
    this.id = id;
    this.restore = restore;
    this.sourceKind = sourceKind;
    this.progress = progress;
    this.database = createInitialDatabaseState();
  }

  /**
   * Opens a staging session bound directly to a new {@link ActiveBackupImport}.
   * Aborts the restore session if creating the staging session fails.
   * 새 {@link ActiveBackupImport}에 직접 바인딩된 스테이징 세션을 엽니다.
   * 스테이징 세션 생성에 실패하면 복원 세션을 중단합니다.
   */
  static async open(
    params: ActiveBackupImportOpenParams,
  ): Promise<ActiveBackupImport> {
    const instance = new ActiveBackupImport(
      params.id,
      params.restore,
      params.sourceKind,
      params.progress,
    );
    try {
      instance.parser = await params.staging.createSession(
        params.id,
        instance,
        { totalBytes: params.totalBytes },
      );
      return instance;
    } catch (error) {
      await params.restore.abort().catch(() => {});
      throw error;
    }
  }

  /**
   * Reports whether final database validation and commit have started.
   * 최종 데이터베이스 검증 및 커밋이 시작되었는지 여부를 반환합니다.
   */
  isFinalizing(): boolean {
    return this.finalizing;
  }

  /**
   * Feeds backup container byte chunks into the staging parser session.
   * 백업 컨테이너 바이트 청크를 스테이징 파서 세션에 공급합니다.
   */
  async writeAll(chunks: AsyncIterable<Uint8Array>): Promise<void> {
    await this.requireParser().writeAll(chunks);
  }

  /**
   * Finishes parsing, validates staged records, and commits the restore session.
   * 파싱을 마치고 스테이징된 레코드를 검증한 뒤 복원 세션을 커밋합니다.
   */
  async complete(
    sourceClientId: unknown,
  ): Promise<LocalBackupImportRestoreResult> {
    this.finalizing = true;
    await this.requireParser().finish();
    const prepared = validateDatabase(this.database);
    const applyTotal = Math.max(1, prepared.databaseRecordCount - 1);
    this.progress.reportProgress({
      id: this.id,
      stage: "database",
      current: 0,
      total: applyTotal,
      detail: "Applying prepared database",
    });
    return await this.restore.complete(
      prepared,
      sourceClientId,
      (finalizeProgress: LocalBackupImportFinalizeProgress): void => {
        this.progress.reportProgress({
          id: this.id,
          stage:
            finalizeProgress.phase === "committing" ? "finalizing" : "database",
          current: finalizeProgress.current,
          total: finalizeProgress.total,
          detail: finalizeProgress.detail,
        });
      },
    );
  }

  /**
   * Aborts both the staging parser and the underlying restore session.
   * 스테이징 파서와 하위 복원 세션을 모두 중단합니다.
   */
  async abort(): Promise<void> {
    await this.parser?.abort().catch(() => {});
    await this.restore.abort().catch(() => {});
  }

  /**
   * Resolves a deferred legacy database after all cold-storage entries arrive.
   * 모든 콜드 스토리지 엔트리가 도착한 뒤 지연된 레거시 데이터베이스를 해석합니다.
   */
  async onBeforeFinish(): Promise<void> {
    if (this.deferredLegacy) {
      await this.stageLegacyDatabase(this.deferredLegacy);
    }
  }

  /**
   * Opens a streaming destination for an asset or validated inlay entry.
   * 에셋 또는 검증된 인레이 엔트리를 위한 스트리밍 대상을 엽니다.
   */
  async openAssetEntry(
    entry: StreamedBackupEntry,
  ): Promise<BackupImportEntryWriter> {
    if (entry.kind === "inlay") {
      const destination = await this.restore.openAsset(entry.name, entry.size);
      this.progress.reportProgress({
        id: this.id,
        stage: "inlays",
        current: entry.index,
        total: 0,
        detail: entry.name,
      });
      return new ValidatingInlayWriter(destination, entry.size);
    }
    const key = normalizeBackupAssetPath(entry.name);
    const destination = await this.restore.openAsset(key, entry.size);
    this.progress.reportProgress({
      id: this.id,
      stage: "assets",
      current: entry.index,
      total: 0,
      detail: entry.name,
    });
    return destination;
  }

  /**
   * Stages a buffered database, database stream, or cold-storage entry.
   * 버퍼링된 데이터베이스, 데이터베이스 스트림, 또는 콜드 스토리지 엔트리를 스테이징합니다.
   */
  async consumeBufferedEntry(entry: BufferedBackupEntry): Promise<void> {
    switch (entry.kind) {
      case "database":
        await this.stageLegacyDatabase(entry);
        return;
      case "databaseStream":
        await this.stageDatabaseStreamEntry(entry);
        return;
      case "coldStorage":
        await this.stageColdStorageEntry(entry);
        return;
      case "inlay":
        throw new Error("Inlay entries must use the streaming destination");
      case "asset":
        throw new Error("Asset entries must use the streaming destination");
    }
  }

  /**
   * Forwards byte read progress from the staging parser session.
   * 스테이징 파서 세션의 바이트 읽기 진행률을 전달합니다.
   */
  onReadProgress(progress: BackupImportReadProgress): void {
    const stage = this.sourceKind === "direct" ? "reading" : "uploading";
    this.progress.reportProgress({
      id: this.id,
      stage,
      current: progress.bytesRead,
      total: progress.totalBytes,
      detail: progress.entryName,
    });
  }

  private requireParser(): BackupImportStreamSession {
    if (!this.parser) {
      throw new Error("Import session is not ready");
    }
    return this.parser;
  }

  private async stageRecords(
    records: readonly LegacyBackupSqlRecord[],
    detail: string,
  ): Promise<void> {
    const baseRecordCount = this.database.recordCount - records.length;
    for (
      let offset = 0;
      offset < records.length;
      offset += DATABASE_STAGE_BATCH_RECORDS
    ) {
      const batch = records.slice(
        offset,
        offset + DATABASE_STAGE_BATCH_RECORDS,
      );
      await this.restore.stageDatabaseRecords(batch);
      this.progress.reportProgress({
        id: this.id,
        stage: "database",
        current:
          baseRecordCount + Math.min(records.length, offset + batch.length),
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

  private async deferLegacyEntry(entry: BufferedBackupEntry): Promise<void> {
    const retained = `${entry.filePath}.${entry.index}.upstream`;
    await fs.rename(entry.filePath, retained);
    this.deferredLegacy = { ...entry, filePath: retained };
  }

  private async restoreUpstreamColdStorage(
    decoded: ImportLegacyDatabase,
    pluginStorage: JsonObject,
  ): Promise<void> {
    decoded.pluginCustomStorage = await restoreUpstreamPluginStorage(
      pluginStorage,
      async (key) => {
        const path = this.coldEntries.get(key);
        if (!path) return undefined;
        const value: unknown = JSON.parse(await fs.readFile(path, "utf8"));
        return value;
      },
    );
  }

  private async stageRecordBatch(batch: LegacyBackupSqlRecord[]): Promise<void> {
    acceptDatabaseRecords(this.database, batch);
    await this.restore.stageDatabaseRecords(batch);
    this.progress.reportProgress({
      id: this.id,
      stage: "database",
      current: this.database.recordCount,
      total: 0,
      detail: "Preparing legacy database",
    });
  }

  private async stageLegacyRecords(
    decoded: ImportLegacyDatabase,
  ): Promise<void> {
    const batch: LegacyBackupSqlRecord[] = [];
    for (const record of iterateLegacyBackupSqlRecords(decoded, {
      sourceRevision: 0,
      idFactory: randomUUID,
    })) {
      batch.push(record);
      if (batch.length < DATABASE_STAGE_BATCH_RECORDS) continue;
      await this.stageRecordBatch(batch);
      batch.length = 0;
    }
    if (batch.length > 0) {
      acceptDatabaseRecords(this.database, batch);
      await this.restore.stageDatabaseRecords(batch);
    }
  }

  private async stageLegacyDatabase(
    entry: BufferedBackupEntry,
  ): Promise<void> {
    if (this.database.mode !== "unknown" && this.deferredLegacy !== entry) {
      throw new Error("Backup mixes or duplicates database formats");
    }

    this.database.mode = "legacy";
    const decoded = await this.decodeLegacyDatabaseEntry(entry);
    const pluginStorage = decoded.pluginCustomStorage;
    if (
      pluginStorage &&
      (pluginStorage._coldpluginIndex || pluginStorage._coldplugin)
    ) {
      if (!this.finalizing) {
        await this.deferLegacyEntry(entry);
        return;
      }
      await this.restoreUpstreamColdStorage(decoded, pluginStorage);
    }
    await this.stageLegacyRecords(decoded);
  }

  private async stageDatabaseStreamEntry(
    entry: BufferedBackupEntry,
  ): Promise<void> {
    if (this.database.mode === "legacy") {
      throw new Error("Backup mixes legacy and streaming database formats");
    }

    this.database.mode = "stream";
    const decoded = decodeLegacyBackupDatabase(
      new Uint8Array(await fs.readFile(entry.filePath)),
      { maxOutputBytes: BACKUP_IMPORT_MAX_NATIVE_DATABASE_ENTRY_BYTES * 2 },
    );
    if (entry.name === MANIFEST_NAME) {
      this.acceptStreamManifest(decoded);
      return;
    }
    await this.acceptStreamFragment(entry.name, decoded);
  }

  private acceptStreamManifest(decoded: unknown): void {
    if (this.database.manifest) {
      throw new Error("Backup contains more than one streaming manifest");
    }
    const manifest = Manifest.read(decoded);
    if (!manifest) {
      throw new Error("Portable database stream manifest is invalid");
    }
    this.database.manifest = manifest;
  }

  private async acceptStreamFragment(
    entryName: string,
    decoded: unknown,
  ): Promise<void> {
    if (this.database.manifest) {
      throw new Error("Database stream fragment appears after the manifest");
    }

    const nameIndex = Fragment.parseName(entryName);
    if (nameIndex !== this.database.expectedFragmentIndex) {
      throw new Error(
        `Streaming backup fragment order is incomplete; expected ${this.database.expectedFragmentIndex}, got ${String(nameIndex)}`,
      );
    }

    const fragment = Fragment.read(decoded, {
      expectedIndex: this.database.expectedFragmentIndex,
    });
    if (!fragment) {
      throw new Error(`Invalid portable database fragment: ${entryName}`);
    }

    const records = fragment.records;
    const before = this.database.recordCount;
    acceptDatabaseRecords(this.database, records);
    try {
      await this.stageRecords(records, entryName);
    } catch (error) {
      this.database.recordCount = before;
      throw error;
    }
    this.database.expectedFragmentIndex++;
  }

  private async stageColdStorageEntry(
    entry: BufferedBackupEntry,
  ): Promise<void> {
    const key = getColdStorageBackupKey(entry.name);
    if (!key) {
      throw new Error(`Invalid cold storage backup entry '${entry.name}'`);
    }
    const value: unknown = JSON.parse(await fs.readFile(entry.filePath, "utf8"));
    const retained = `${entry.filePath}.${entry.index}.upstream`;
    await fs.rename(entry.filePath, retained);
    this.coldEntries.set(key, retained);
    if (isColdStorageBackupData(value)) {
      await this.restore.stageColdStorage(key, value);
    }
    this.progress.reportProgress({
      id: this.id,
      stage: "coldStorage",
      current: 1,
      total: 0,
      detail: entry.name,
    });
  }
}
