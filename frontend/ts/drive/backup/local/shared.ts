import { z } from "zod";
import { getLogger } from "@logtape/logtape";
import { LocalWriter } from "../../../core/globalApi.svelte";
import { alertProgress as showProgressAlert } from "../../../gui/alert";
import { isTauri } from "src/ts/core/platform";
import { NodeStorage } from "../../../storage/files/nodeStorage";
import { createLocalBackupExportMetadata } from "@risuai/backup-core/export/plan";
import type { Message } from "@risuai/protocol/domain/database.ts";
import type { Database } from "@risuai/protocol/domain/legacy/database.ts";
import {
  attachPortableDatabaseBranchGraphs,
  loadPortableBranchGraphForExport,
  type PortableBranchGraph,
} from "@risuai/backup-core/format/portableBranches";
import { ensureAllDomains } from "../../../storage/database/domainRegistry.svelte";
import {
  buildPortableLocalBackupDatabase as buildPortableLocalBackupDatabaseCore,
  normalizePortableBackupSnapshot,
} from "@risuai/backup-core/format/databasePreparation";
import { getSqlStorage } from "../../../storage/sql/sqlStorageFactory";
import {
  createLocalBackupProgressReporters,
} from "./progress";
import {
  normalizeLocalBackupPerformance,
  type LocalBackupPerformanceSettings,
} from "../../../storage/backup/localBackupPerformance";
import {
  compatibilityOptions,
  type ColdStorageValueMap,
} from "../../backupCompatibility";
import { normalizeBackupAssetPath } from "@risuai/backup-core/container/entryPolicy";
import { type LocalBackupMode as BackupCoreLocalBackupMode } from "@risuai/backup-core/protocol/api";

export const logger = getLogger(["haejeok", "backup"]);

export const {
  exportProgress: reportLocalBackupProgress,
  restoreProgress: reportLocalBackupRestoreProgress,
} = createLocalBackupProgressReporters((message, progress, stepState): void => {
  showProgressAlert(message, progress, "backup", stepState);
});

export type LocalBackupSqlStorage = Awaited<ReturnType<typeof getSqlStorage>>;

/**
 * Reads local backup performance settings directly from SQL storage.
 * SQL 저장소에서 로컬 백업 성능 설정을 직접 읽음.
 *
 * @returns Normalized local backup performance settings. 정규화된 로컬 백업 성능 설정.
 */
export async function getLocalBackupPerformance(): Promise<LocalBackupPerformanceSettings> {
  const sql = await getSqlStorage();
  const settings = await sql.setting.getMany([
    "localBackupDatabasePageRecords",
    "localBackupFragmentRecords",
    "localBackupWriterBufferKiB",
    "localBackupProgressUpdateMs",
  ]);
  return normalizeLocalBackupPerformance(settings);
}

export async function initializeLocalBackupWriter(
  writer: LocalWriter,
  partial = false,
  mode: LocalBackupMode = "native",
): Promise<boolean> {
  const performance = await getLocalBackupPerformance();
  writer.setBufferSize(performance.writerBufferKiB * 1024);
  reportLocalBackupProgress("selectingDestination", { percent: 1 });
  const backupMode = partial ? "partial" : mode;
  const { baseName } = createLocalBackupExportMetadata(backupMode);
  const initialized = await writer.init(baseName, ["bin", "risubackup"]);
  if (initialized) reportLocalBackupProgress("preparing", { percent: 2 });
  return initialized;
}

export type LocalBackupMode = Exclude<BackupCoreLocalBackupMode, "partial">;

export const normalizeLocalBackupAssetPath = normalizeBackupAssetPath;

const portableBackupDraftSchema = z.record(z.string(), z.json());

/**
 * Bridges a legacy database snapshot into the portable backup draft shape.
 * 레거시 데이터베이스 스냅샷을 이식 가능한 백업 초안 형태로 변환함.
 */
function toPortableBackupDraft(db: Database) {
  const parsed = portableBackupDraftSchema.safeParse(db);
  if (!parsed.success) {
    throw new Error("Failed to prepare portable backup database");
  }
  return parsed.data;
}

export function buildPortableLocalBackupDatabase(
  db: Database,
  mode: LocalBackupMode,
  coldStorageValues?: ColdStorageValueMap,
) {
  return buildPortableLocalBackupDatabaseCore(
    toPortableBackupDraft(db),
    mode,
    coldStorageValues,
    { compatibility: compatibilityOptions },
  );
}

async function loadFullSqlBackupSnapshot(
  onProgress?: (msg: string) => void,
): Promise<Database> {
  const storage = await getSqlStorage();
  if (!storage.isEnabled()) {
    const ok = await storage.init();
    if (!ok || !storage.isEnabled()) {
      throw new Error("Failed to initialize SQL storage for backup snapshot");
    }
  }

  onProgress?.("Reading database snapshot");
  const loaded = await storage.exportSnapshot();
  if (!loaded?.database) {
    throw new Error(
      "SQL storage returned an uninitialized or empty database snapshot",
    );
  }

  return loaded.database;
}

/**
 * Maps a domain {@link Message} to the portable backup wire shape (`chatId` instead of `id`).
 * 도메인 {@link Message}를 이식 가능한 백업 포맷(`id` 대신 `chatId`)으로 변환함.
 *
 * @param message - Domain message record. 도메인 메시지 레코드.
 * @returns Portable message carrying `chatId`. `chatId`를 포함한 이식용 메시지.
 */
function toPortableBranchMessage(
  message: Message,
): Omit<Message, "id"> & { chatId: string } {
  const { id, ...rest } = message;
  return { ...rest, chatId: id };
}

export async function createBackupDatabaseSnapshot(
  onProgress?: (msg: string) => void,
): Promise<Database> {
  const db = await loadFullSqlBackupSnapshot(onProgress);

  ensureAllDomains(db);

  const normalized = normalizePortableBackupSnapshot(db);
  const branchStorage = await getSqlStorage();
  return await attachPortableDatabaseBranchGraphs(normalized, async (chatId) => {
    const graph = await branchStorage.branch.graph(chatId);
    const portableGraph: PortableBranchGraph = {
      ...graph,
      messages: graph.messages.map(toPortableBranchMessage),
    };
    if (portableGraph.branches.length <= 1) return portableGraph;
    return loadPortableBranchGraphForExport(
      chatId,
      () => Promise.resolve(portableGraph),
      async (id, branchId) => {
        const messages = await branchStorage.branch.messages(id, branchId, {
          mode: "full",
        });
        return messages.map(toPortableBranchMessage);
      },
    );
  });
}

export { LEGACY_DATABASE_ENTRY_NAME } from "@risuai/backup-core/container/entryPolicy";

/**
 * Reports whether the active storage is the remote Node storage client.
 * 활성 스토리지가 원격 Node 스토리지 클라이언트인지 반환함.
 */
export function usesRemoteBackupApi(storage: unknown): boolean {
  return storage instanceof NodeStorage;
}

export function selectLocalBackupAssetRestoreMode(
  storage: unknown,
  tauri = isTauri,
): "node" | "tauri" | "browser" {
  if (usesRemoteBackupApi(storage)) return "node";
  return tauri ? "tauri" : "browser";
}