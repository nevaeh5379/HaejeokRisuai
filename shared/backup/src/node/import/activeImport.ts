import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import type { LocalBackupImportProgress } from "../../protocol/api.ts";
import {
  getColdStorageBackupKey,
  isColdStorageBackupData,
} from "../../format/coldStorage.ts";
import { normalizeBackupAssetPath } from "../../container/entryPolicy.ts";
import {
  iterateLegacyBackupSqlRecords,
  type LegacyBackupSqlRecord,
} from "../../format/legacyRecords.ts";
import { Fragment, Manifest, MANIFEST_NAME } from "../../stream/databaseBackup.ts";
import { restoreUpstreamPluginStorage } from "../../format/upstreamPluginStorage.ts";
import { decodeLegacyBackupDatabase } from "../legacy/format.ts";
import {
  BACKUP_IMPORT_MAX_LEGACY_DATABASE_ENTRY_BYTES,
  BACKUP_IMPORT_MAX_NATIVE_DATABASE_ENTRY_BYTES,
  type BufferedEntry,
  type EntryWriter,
  type ReadProgress,
  type StagingSession,
  type StagingStore,
  type StreamConsumer,
  type StreamedEntry,
} from "./stagingStore.ts";
import { ValidatingInlayWriter } from "./inlayWriter.ts";
import {
  acceptDatabaseRecords,
  type DatabaseImportState,
} from "./recordValidation.ts";
import { validateDatabase } from "./databaseValidation.ts";
import type {
  FinalizeProgress,
  RestoreResult,
  RestoreSession,
} from "./service.ts";

const STAGE_BATCH_SIZE = 64;

export type ImportSourceKind = "direct" | "chunked";

export interface ProgressUpdate {
  id: string;
  stage: LocalBackupImportProgress["stage"];
  current: number;
  total: number;
  detail?: string;
}

/**
 * Receives normalized progress updates produced by an {@link ActiveImport}.
 * {@link ActiveImport}가 생성한 정규화 진행률 업데이트 수신 포트.
 */
export interface ProgressReporter {
  reportProgress(update: ProgressUpdate): void;
}

export interface OpenImportParams {
  id: string;
  restore: RestoreSession;
  staging: StagingStore;
  sourceKind: ImportSourceKind;
  totalBytes: number;
  progress: ProgressReporter;
}

/**
 * Decoded legacy database view; only the cold-storage slot needs a record view.
 * 디코딩된 레거시 DB 뷰. 콜드 스토리지 슬롯만 레코드 형태로 노출.
 */
interface LegacyDatabase {
  pluginCustomStorage?: object;
}

/**
 * Narrows an unknown decoded value to a non-array legacy database object view.
 * 미지 디코딩 값을 비배열 레거시 DB 객체 뷰로 좁힘.
 *
 * @param value - Decoded legacy database value. 디코딩된 레거시 DB 값.
 * @returns Legacy database view, or `null` for non-objects and arrays. 레거시 DB 뷰, 비객체·배열이면 `null`.
 */
function asLegacyDatabase(value: unknown): LegacyDatabase | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value;
}

/**
 * Creates initial mutable validation state for one import job's database records.
 * 단일 가져오기 작업 DB 레코드용 초기 가변 검증 상태 생성.
 *
 * @returns Fresh database import state. 초기화된 DB 가져오기 상태.
 */
