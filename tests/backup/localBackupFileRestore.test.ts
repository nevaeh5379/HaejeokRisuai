// @vitest-environment node

import { createReadStream } from "node:fs";
import { mkdtemp, open, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createNodeSqliteExecutor } from "../../drivers/sqlite/adapters/nodeAdapter.ts";
import { SqliteStorage } from "../../drivers/sqlite/storage.ts";
import { PostgresStorage } from "../../drivers/postgres/storage.ts";
import {
  BackupImportService,
  type FinalizeProgress,
  type ImportAdapter,
  type PreparedRestore,
  type RestoreResult,
  type RestoreSession,
} from "../../shared/backup/src/node/import/service.ts";
import { LocalBackupImportJobStore } from "../../shared/backup/src/node/import/jobStore.ts";
import {
  StagingStore,
  type EntryWriter,
} from "../../shared/backup/src/node/import/stagingStore.ts";
import { createBackupContainerEntryHeader } from "../../shared/backup/src/container/stream.ts";
import { LEGACY_DATABASE_ENTRY_NAME } from "../../shared/backup/src/container/entryPolicy.ts";
import {
  LEGACY_COMPRESSED_DATABASE_HEADER_BYTES,
  LEGACY_RAW_DATABASE_HEADER_BYTES,
  LEGACY_STREAM_COMPRESSED_DATABASE_HEADER_BYTES,
  RISU_SAVE_BLOCK_HEADER_BYTES,
} from "../../shared/backup/src/format/legacyHeaders.ts";
import { parseLegacyRestoreBatch, type LegacyBackupSqlRecord } from "../../shared/backup/src/format/legacyRecords.ts";
import type {
  LocalBackupImportJobCompletion,
  LocalBackupImportJobProgress,
} from "../../shared/backup/src/protocol/api.ts";
import { LocalFsStorage } from "../../backend/runtimes/node/storage/assets/assetLocalFsStorage.ts";
import { openDirectRestoreAsset } from "../../backend/runtimes/node/storage/localBackupAssetRestore.ts";
import { createAssetCatalogBatch } from "../../backend/runtimes/node/storage/assetCatalogBatch.ts";
import type { ISqlStorage } from "../../shared/storage/src/sqlStorage.ts";
import {
  createLegacyContainerSampleBackupFile,
  createRawLegacySampleBackupFile,
  createStreamingSampleBackupFile,
  restoreLocalBackupViaClientArchive,
  type ClientRestoreMode,
} from "./clientBackupRestoreHarness.ts";

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const HEADER_PEEK_BYTES = 12;
const CHARACTER_PAGE_SIZE = 100;
const SAMPLE_CHARACTER_LIMIT = 10;
const SAMPLE_CHAT_LIMIT = 3;
const CATALOG_BATCH_SIZE = 256;

const RAW_DATABASE_HEADERS: readonly (readonly number[])[] = [
  RISU_SAVE_BLOCK_HEADER_BYTES,
  LEGACY_RAW_DATABASE_HEADER_BYTES,
  LEGACY_COMPRESSED_DATABASE_HEADER_BYTES,
  LEGACY_STREAM_COMPRESSED_DATABASE_HEADER_BYTES,
];

/**
 * Environment-driven parameters controlling user backup file restore tests.
 * 사용자 백업 파일 복원 테스트를 제어하는 환경 변수 매개변수.
 */
interface BackupRestoreTestConfig {
  backupFilePath: string | null;
  postgresUrl: string | null;
  timeoutMs: number;
}

/**
 * Detected backup input format before streaming into the import service.
 * 가져오기 서비스에 스트리밍하기 전 감지된 백업 입력 포맷.
 */
type BackupInputFormat = "container" | "raw-database";

/**
 * Pull-based byte stream descriptor for a local backup file.
 * 로컬 백업 파일의 풀 기반 바이트 스트림 서술자.
 */
interface OpenedBackupStream {
  format: BackupInputFormat;
  fileBytes: number;
  totalBytes: number;
  chunks: AsyncIterable<Uint8Array>;
}

/**
 * Options accepted by {@link restoreAndVerifyLocalBackupFile}.
 * {@link restoreAndVerifyLocalBackupFile}가 받는 옵션.
 */
export interface RestoreFileTestOptions {
  /** Optional dedicated PostgreSQL connection URL. 선택적 전용 PostgreSQL 연결 URL. */
  postgresUrl?: string;
}

/**
 * Options accepted by {@link restoreAndVerifyLocalBackupFileViaClient}.
 * {@link restoreAndVerifyLocalBackupFileViaClient}가 받는 옵션.
 */
export interface ClientRestoreFileTestOptions extends RestoreFileTestOptions {
  /** Disables the streaming sink to exercise `storage.replace()`. 스트리밍 싱크를 꺼서 `storage.replace()` 경로를 검증. */
  disableStreamSink?: boolean;
}

