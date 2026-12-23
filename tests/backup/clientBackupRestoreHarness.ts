// @vitest-environment node

import { open, readFile, stat, writeFile, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import type { LocalBackupSource } from "../../shared/backup/src/container/importSource.ts";
import { createBackupContainerEntryHeader } from "../../shared/backup/src/container/stream.ts";
import {
  ArchiveRestorer,
  type ArchiveHost,
  type RestoredArchive,
} from "../../shared/backup/src/restore/archive.ts";
import type { InlayRestoreResult } from "../../shared/backup/src/restore/inlay.ts";
import {
  decodeLegacyBackupDatabase,
  encodeLegacyBackupDatabase,
} from "../../shared/backup/src/node/legacy/format.ts";
import { normalizePortableBackupSnapshot } from "../../shared/backup/src/format/databasePreparation.ts";
import { preparePortableDatabaseForBranchRestore } from "../../shared/backup/src/format/portableBranches.ts";
import { restoreUpstreamPluginStorage } from "../../shared/backup/src/format/upstreamPluginStorage.ts";
import {
  getInlayBackupName,
  LEGACY_DATABASE_ENTRY_NAME,
} from "../../shared/backup/src/container/entryPolicy.ts";
import type { LegacyBackupSqlRecord } from "../../shared/backup/src/format/legacyRecords.ts";
import {
  Fragment,
  Manifest,
} from "../../shared/backup/src/stream/databaseBackup.ts";
import { parseJsonObject } from "../../shared/protocol/jsonValue.ts";
import type { ISqlStorage } from "../../shared/storage/src/sqlStorage.ts";
import { LocalFsStorage } from "../../backend/runtimes/node/storage/assets/assetLocalFsStorage.ts";
import { openDirectRestoreAsset } from "../../backend/runtimes/node/storage/localBackupAssetRestore.ts";
import { createAssetCatalogBatch } from "../../backend/runtimes/node/storage/assetCatalogBatch.ts";
import {
  createSqlPortableDatabaseStreamRestoreSession,
  type PortableDatabaseStreamRestoreSession,
} from "../../frontend/ts/storage/backup/portableDatabaseStreamRestore.ts";
import { legacyDatabaseSchema } from "../../frontend/ts/storage/database/legacyDatabaseSchema.ts";
import { restorePortableDatabaseBranchGraphs } from "../../frontend/ts/storage/sql/portableBranchRestore.ts";

const STREAM_READ_CHUNK_BYTES = 1024 * 1024;
const CATALOG_BATCH_SIZE = 256;

/**
 * Restore mode executed by the client archive harness.
 * 클라이언트 아카이브 하네스가 실행한 복원 모드.
 */
export type ClientRestoreMode = "client-stream" | "client-replace";

/**
 * Input parameters for {@link restoreLocalBackupViaClientArchive}.
 * {@link restoreLocalBackupViaClientArchive} 입력 매개변수.
 */
export interface ClientArchiveRestoreParams {
  filePath: string;
  storage: ISqlStorage;
  assetStorage: LocalFsStorage;
  disableStreamSink?: boolean;
}

/**
 * Summary returned by {@link restoreLocalBackupViaClientArchive}.
 * {@link restoreLocalBackupViaClientArchive} 반환 요약.
 */
export interface ClientArchiveRestoreResult {
  mode: ClientRestoreMode;
  fileBytes: number;
  assetCount: number;
}

/**
 * Closes a file handle if it is currently open.
 * 파일 핸들이 열려 있으면 닫는다.
 *
 * @param handle - Open file handle or null. 열린 파일 핸들 또는 null.
 */
async function closeHandleSafely(handle: FileHandle | null): Promise<void> {
  if (!handle) return;
  await handle.close();
}

/**
 * Creates a pull-based {@link LocalBackupSource} backed by bounded file reads.
 * 제한된 파일 읽기를 사용하는 풀 기반 {@link LocalBackupSource}를 생성한다.
 *
 * @param filePath - Path to the local backup file. 로컬 백업 파일 경로.
 * @returns Streaming backup source descriptor. 스트리밍 백업 소스 서술자.
 */
export async function createFileBackupSource(
  filePath: string,
): Promise<LocalBackupSource> {
  const fileStats = await stat(filePath);
  if (!fileStats.isFile()) {
    throw new Error(`Backup path is not a regular file: ${filePath}`);
  }
  if (fileStats.size <= 0) {
    throw new Error(`Backup file is empty: ${filePath}`);
  }
  return {
    size: fileStats.size,
    stream(): ReadableStream<Uint8Array> {
      let handle: FileHandle | null = null;
      return new ReadableStream<Uint8Array>({
        async pull(controller): Promise<void> {
          try {
            handle ??= await open(filePath, "r");
            const buffer = new Uint8Array(STREAM_READ_CHUNK_BYTES);
            const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, null);
            if (bytesRead <= 0) {
              await closeHandleSafely(handle);
              handle = null;
              controller.close();
              return;
            }
            controller.enqueue(buffer.subarray(0, bytesRead));
          } catch (error) {
            await closeHandleSafely(handle);
            handle = null;
            controller.error(error);
          }
        },
        async cancel(): Promise<void> {
          await closeHandleSafely(handle);
          handle = null;
        },
      });
    },
    async arrayBuffer(): Promise<ArrayBuffer> {
      const bytes = await readFile(filePath);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      return copy.buffer;
    },
  };
}