function initDbState(): DatabaseImportState {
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
 * {@link StreamConsumer} removes deferred closure indirection.
 * 단일 활성 Node 가져오기 작업의 파서·검증 상태·엔트리 처리 소유.
 * `this`를 {@link StreamConsumer}로 직접 넘겨 지연 클로저 제거.
 *
 * @example
 * ```ts
 * // Open, stream, and commit one import job / 단일 가져오기 작업 오픈·스트리밍·커밋
 * const active = await ActiveImport.open({
 *   id: jobId,
 *   restore,
 *   staging,
 *   sourceKind: "direct",
 *   totalBytes,
 *   progress: reporter,
 * });
 * try {
 *   await active.writeAll(chunks);
 *   const result = await active.complete(sourceClientId);
 * } catch (error) {
 *   await active.abort();
 *   throw error;
 * }
 * ```
 */
export class ActiveImport implements StreamConsumer {
  readonly id: string;
  readonly sourceKind: ImportSourceKind;
  private readonly restore: RestoreSession;
  private readonly progress: ProgressReporter;
  private readonly database: DatabaseImportState;
  private readonly coldEntries = new Map<string, string>();
  private deferredDb: BufferedEntry | undefined;
  private parser: StagingSession | null = null;
  private finalizing = false;

  private constructor(
    id: string,
    restore: RestoreSession,
    sourceKind: ImportSourceKind,
    progress: ProgressReporter,
  ) {
    this.id = id;
    this.restore = restore;
    this.sourceKind = sourceKind;
    this.progress = progress;
    this.database = initDbState();
  }

  /**
   * Opens a staging session bound directly to a new {@link ActiveImport}.
   * Aborts the restore session if creating the staging session fails.
   * 새 {@link ActiveImport}에 직접 바인딩된 스테이징 세션 오픈.
   * 세션 생성 실패 시 복원 세션 중단.
   *
   * @param params - Import identifiers, restore session, staging store, and progress sink. 작업 ID·복원 세션·스테이징 저장소·진행률 싱크.
   * @returns Ready active import instance. 준비된 활성 가져오기 인스턴스.
   * @throws Error when creating the staging session fails. 스테이징 세션 생성 실패 시.
   */
  static async open(params: OpenImportParams): Promise<ActiveImport> {
    const instance = new ActiveImport(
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
   * 최종 DB 검증·커밋 시작 여부 반환.
   *
   * @returns `true` once {@link complete} begins finalization. {@link complete} 진입 후 `true`.
   */
  isFinalizing(): boolean {
    return this.finalizing;
  }

  /**
   * Feeds backup container byte chunks into the staging parser session.
   * 컨테이너 바이트 청크를 스테이징 파서 세션에 공급.
   *
   * @param chunks - Async stream of backup container chunks. 백업 컨테이너 청크 비동기 스트림.
   */
  async writeAll(chunks: AsyncIterable<Uint8Array>): Promise<void> {
    await this.requireParser().writeAll(chunks);
  }

  /**
   * Finishes parsing, validates staged records, and commits the restore session.
   * 파싱 종료, 레코드 검증, 복원 세션 커밋.
   *
   * @param sourceClientId - Optional originating client identifier. 선택적 요청 클라이언트 ID.
   * @returns Committed restore revision and record count summary. 커밋된 복원 리비전·레코드 수 요약.
   * @throws Error when parsing completion, validation, or commit fails. 파싱 완료·검증·커밋 실패 시.
   */
  async complete(sourceClientId: unknown): Promise<RestoreResult> {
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
      (p: FinalizeProgress): void => {
        this.progress.reportProgress({
          id: this.id,
          stage: p.phase === "committing" ? "finalizing" : "database",
          current: p.current,
          total: p.total,
          detail: p.detail,
        });
      },
    );
  }

  /**
   * Aborts both the staging parser and the underlying restore session.
   * 스테이징 파서와 하위 복원 세션 동시 중단.
   */
  async abort(): Promise<void> {
    await this.parser?.abort().catch(() => {});
    await this.restore.abort().catch(() => {});
  }

  /**
   * Resolves a deferred legacy database after all cold-storage entries arrive.
   * 모든 콜드 스토리지 도착 후 지연된 레거시 DB 해석.
   */
  async onBeforeFinish(): Promise<void> {
    if (this.deferredDb) {
      await this.stageLegacyDatabase(this.deferredDb);
    }
  }

  /**
   * Opens a streaming destination for an asset or validated inlay entry.
   * 에셋 또는 검증된 인레이 엔트리용 스트리밍 대상 오픈.
   *
   * @param entry - Streamed entry metadata for an asset or inlay. 에셋·인레이 스트림 엔트리 메타데이터.
   * @returns Direct or validating entry writer. 직접 또는 검증 래퍼 엔트리 라이터.
   */
  async openAssetEntry(entry: StreamedEntry): Promise<EntryWriter> {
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
   * 버퍼 DB·스트림·콜드 스토리지 엔트리 스테이징.
   *
   * @param entry - Buffered entry metadata pointing to its scratch file. 임시 파일 경로를 담은 버퍼 엔트리 메타데이터.
   * @throws Error when entry formats are mixed, invalid, or unexpectedly buffered. 포맷 혼용·형식 오류·비정상 버퍼 엔트리 시.
   */
  async consumeBufferedEntry(entry: BufferedEntry): Promise<void> {
    switch (entry.kind) {
      case "database":
        await this.stageLegacyDatabase(entry);
        return;
      case "databaseStream":
        await this.stageStreamEntry(entry);
        return;
      case "coldStorage":
        await this.stageColdEntry(entry);
        return;
      case "inlay":
        throw new Error("Inlay entries must use the streaming destination");
      case "asset":
        throw new Error("Asset entries must use the streaming destination");
    }
  }

  /**
   * Forwards byte read progress from the staging parser session.
   * 스테이징 파서의 바이트 읽기 진행률 전달.
   *
   * @param progress - Read byte count, total bytes, and active entry name. 읽은 바이트·전체 바이트·활성 엔트리 이름.
   */
  onReadProgress(progress: ReadProgress): void {
    const stage = this.sourceKind === "direct" ? "reading" : "uploading";
    this.progress.reportProgress({
      id: this.id,
      stage,
      current: progress.bytesRead,
      total: progress.totalBytes,
      detail: progress.entryName,
    });
  }

  private requireParser(): StagingSession {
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
    for (let offset = 0; offset < records.length; offset += STAGE_BATCH_SIZE) {
      const batch = records.slice(offset, offset + STAGE_BATCH_SIZE);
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

  private async decodeLegacyDb(entry: BufferedEntry): Promise<LegacyDatabase> {
    const decoded = asLegacyDatabase(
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

  private async deferLegacyEntry(entry: BufferedEntry): Promise<void> {
    const retained = `${entry.filePath}.${entry.index}.upstream`;
    await fs.rename(entry.filePath, retained);
    this.deferredDb = { ...entry, filePath: retained };
  }

  private async restorePluginCold(
    decoded: LegacyDatabase,
    pluginStorage: object,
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

  private async stageLegacyRecords(decoded: LegacyDatabase): Promise<void> {
    const batch: LegacyBackupSqlRecord[] = [];
    for (const record of iterateLegacyBackupSqlRecords(decoded, {
      sourceRevision: 0,
      idFactory: randomUUID,
    })) {
      batch.push(record);
      if (batch.length < STAGE_BATCH_SIZE) continue;
      await this.stageRecordBatch(batch);
      batch.length = 0;
    }
    if (batch.length > 0) {
      acceptDatabaseRecords(this.database, batch);
      await this.restore.stageDatabaseRecords(batch);
    }
  }

  private async stageLegacyDatabase(entry: BufferedEntry): Promise<void> {
    if (this.database.mode !== "unknown" && this.deferredDb !== entry) {
      throw new Error("Backup mixes or duplicates database formats");
    }

    this.database.mode = "legacy";
    const decoded = await this.decodeLegacyDb(entry);
    const pluginStorage = decoded.pluginCustomStorage;
    if (
      pluginStorage &&
      (Boolean(
        Object.getOwnPropertyDescriptor(pluginStorage, "_coldpluginIndex")
          ?.value,
      ) ||
        Boolean(
          Object.getOwnPropertyDescriptor(pluginStorage, "_coldplugin")?.value,
        ))
    ) {
      if (!this.finalizing) {
        await this.deferLegacyEntry(entry);
        return;
      }
      await this.restorePluginCold(decoded, pluginStorage);
    }
    await this.stageLegacyRecords(decoded);
  }

  private async stageStreamEntry(entry: BufferedEntry): Promise<void> {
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

  private async stageColdEntry(entry: BufferedEntry): Promise<void> {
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