/**
 * Per-domain counts read back from restored SQL storage.
 * 복원된 SQL 저장소에서 다시 읽어온 도메인별 항목 수.
 */
export interface RestoredDomainCounts {
  settings: number;
  characters: number;
  sampledGroups: number;
  sampledChats: number;
  presets: number;
  personas: number;
  modules: number;
  lorebooks: number;
  authorNotes: number;
  scripts: number;
  pluginCustomStorage: number;
  coldStorage: number;
  assetCatalog: number;
}

/**
 * Summary returned after restoring and verifying a local backup file.
 * 로컬 백업 파일 복원 및 검증 후 반환되는 요약 결과.
 */
export interface LocalBackupRestoreReport {
  filePath: string;
  format: BackupInputFormat | ClientRestoreMode;
  fileBytes: number;
  elapsedMs: number;
  backend: "sqlite" | "postgres";
  revision: number;
  recordCount: number;
  assetCount: number;
  domains: RestoredDomainCounts;
}

/**
 * Mutable progress state captured while an import job runs.
 * 가져오기 작업 실행 중 기록되는 가변 진행률 상태.
 */
interface ProgressTracker {
  last: LocalBackupImportJobProgress | null;
  onProgress: (id: string, state: LocalBackupImportJobProgress) => void;
}

/**
 * Parses an optional positive integer timeout string from environment variables.
 * 환경 변수에서 선택적 양의 정수 타임아웃 문자열을 파싱한다.
 *
 * @param rawTimeout - Raw timeout environment value. 원본 타임아웃 환경 변수 값.
 * @returns Positive timeout in milliseconds, or {@link DEFAULT_TIMEOUT_MS}. 밀리초 단위 양의 타임아웃 또는 {@link DEFAULT_TIMEOUT_MS}.
 */
function parseTimeoutMs(rawTimeout: string): number {
  const parsed = Number.parseInt(rawTimeout.trim(), 10);
  if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  return DEFAULT_TIMEOUT_MS;
}

/**
 * Reads backup restore test parameters from process environment variables.
 * 프로세스 환경 변수에서 백업 복원 테스트 매개변수를 읽는다.
 *
 * @returns Parsed configuration values. 파싱된 설정 값.
 */
function readTestConfig(): BackupRestoreTestConfig {
  const rawFile = process.env.LOCAL_BACKUP_FILE?.trim() ?? "";
  const rawPg = process.env.LOCAL_BACKUP_POSTGRES_URL?.trim() ?? "";
  const rawTimeout = process.env.LOCAL_BACKUP_TEST_TIMEOUT_MS ?? "";
  return {
    backupFilePath: rawFile.length > 0 ? resolve(rawFile) : null,
    postgresUrl: rawPg.length > 0 ? rawPg : null,
    timeoutMs: parseTimeoutMs(rawTimeout),
  };
}

/**
 * Checks whether a byte slice starts with a given header prefix.
 * 바이트 슬라이스가 지정된 헤더 접두사로 시작하는지 확인한다.
 *
 * @param bytes - Leading bytes read from a file. 파일에서 읽은 선두 바이트.
 * @param prefix - Expected header byte sequence. 기대하는 헤더 바이트 시퀀스.
 * @returns `true` when every prefix byte matches. 모든 접두사 바이트가 일치하면 `true`.
 */
function matchesPrefix(
  bytes: Uint8Array,
  prefix: readonly number[],
): boolean {
  if (bytes.byteLength < prefix.length) return false;
  return prefix.every((value, index) => bytes[index] === value);
}

/**
 * Reports whether leading bytes match any standalone RisuSave database header.
 * 선두 바이트가 독립 RisuSave 데이터베이스 헤더와 일치하는지 반환한다.
 *
 * @param header - Leading bytes read from the backup file. 백업 파일에서 읽은 선두 바이트.
 * @returns `true` when the file is a raw database entry. 원시 데이터베이스 엔트리이면 `true`.
 */
function isRawRisuSaveHeader(header: Uint8Array): boolean {
  return RAW_DATABASE_HEADERS.some((prefix) => matchesPrefix(header, prefix));
}

/**
 * Reads up to `length` leading bytes from a file without loading the full file.
 * 파일 전체를 적재하지 않고 선두에서 최대 `length` 바이트를 읽는다.
 *
 * @param filePath - Path to the target file. 대상 파일 경로.
 * @param length - Maximum number of bytes to read. 읽을 최대 바이트 수.
 * @returns Leading byte slice. 선두 바이트 슬라이스.
 */