/**
 * Writes a single asset or inlay payload through direct filesystem restore.
 * 단일 에셋 또는 인레이 페이로드를 직접 파일시스템 복원 경로로 기록한다.
 *
 * @param assetStorage - Target local filesystem asset store. 대상 로컬 파일시스템 에셋 저장소.
 * @param key - Normalized asset or inlay key. 정규화된 에셋 또는 인레이 키.
 * @param data - Raw entry payload bytes. 원본 엔트리 페이로드 바이트.
 * @param onStored - Callback invoked once the asset is written. 에셋 기록 완료 후 호출할 콜백.
 */
async function writeSingleAsset(
  assetStorage: LocalFsStorage,
  key: string,
  data: Uint8Array,
  onStored: (entry: { key: string; size: number }) => Promise<void>,
): Promise<void> {
  const writer = await openDirectRestoreAsset(
    assetStorage,
    key,
    data.byteLength,
    onStored,
  );
  try {
    await writer.write(data);
    await writer.close();
  } catch (error) {
    await writer.abort().catch(() => {
      // Preserve the original write failure.
    });
    throw error;
  }
}

/**
 * Archive host mimicking the Android/Tauri/Web client restore path on real storage.
 * 실제 저장소 위에서 Android/Tauri/Web 클라이언트 복원 경로를 재현하는 아카이브 호스트.
 */
class ClientRestoreHost
  implements ArchiveHost<PortableDatabaseStreamRestoreSession>
{
  private readonly storage: ISqlStorage;
  private readonly assetStorage: LocalFsStorage;
  private readonly catalog: ReturnType<typeof createAssetCatalogBatch>;
  private readonly disableStreamSink: boolean;
  private storedAssets = 0;

  /**
   * Creates a client restore host bound to initialized SQL and asset storage.
   * 초기화된 SQL 및 에셋 저장소에 바인딩된 클라이언트 복원 호스트를 생성한다.
   *
   * @param storage - Target SQL storage. 대상 SQL 저장소.
   * @param assetStorage - Target local filesystem asset storage. 대상 로컬 파일시스템 에셋 저장소.
   * @param disableStreamSink - When true, forces compatibility collector and `storage.replace()`. true이면 호환 컬렉터 및 `storage.replace()` 경로를 강제.
   */
  constructor(
    storage: ISqlStorage,
    assetStorage: LocalFsStorage,
    disableStreamSink: boolean,
  ) {
    this.storage = storage;
    this.assetStorage = assetStorage;
    this.disableStreamSink = disableStreamSink;
    this.catalog = createAssetCatalogBatch(
      CATALOG_BATCH_SIZE,
      async (entries) => {
        await this.storage.assetCatalog.upsert(entries);
      },
    );
  }

  /**
   * Returns total assets and inlays stored during archive reading.
   * 아카이브 읽기 중 저장된 총 에셋·인레이 수를 반환한다.
   */
  get assetCount(): number {
    return this.storedAssets;
  }

  /**
   * Opens an `ISqlStorage.restore` streaming sink, or returns `null` when disabled.
   * `ISqlStorage.restore` 기반 스트리밍 싱크를 열거나 비활성화 시 `null`을 반환한다.
   */
  async createStreamSink(): Promise<PortableDatabaseStreamRestoreSession | null> {
    if (this.disableStreamSink) return null;
    return await createSqlPortableDatabaseStreamRestoreSession(this.storage);
  }

  /**
   * Decodes one streaming database entry payload.
   * 단일 스트리밍 데이터베이스 엔트리 페이로드를 디코딩한다.
   *
   * @param data - Raw entry bytes. 원본 엔트리 바이트.
   */
  decodeStreamValue(data: Uint8Array): Promise<unknown> {
    return Promise.resolve(decodeLegacyBackupDatabase(data));
  }

  /**
   * Decodes a standalone raw RisuSave database payload.
   * 독립 원시 RisuSave 데이터베이스 페이로드를 디코딩한다.
   *
   * @param data - Raw database bytes. 원본 데이터베이스 바이트.
   */
  decodeRawDatabase(data: Uint8Array): Promise<unknown> {
    return Promise.resolve(decodeLegacyBackupDatabase(data));
  }

  /**
   * Stores one inlay asset entry and registers it in the asset catalog.
   * 단일 인레이 에셋 엔트리를 저장하고 에셋 카탈로그에 등록한다.
   *
   * @param key - Inlay identifier key. 인레이 식별자 키.
   * @param data - Raw inlay payload bytes. 원본 인레이 페이로드 바이트.
   */
  async restoreInlay(
    key: string,
    data: Uint8Array,
  ): Promise<InlayRestoreResult> {
    const entryName = getInlayBackupName(key);
    await writeSingleAsset(
      this.assetStorage,
      entryName,
      data,
      async (entry) => {
        this.storedAssets += 1;
        await this.catalog.add(entry);
      },
    );
    return { status: "restored" };
  }

  /**
   * Stores one cold-storage archive value in real SQL cold storage.
   * 단일 콜드 스토리지 아카이브 값을 실제 SQL 콜드 스토리지에 저장한다.
   *
   * @param key - Cold-storage item key. 콜드 스토리지 항목 키.
   * @param value - Decoded cold-storage payload. 디코딩된 콜드 스토리지 페이로드.
   */
  async restoreColdStorage(key: string, value: unknown): Promise<boolean> {
    await this.storage.coldStorage.set(key, value);
    return true;
  }

  /**
   * Stores one upstream plugin cold-storage value in real SQL cold storage.
   * 단일 업스트림 플러그인 콜드 스토리지 값을 실제 SQL 콜드 스토리지에 저장한다.
   *
   * @param key - Plugin cold-storage item key. 플러그인 콜드 스토리지 항목 키.
   * @param value - Decoded plugin cold-storage payload. 디코딩된 플러그인 콜드 스토리지 페이로드.
   */
  async restorePluginColdStorage(key: string, value: unknown): Promise<boolean> {
    await this.storage.coldStorage.set(key, value);
    return true;
  }

  /**
   * Stores one normalized asset entry and registers it in the asset catalog.
   * 정규화된 단일 에셋 엔트리를 저장하고 에셋 카탈로그에 등록한다.
   *
   * @param path - Normalized asset path. 정규화된 에셋 경로.
   * @param data - Raw asset bytes. 원본 에셋 바이트.
   */
  async restoreAsset(path: string, data: Uint8Array): Promise<void> {
    await writeSingleAsset(this.assetStorage, path, data, async (entry) => {
      this.storedAssets += 1;
      await this.catalog.add(entry);
    });
  }

  /**
   * Flushes pending batched asset catalog writes.
   * 대기 중인 배치 에셋 카탈로그 쓰기를 플러시한다.
   */
  async flushAssets(): Promise<void> {
    await this.catalog.finish();
  }
}

/**
 * Resolves the legacy database snapshot value from a completed archive pass.
 * 완료된 아카이브 패스에서 레거시 데이터베이스 스냅샷 값을 해석한다.
 *
 * @param archive - Restored archive summary. 복원된 아카이브 요약.
 * @returns Decoded legacy database value. 디코딩된 레거시 데이터베이스 값.
 */
function resolveLegacySourceValue(
  archive: RestoredArchive<PortableDatabaseStreamRestoreSession>,
): unknown {
  const collected = archive.streamRestore.finishCollected();
  if (collected) {
    if (archive.pendingDatabase || archive.decodedDatabase) {
      throw new Error("Backup mixes legacy and streaming database formats");
    }
    return collected;
  }
  if (archive.decodedDatabase) return archive.decodedDatabase;
  if (archive.pendingDatabase) {
    return decodeLegacyBackupDatabase(archive.pendingDatabase);
  }
  throw new Error("Backup does not contain a database entry");
}