async function readFileHeader(
  filePath: string,
  length: number,
): Promise<Uint8Array> {
  const handle = await open(filePath, "r");
  try {
    const buffer = new Uint8Array(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * Streams a Node file read stream as Uint8Array chunks.
 * Node 파일 읽기 스트림을 Uint8Array 청크로 흘려보낸다.
 *
 * @param filePath - Path to the file to stream. 스트리밍할 파일 경로.
 * @param prefix - Optional leading entry header bytes. 선택적 선두 엔트리 헤더 바이트.
 * @returns Async iterable yielding file chunks. 파일 청크를 내보내는 비동기 이터러블.
 */
async function* streamFileChunks(
  filePath: string,
  prefix?: Uint8Array,
): AsyncGenerator<Uint8Array> {
  if (prefix) yield prefix;
  const stream = createReadStream(filePath);
  for await (const chunk of stream) {
    if (chunk instanceof Uint8Array) {
      yield chunk;
      continue;
    }
    yield new TextEncoder().encode(String(chunk));
  }
}

/**
 * Opens a backup file as a streaming container source without buffering it in memory.
 * 메모리에 전체를 버퍼링하지 않고 백업 파일을 스트리밍 컨테이너 소스로 연다.
 *
 * @param filePath - Path to a container backup or standalone database.risudat file. 컨테이너 백업 또는 독립 database.risudat 파일 경로.
 * @returns Stream descriptor ready for {@link BackupImportService.importStream}. {@link BackupImportService.importStream}에 바로 전달 가능한 스트림 서술자.
 */
async function openBackupStream(filePath: string): Promise<OpenedBackupStream> {
  const fileStats = await stat(filePath);
  if (!fileStats.isFile()) {
    throw new Error(`Backup path is not a regular file: ${filePath}`);
  }
  if (fileStats.size <= 0) {
    throw new Error(`Backup file is empty: ${filePath}`);
  }
  const header = await readFileHeader(filePath, HEADER_PEEK_BYTES);
  if (isRawRisuSaveHeader(header)) {
    const entryHeader = createBackupContainerEntryHeader(
      LEGACY_DATABASE_ENTRY_NAME,
      fileStats.size,
    );
    return {
      format: "raw-database",
      fileBytes: fileStats.size,
      totalBytes: entryHeader.byteLength + fileStats.size,
      chunks: streamFileChunks(filePath, entryHeader),
    };
  }
  return {
    format: "container",
    fileBytes: fileStats.size,
    totalBytes: fileStats.size,
    chunks: streamFileChunks(filePath),
  };
}

/**
 * Restore session writing staged records, assets, and catalog entries to real storage.
 * 스테이징 레코드·에셋·카탈로그 항목을 실제 저장소에 쓰는 복원 세션.
 */
class SqlRestoreSession implements RestoreSession {
  private readonly storage: ISqlStorage;
  private readonly assetStorage: LocalFsStorage;
  private readonly catalog: ReturnType<typeof createAssetCatalogBatch>;
  private readonly onAssetStored: () => void;

  /**
   * Creates a restore session bound to initialized SQL and filesystem asset storage.
   * 초기화된 SQL 및 파일시스템 에셋 저장소에 바인딩된 복원 세션을 생성한다.
   *
   * @param storage - Target SQL storage implementation. 대상 SQL 저장소 구현체.
   * @param assetStorage - Target local filesystem asset store. 대상 로컬 파일시스템 에셋 저장소.
   * @param catalog - Batched asset catalog writer. 배치 에셋 카탈로그 라이터.
   * @param onAssetStored - Callback invoked once per written asset entry. 에셋 엔트리 기록 시마다 호출되는 콜백.
   */
  constructor(
    storage: ISqlStorage,
    assetStorage: LocalFsStorage,
    catalog: ReturnType<typeof createAssetCatalogBatch>,
    onAssetStored: () => void,
  ) {
    this.storage = storage;
    this.assetStorage = assetStorage;
    this.catalog = catalog;
    this.onAssetStored = onAssetStored;
  }

  /**
   * Appends validated SQL restore records to the durable queue.
   * 검증된 SQL 복원 레코드를 영속 큐에 추가한다.
   *
   * @param records - Batch of SQL restore records. SQL 복원 레코드 배치.
   */
  async stageDatabaseRecords(
    records: readonly LegacyBackupSqlRecord[],
  ): Promise<void> {
    await this.storage.restore.append(parseLegacyRestoreBatch(records));
  }

  /**
   * Appends one serialized cold-storage entry to the restore queue.
   * 직렬화된 콜드 스토리지 항목 하나를 복원 큐에 추가한다.
   *
   * @param key - Cold-storage item key. 콜드 스토리지 항목 키.
   * @param value - Serialized JSON string value. 직렬화된 JSON 문자열 값.
   */
  async stageColdStorage(key: string, value: unknown): Promise<void> {
    if (typeof value !== "string") {
      throw new Error(
        `Cold storage value for '${key}' must be a serialized string`,
      );
    }
    await this.storage.restore.append([{ type: "cold-storage", key, value }]);
  }

  /**
   * Opens a direct filesystem asset writer that catalogs the stored entry.
   * 저장된 항목을 카탈로그에 기록하는 직접 파일시스템 에셋 라이터를 연다.
   *
   * @param key - Normalized asset storage key. 정규화된 에셋 저장소 키.
   * @param size - Expected byte length of the asset. 에셋의 예상 바이트 길이.
   * @returns Direct restore entry writer. 직접 복원 엔트리 라이터.
   */
  async openAsset(key: string, size: number): Promise<EntryWriter> {
    return await openDirectRestoreAsset(
      this.assetStorage,
      key,
      size,
      async (entry) => {
        this.onAssetStored();
        await this.catalog.add(entry);
      },
    );
  }

  /**
   * Flushes pending catalog entries and applies staged SQL restore records.
   * 대기 중인 카탈로그 항목을 플러시하고 스테이징된 SQL 복원 레코드를 적용한다.
   *
   * @param prepared - Validated restore summary. 검증된 복원 요약.
   * @param _sourceClientId - Unused originating client identifier. 미사용 요청 클라이언트 식별자.
   * @param onProgress - Optional apply/commit progress callback. 선택적 적용·커밋 진행률 콜백.
   * @returns Resulting revision and record count. 결과 리비전과 레코드 수.
   */
  async complete(
    prepared: PreparedRestore,
    _sourceClientId: unknown,
    onProgress?: (progress: FinalizeProgress) => void,
  ): Promise<RestoreResult> {
    await this.catalog.finish();
    const result = await this.storage.restore.apply({
      onProgress: (progress) => {
        onProgress?.({
          phase: progress.phase,
          current: progress.applied,
          total: progress.total,
          detail:
            progress.phase === "committing"
              ? "Committing restored database"
              : "Applying restore records",
        });
      },
    });
    return {
      revision: result.revision,
      recordCount: prepared.databaseRecordCount,
    };
  }

  /**
   * Flushes catalog writes and aborts the active SQL restore queue.
   * 카탈로그 쓰기를 플러시하고 활성 SQL 복원 큐를 중단한다.
   */
  async abort(): Promise<void> {
    try {
      await this.catalog.finish();
    } finally {
      await this.storage.restore.abort();
    }
  }
}

/**
 * Import adapter connecting {@link BackupImportService} to a real {@link ISqlStorage}.
 * {@link BackupImportService}를 실제 {@link ISqlStorage}에 연결하는 가져오기 어댑터.
 */
class SqlRestoreAdapter implements ImportAdapter {
  private readonly storage: ISqlStorage;
  private readonly assetStorage: LocalFsStorage;
  private assetCount = 0;

  /**
   * Creates an adapter targeting initialized SQL and asset storage instances.
   * 초기화된 SQL 및 에셋 저장소 인스턴스를 대상으로 하는 어댑터를 생성한다.
   *
   * @param storage - Target SQL storage. 대상 SQL 저장소.
   * @param assetStorage - Target local filesystem asset store. 대상 로컬 파일시스템 에셋 저장소.
   */
  constructor(storage: ISqlStorage, assetStorage: LocalFsStorage) {
    this.storage = storage;
    this.assetStorage = assetStorage;
  }

  /**
   * Returns total assets and inlays written through this adapter.
   * 이 어댑터를 통해 기록된 총 에셋·인레이 수를 반환한다.
   */
  get restoredAssetCount(): number {
    return this.assetCount;
  }

  /**
   * Clears any stale restore queue and opens a fresh {@link SqlRestoreSession}.
   * 이전 복원 큐를 정리하고 새 {@link SqlRestoreSession}을 연다.
   *
   * @returns Ready restore session. 준비된 복원 세션.
   */
  async beginRestore(): Promise<RestoreSession> {
    this.assetCount = 0;
    await this.storage.restore.abort();
    await this.storage.restore.begin({
      sourceRevision: 0,
      recordCount: 0,
    });
    const catalog = createAssetCatalogBatch(
      CATALOG_BATCH_SIZE,
      async (entries) => {
        await this.storage.assetCatalog.upsert(entries);
      },
    );
    return new SqlRestoreSession(
      this.storage,
      this.assetStorage,
      catalog,
      () => {
        this.assetCount += 1;
      },
    );
  }
}

/**
 * Captures the latest progress snapshot emitted by {@link BackupImportService}.
 * {@link BackupImportService}가 내보낸 최신 진행률 스냅샷을 기록한다.
 *
 * @returns Progress tracker object. 진행률 추적 객체.
 */
function createProgressTracker(): ProgressTracker {
  const tracker: ProgressTracker = {
    last: null,
    onProgress: (_id, state) => {
      tracker.last = state;
    },
  };
  return tracker;
}

/**
 * Verifies sampled chats, message pages, and branches for one character or group.
 * 단일 캐릭터 또는 그룹의 샘플 채팅·메시지 페이지·브랜치를 검증한다.
 *
 * @param storage - Restored SQL storage. 복원된 SQL 저장소.
 * @param chaId - Character or group identifier. 캐릭터 또는 그룹 식별자.
 * @returns Number of chats reported for this entry. 해당 항목의 채팅 수.
 */
async function verifyCharacterChats(
  storage: ISqlStorage,
  chaId: string,
): Promise<number> {
  const chatCount = await storage.chat.count(chaId);
  const chats = await storage.chat.list(chaId, {
    offset: 0,
    limit: 20,
  });
  for (const chat of chats.slice(0, SAMPLE_CHAT_LIMIT)) {
    await storage.message.page(chat.id, undefined, 20);
    await storage.branch.list(chat.id);
  }
  return chatCount;
}

/**
 * Paginates all characters/groups and sample-reads leading records without full snapshots.
 * 전체 스냅샷 없이 모든 캐릭터·그룹을 페이지네이션하고 선두 항목을 샘플 검증한다.
 *
 * @param storage - Restored SQL storage. 복원된 SQL 저장소.
 * @returns Total character count and sampled group/chat counts. 전체 캐릭터 수 및 샘플 그룹·채팅 수.
 */
async function verifyCharactersAndChats(storage: ISqlStorage): Promise<{
  characters: number;
  sampledGroups: number;
  sampledChats: number;
}> {
  const characterCount = await storage.character.count();
  let listedCount = 0;
  let sampledCount = 0;
  let sampledGroups = 0;
  let sampledChats = 0;

  for (let offset = 0; offset < characterCount; offset += CHARACTER_PAGE_SIZE) {
    const page = await storage.character.list({
      offset,
      limit: CHARACTER_PAGE_SIZE,
    });
    expect(page.length).toBeGreaterThan(0);
    listedCount += page.length;
    for (const item of page) {
      if (sampledCount >= SAMPLE_CHARACTER_LIMIT) break;
      sampledCount += 1;
      if (item.type === "group") {
        const group = await storage.group.read(item.chaId, "name", "type");
        expect(group.type).toBe("group");
        sampledGroups += 1;
      } else {
        await storage.character.read(item.chaId, "name", "type");
      }
      sampledChats += await verifyCharacterChats(storage, item.chaId);
    }
  }

  expect(listedCount).toBe(characterCount);
  return { characters: characterCount, sampledGroups, sampledChats };
}

/**
 * Reads counts and first pages across auxiliary domains to verify codec decoding.
 * 보조 도메인들의 수와 첫 페이지를 읽어 코덱 디코딩을 검증한다.
 *
 * @param storage - Restored SQL storage. 복원된 SQL 저장소.
 * @returns Auxiliary domain counts. 보조 도메인별 항목 수.
 */
async function verifyAuxiliaryDomains(storage: ISqlStorage): Promise<{
  presets: number;
  personas: number;
  modules: number;
  lorebooks: number;
  authorNotes: number;
  scripts: number;
  pluginCustomStorage: number;
  coldStorage: number;
}> {
  const presets = await storage.preset.count();
  await storage.preset.list({ offset: 0, limit: 100 });
  await storage.preset.active.get();

  const personas = await storage.persona.count();
  await storage.persona.list({ offset: 0, limit: 100 });
  await storage.persona.active.get();

  const modules = await storage.module.count();
  await storage.module.list({ offset: 0, limit: 100 });

  const lorebooks = await storage.lorebook.count();
  await storage.lorebook.list({ offset: 0, limit: 100 });

  const authorNotes = await storage.authorNote.count();
  await storage.authorNote.list({ offset: 0, limit: 100 });

  const scripts = await storage.script.count();
  await storage.script.list({ offset: 0, limit: 100 });

  const pluginCustomStorage = await storage.pluginCustomStorage.count();
  await storage.pluginCustomStorage.keys({ offset: 0, limit: 100 });

  const coldStorage = await storage.coldStorage.count();
  await storage.coldStorage.keys({ offset: 0, limit: 100 });

  return {
    presets,
    personas,
    modules,
    lorebooks,
    authorNotes,
    scripts,
    pluginCustomStorage,
    coldStorage,
  };
}

/**
 * Verifies post-restore SQL storage integrity using bounded, paginated reads.
 * 제한된 페이지네이션 읽기로 복원 후 SQL 저장소 무결성을 검증한다.
 *
 * @param storage - Restored SQL storage instance. 복원된 SQL 저장소 인스턴스.
 * @param expectedAssets - Number of assets and inlays written during restore. 복원 중 기록된 에셋·인레이 수.
 * @param backend - Active database backend identifier. 활성 데이터베이스 백엔드 식별자.
 * @returns Domain count summary. 도메인별 항목 수 요약.
 */
async function verifyRestoredStorage(
  storage: ISqlStorage,
  expectedAssets: number,
  backend: "sqlite" | "postgres",
): Promise<RestoredDomainCounts> {
  const restoreStatus = await storage.restore.status();
  if (restoreStatus !== null) {
    expect(restoreStatus.staged).toBe(0);
    expect(restoreStatus.applied).toBeGreaterThan(0);
  }
  await storage.getState();

  const settingKeys = await storage.setting.keys();
  if (settingKeys.length > 0) {
    await storage.setting.getMany(settingKeys.slice(0, 50));
  }
  await storage.prompt.read();

  const characterSummary = await verifyCharactersAndChats(storage);
  const auxiliary = await verifyAuxiliaryDomains(storage);
  const assetCatalog = await storage.assetCatalog.count();
  if (backend === "sqlite") {
    expect(assetCatalog).toBe(expectedAssets);
  } else {
    expect(assetCatalog).toBeGreaterThanOrEqual(expectedAssets);
  }

  return {
    settings: settingKeys.length,
    ...characterSummary,
    ...auxiliary,
    assetCatalog,
  };
}

/**
 * Opens the requested real SQL storage implementation for a restore run.
 * 복원 실행에 사용할 실제 SQL 저장소 구현체를 연다.
 *
 * @param workDir - Temporary workspace directory for SQLite files. SQLite 파일용 임시 작업 디렉터리.
 * @param postgresUrl - Optional PostgreSQL URL. 선택적 PostgreSQL URL.
 * @returns Initialized storage handle and backend kind. 초기화된 저장소 핸들과 백엔드 종류.
 */
async function openTargetStorage(
  workDir: string,
  postgresUrl?: string,
): Promise<{ storage: ISqlStorage; backend: "sqlite" | "postgres" }> {
  if (postgresUrl) {
    const storage = new PostgresStorage(postgresUrl);
    await storage.init();
    return { storage, backend: "postgres" };
  }
  const executor = createNodeSqliteExecutor(join(workDir, "restored.sqlite"));
  const storage = new SqliteStorage(executor, "node-sqlite");
  await storage.init();
  return { storage, backend: "sqlite" };
}

/**
 * Asserts that a backup import job finished cleanly without errors.
 * 백업 가져오기 작업이 오류 없이 정상 완료되었는지 단언한다.
 *
 * @param completion - Terminal completion payload returned by importStream. importStream이 반환한 종료 완료 페이로드.
 * @param finalStatus - Job status read back from the job store. 작업 저장소에서 다시 읽은 작업 상태.
 */
function assertImportCompleted(
  completion: LocalBackupImportJobCompletion,
  finalStatus: LocalBackupImportJobProgress["status"],
): void {
  expect(completion.status).toBe("complete");
  expect(completion.error ?? null).toBeNull();
  expect(completion.recordCount ?? 0).toBeGreaterThan(0);
  expect(completion.revision ?? 0).toBeGreaterThan(0);
  expect(finalStatus).toBe("complete");
}

/**
 * Streams a local backup file into a real SQL database and verifies restored domains.
 * 로컬 백업 파일을 실제 SQL 데이터베이스로 스트리밍 복원하고 복원된 도메인을 검증한다.
 *
 * @param backupFilePath - Path to the local backup file to restore. 복원할 로컬 백업 파일 경로.
 * @param options - Optional target backend overrides. 선택적 대상 백엔드 오버라이드.
 * @returns Detailed restore verification report. 상세 복원 검증 리포트.
 */
export async function restoreAndVerifyLocalBackupFile(
  backupFilePath: string,
  options: RestoreFileTestOptions = {},
): Promise<LocalBackupRestoreReport> {
  const startedAt = Date.now();
  const target = await withTempRestoreStorage(options.postgresUrl, async ({ storage, assetStorage, backend }) => {
    const adapter = new SqlRestoreAdapter(storage, assetStorage);
    const tracker = createProgressTracker();
    const service = new BackupImportService(
      new LocalBackupImportJobStore(),
      new StagingStore(join(dirnameOf(assetStorage.savePath), "staging")),
      adapter,
      { onProgress: tracker.onProgress },
    );
    const stream = await openBackupStream(backupFilePath);
    const job = service.createJob();
    const completion = await service.importStream(job.id, stream.chunks, {
      totalBytes: stream.totalBytes,
    });
    assertImportCompleted(completion, service.progress(job.id).status);
    const domains = await verifyRestoredStorage(
      storage,
      adapter.restoredAssetCount,
      backend,
    );
    return {
      filePath: backupFilePath,
      format: stream.format,
      fileBytes: stream.fileBytes,
      elapsedMs: Date.now() - startedAt,
      backend,
      revision: completion.revision ?? 0,
      recordCount: completion.recordCount ?? 0,
      assetCount: adapter.restoredAssetCount,
      domains,
    };
  });
  return target;
}

/**
 * Returns the parent directory path for a workspace subdirectory.
 * 작업 공간 하위 디렉터리의 부모 경로를 반환한다.
 *
 * @param targetPath - Child directory path. 하위 디렉터리 경로.
 */
function dirnameOf(targetPath: string): string {
  return resolve(targetPath, "..");
}

/**
 * Runs a callback with fresh real SQL and filesystem asset storage, cleaning up afterward.
 * 새 실제 SQL 및 파일시스템 에셋 저장소로 콜백을 실행하고 종료 시 정리한다.
 *
 * @param postgresUrl - Optional PostgreSQL URL. 선택적 PostgreSQL URL.
 * @param run - Async restore/verify callback. 비동기 복원·검증 콜백.
 */
async function withTempRestoreStorage<T>(
  postgresUrl: string | undefined,
  run: (ctx: {
    storage: ISqlStorage;
    assetStorage: LocalFsStorage;
    backend: "sqlite" | "postgres";
  }) => Promise<T>,
): Promise<T> {
  const workDir = await mkdtemp(join(tmpdir(), "risuai-local-backup-restore-"));
  let storage: ISqlStorage | null = null;
  try {
    const assetStorage = new LocalFsStorage(join(workDir, "assets"));
    await assetStorage.init();
    const opened = await openTargetStorage(workDir, postgresUrl);
    storage = opened.storage;
    return await run({ storage, assetStorage, backend: opened.backend });
  } finally {
    if (storage) await storage.close();
    await rm(workDir, { recursive: true, force: true });
  }
}

/**
 * Restores a local backup file via the client `ArchiveRestorer` path and verifies domains.
 * 클라이언트 `ArchiveRestorer` 경로로 로컬 백업 파일을 복원하고 도메인을 검증한다.
 *
 * @param backupFilePath - Path to the local backup file. 로컬 백업 파일 경로.
 * @param options - Optional backend and stream-sink toggles. 선택적 백엔드·스트림 싱크 옵션.
 * @returns Restore verification report. 복원 검증 리포트.
 */
export async function restoreAndVerifyLocalBackupFileViaClient(
  backupFilePath: string,
  options: ClientRestoreFileTestOptions = {},
): Promise<LocalBackupRestoreReport> {
  const startedAt = Date.now();
  return await withTempRestoreStorage(
    options.postgresUrl,
    async ({ storage, assetStorage, backend }) => {
      const result = await restoreLocalBackupViaClientArchive({
        filePath: backupFilePath,
        storage,
        assetStorage,
        disableStreamSink: options.disableStreamSink,
      });
      const domains = await verifyRestoredStorage(
        storage,
        result.assetCount,
        backend,
      );
      return {
        filePath: backupFilePath,
        format: result.mode,
        fileBytes: result.fileBytes,
        elapsedMs: Date.now() - startedAt,
        backend,
        revision: storage.getRevision(),
        recordCount: domains.characters + domains.settings + domains.presets,
        assetCount: result.assetCount,
        domains,
      };
    },
  );
}

/**
 * Formats a concise one-line summary of a completed backup restore report.
 * 완료된 백업 복원 리포트의 간결한 한 줄 요약을 만든다.
 *
 * @param report - Completed restore verification report. 완료된 복원 검증 리포트.
 * @returns Formatted summary string. 포맷된 요약 문자열.
 */
function formatReportSummary(report: LocalBackupRestoreReport): string {
  return (
    `[local-backup-restore] backend=${report.backend} format=${report.format} ` +
    `bytes=${report.fileBytes} elapsedMs=${report.elapsedMs} ` +
    `records=${report.recordCount} assets=${report.assetCount} ` +
    `characters=${report.domains.characters} settings=${report.domains.settings} ` +
    `coldStorage=${report.domains.coldStorage}`
  );
}

const config = readTestConfig();

describe("local backup file restore harness (real SQLite)", () => {
  it("restores a streaming container backup file into real SQLite", async () => {
    const fixtureDir = await mkdtemp(join(tmpdir(), "risuai-backup-fixture-"));
    try {
      const filePath = await createStreamingSampleBackupFile(fixtureDir);
      const report = await restoreAndVerifyLocalBackupFile(filePath);
      expect(report.format).toBe("container");
      expect(report.backend).toBe("sqlite");
      expect(report.assetCount).toBe(1);
      expect(report.domains.characters).toBe(1);
      expect(report.domains.sampledChats).toBe(1);
      expect(report.domains.assetCatalog).toBe(1);
    } finally {
      await rm(fixtureDir, { recursive: true, force: true });
    }
  });

  it("restores a standalone raw database.risudat file into real SQLite", async () => {
    const fixtureDir = await mkdtemp(join(tmpdir(), "risuai-backup-fixture-"));
    try {
      const filePath = await createRawLegacySampleBackupFile(fixtureDir);
      const report = await restoreAndVerifyLocalBackupFile(filePath);
      expect(report.format).toBe("raw-database");
      expect(report.backend).toBe("sqlite");
      expect(report.domains.characters).toBe(1);
      expect(report.domains.sampledChats).toBe(1);
    } finally {
      await rm(fixtureDir, { recursive: true, force: true });
    }
  });
});

describe("client local backup restore harness (real SQLite)", () => {
  it("restores a streaming backup via client streaming sink", async () => {
    const fixtureDir = await mkdtemp(join(tmpdir(), "risuai-backup-fixture-"));
    try {
      const filePath = await createStreamingSampleBackupFile(fixtureDir);
      const report = await restoreAndVerifyLocalBackupFileViaClient(filePath);
      expect(report.format).toBe("client-stream");
      expect(report.assetCount).toBe(1);
      expect(report.domains.characters).toBe(1);
      expect(report.domains.sampledChats).toBe(1);
    } finally {
      await rm(fixtureDir, { recursive: true, force: true });
    }
  });

  it("restores a streaming backup via client collector and storage.replace()", async () => {
    const fixtureDir = await mkdtemp(join(tmpdir(), "risuai-backup-fixture-"));
    try {
      const filePath = await createStreamingSampleBackupFile(fixtureDir);
      const report = await restoreAndVerifyLocalBackupFileViaClient(filePath, {
        disableStreamSink: true,
      });
      expect(report.format).toBe("client-replace");
      expect(report.assetCount).toBe(1);
      expect(report.domains.characters).toBe(1);
      expect(report.domains.sampledChats).toBe(1);
    } finally {
      await rm(fixtureDir, { recursive: true, force: true });
    }
  });

  it("restores legacy container and raw database via client storage.replace()", async () => {
    const fixtureDir = await mkdtemp(join(tmpdir(), "risuai-backup-fixture-"));
    try {
      const containerPath = await createLegacyContainerSampleBackupFile(fixtureDir);
      const containerReport = await restoreAndVerifyLocalBackupFileViaClient(containerPath);
      expect(containerReport.format).toBe("client-replace");
      expect(containerReport.assetCount).toBe(1);
      expect(containerReport.domains.characters).toBe(1);
      expect(containerReport.domains.sampledChats).toBe(1);

      const rawPath = join(fixtureDir, "database.risudat");
      const rawReport = await restoreAndVerifyLocalBackupFileViaClient(rawPath);
      expect(rawReport.format).toBe("client-replace");
      expect(rawReport.domains.characters).toBe(1);
      expect(rawReport.domains.sampledChats).toBe(1);
    } finally {
      await rm(fixtureDir, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!config.backupFilePath)("user local backup file restore", () => {
  it(
    "restores LOCAL_BACKUP_FILE into a fresh SQLite database without errors",
    async () => {
      if (!config.backupFilePath) {
        throw new Error("LOCAL_BACKUP_FILE is not set");
      }
      const report = await restoreAndVerifyLocalBackupFile(config.backupFilePath);
      console.info(formatReportSummary(report));
      expect(report.recordCount).toBeGreaterThan(0);
    },
    config.timeoutMs,
  );

  it(
    "restores LOCAL_BACKUP_FILE via client ArchiveRestorer path into a fresh SQLite database without errors",
    async () => {
      if (!config.backupFilePath) {
        throw new Error("LOCAL_BACKUP_FILE is not set");
      }
      const report = await restoreAndVerifyLocalBackupFileViaClient(
        config.backupFilePath,
      );
      console.info(formatReportSummary(report));
      expect(report.revision).toBeGreaterThan(0);
    },
    config.timeoutMs,
  );

  it.skipIf(!config.postgresUrl)(
    "restores LOCAL_BACKUP_FILE into LOCAL_BACKUP_POSTGRES_URL without errors",
    async () => {
      if (!config.backupFilePath || !config.postgresUrl) {
        throw new Error(
          "LOCAL_BACKUP_FILE and LOCAL_BACKUP_POSTGRES_URL must be set",
        );
      }
      const report = await restoreAndVerifyLocalBackupFile(
        config.backupFilePath,
        { postgresUrl: config.postgresUrl },
      );
      console.info(formatReportSummary(report));
      expect(report.backend).toBe("postgres");
      expect(report.recordCount).toBeGreaterThan(0);
    },
    config.timeoutMs,
  );
});