/**
 * Applies a legacy snapshot via `storage.replace()` and restores branch graphs.
 * `storage.replace()`로 레거시 스냅샷을 적용하고 브랜치 그래프를 복원한다.
 *
 * @param storage - Target SQL storage. 대상 SQL 저장소.
 * @param archive - Completed archive pass state. 완료된 아카이브 패스 상태.
 */
async function applyLegacyReplacement(
  storage: ISqlStorage,
  archive: RestoredArchive<PortableDatabaseStreamRestoreSession>,
): Promise<void> {
  const decodedDb = legacyDatabaseSchema.parse(
    resolveLegacySourceValue(archive),
  );
  const prepared = preparePortableDatabaseForBranchRestore(
    normalizePortableBackupSnapshot(decodedDb),
  );
  const pluginStorage = parseJsonObject(prepared.database.pluginCustomStorage);
  if (pluginStorage) {
    prepared.database.pluginCustomStorage = await restoreUpstreamPluginStorage(
      pluginStorage,
      async (key) => {
        const value = await storage.coldStorage.get(key);
        return value === null && !archive.restoredColdKeys.has(key)
          ? undefined
          : value;
      },
    );
  }
  await storage.replace(prepared.database);
  if (Object.keys(prepared.branchGraphs).length > 0) {
    await restorePortableDatabaseBranchGraphs(storage, prepared.branchGraphs);
  }
}

/**
 * Restores a local backup file through the client `ArchiveRestorer` pipeline.
 * 클라이언트 `ArchiveRestorer` 파이프라인으로 로컬 백업 파일을 복원한다.
 *
 * @param params - Backup path, real storage instances, and mode options. 백업 경로·실제 저장소 인스턴스·모드 옵션.
 * @returns Completed restore mode, byte size, and asset count. 완료된 복원 모드·바이트 크기·에셋 수.
 */
export async function restoreLocalBackupViaClientArchive(
  params: ClientArchiveRestoreParams,
): Promise<ClientArchiveRestoreResult> {
  const source = await createFileBackupSource(params.filePath);
  const host = new ClientRestoreHost(
    params.storage,
    params.assetStorage,
    params.disableStreamSink ?? false,
  );
  const restorer = new ArchiveRestorer(host);
  let archive: RestoredArchive<PortableDatabaseStreamRestoreSession> | null =
    null;
  let streamFinished = false;
  try {
    archive = await restorer.restore(source);
    const session = archive.streamRestore.sink;
    if (session) {
      const manifest = archive.streamRestore.manifest;
      if (!manifest) {
        throw new Error("Streaming database manifest is missing");
      }
      await session.finish(manifest);
      streamFinished = true;
      return {
        mode: "client-stream",
        fileBytes: source.size,
        assetCount: host.assetCount,
      };
    }
    await applyLegacyReplacement(params.storage, archive);
    return {
      mode: "client-replace",
      fileBytes: source.size,
      assetCount: host.assetCount,
    };
  } finally {
    const unfinishedSink = archive?.streamRestore.sink ?? null;
    if (unfinishedSink && !streamFinished) {
      await unfinishedSink.abort().catch(() => {
        // Ignore cleanup abort errors.
      });
    }
  }
}

/**
 * Concatenates container entries into a single backup archive buffer.
 * 컨테이너 엔트리들을 단일 백업 아카이브 버퍼로 결합한다.
 *
 * @param entries - Ordered archive entries. 순서대로 배치할 아카이브 엔트리.
 * @returns Encoded container bytes. 인코딩된 컨테이너 바이트.
 */
function buildContainerArchive(
  entries: readonly { name: string; data: Uint8Array }[],
): Uint8Array {
  const parts: Uint8Array[] = [];
  let total = 0;
  for (const entry of entries) {
    const header = createBackupContainerEntryHeader(
      entry.name,
      entry.data.byteLength,
    );
    parts.push(header, entry.data);
    total += header.byteLength + entry.data.byteLength;
  }
  const output = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
}

/**
 * Builds sample streaming backup SQL records including root branch metadata.
 * 루트 브랜치 메타데이터를 포함한 샘플 스트리밍 백업 SQL 레코드를 생성한다.
 *
 * @returns Sample SQL restore records. 샘플 SQL 복원 레코드 목록.
 */
function buildSampleStreamingRecords(): LegacyBackupSqlRecord[] {
  const charId = "11111111-1111-4111-8111-111111111111";
  const chatId = "22222222-2222-4222-8222-222222222222";
  const messageId = "33333333-3333-4333-8333-333333333333";
  const rootBranchId = "main";
  return [
    { type: "meta", formatVersion: 1, revision: 0 },
    { type: "setting", key: "theme", value: "dark" },
    {
      type: "character",
      position: 0,
      id: charId,
      data: { chaId: charId, type: "character", name: "Sample Lady" },
    },
    {
      type: "chat",
      characterId: charId,
      position: 0,
      id: chatId,
      data: { id: chatId, name: "Tea Time", note: "" },
    },
    {
      type: "branch",
      chatId,
      data: {
        id: rootBranchId,
        parentBranchId: null,
        forkMessageId: null,
        headMessageId: messageId,
        reason: "root",
        createdAt: 0,
      },
    },
    { type: "active-branch", chatId, branchId: rootBranchId },
    {
      type: "message",
      chatId,
      id: messageId,
      position: 0,
      originBranchId: rootBranchId,
      data: {
        role: "char",
        data: "Splendid day for a restore test.",
        chatId: messageId,
      },
    },
  ];
}

/**
 * Writes a minimal streaming backup container file for self-contained smoke testing.
 * 자체 스모크 테스트용 최소 스트리밍 백업 컨테이너 파일을 작성한다.
 *
 * @param targetDir - Directory receiving the generated backup file. 생성된 백업 파일을 저장할 디렉터리.
 * @returns Full path to the created backup file. 생성된 백업 파일의 전체 경로.
 */
export async function createStreamingSampleBackupFile(
  targetDir: string,
): Promise<string> {
  const records = buildSampleStreamingRecords();
  const fragmentBytes = await encodeLegacyBackupDatabase(
    Fragment.create(1, records),
  );
  const manifestBytes = await encodeLegacyBackupDatabase(
    Manifest.create({
      revision: 0,
      totalFragments: 1,
      totalRecords: records.length,
      counts: {
        meta: 1,
        setting: 1,
        character: 1,
        chat: 1,
        branch: 1,
        "active-branch": 1,
        message: 1,
      },
    }),
  );
  const archive = buildContainerArchive([
    { name: Fragment.name(1), data: fragmentBytes },
    { name: Manifest.name, data: manifestBytes },
    { name: "assets/sample.txt", data: new TextEncoder().encode("tea") },
  ]);
  const filePath = join(targetDir, "sample-streaming.bin");
  await writeFile(filePath, archive);
  return filePath;
}

/**
 * Writes a standalone raw RisuSave database file for self-contained smoke testing.
 * 자체 스모크 테스트용 독립 원시 RisuSave 데이터베이스 파일을 작성한다.
 *
 * @param targetDir - Directory receiving the generated database file. 생성된 데이터베이스 파일을 저장할 디렉터리.
 * @returns Full path to the created database file. 생성된 데이터베이스 파일의 전체 경로.
 */
export async function createRawLegacySampleBackupFile(
  targetDir: string,
): Promise<string> {
  const charId = "44444444-4444-4444-8444-444444444444";
  const chatId = "55555555-5555-4555-8555-555555555555";
  const encoded = await encodeLegacyBackupDatabase({
    theme: "classic",
    characters: [
      {
        chaId: charId,
        type: "character",
        name: "Legacy Lady",
        chats: [
          {
            id: chatId,
            name: "Legacy Chat",
            message: [
              {
                role: "user",
                data: "Greetings!",
                chatId: "66666666-6666-4666-8666-666666666666",
              },
            ],
          },
        ],
        chatPage: 0,
      },
    ],
  });
  const filePath = join(targetDir, "database.risudat");
  await writeFile(filePath, encoded);
  return filePath;
}

/**
 * Writes a legacy container backup archive containing `database.risudat` and an asset.
 * `database.risudat`와 에셋을 담은 레거시 컨테이너 백업 아카이브를 작성한다.
 *
 * @param targetDir - Directory receiving the archive file. 아카이브 파일을 저장할 디렉터리.
 * @returns Full path to the created archive file. 생성된 아카이브 파일의 전체 경로.
 */
export async function createLegacyContainerSampleBackupFile(
  targetDir: string,
): Promise<string> {
  const rawDbPath = await createRawLegacySampleBackupFile(targetDir);
  const dbBytes = await readFile(rawDbPath);
  const archive = buildContainerArchive([
    { name: LEGACY_DATABASE_ENTRY_NAME, data: dbBytes },
    { name: "assets/legacy.txt", data: new TextEncoder().encode("biscuit") },
  ]);
  const filePath = join(targetDir, "sample-legacy.bin");
  await writeFile(filePath, archive);
  return filePath;
}
