import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { iterateStorageSyncSqlRecords } from "../runtime/storageSyncSource";
import { stripLegacyBranchFields } from "@risuai/backup-core/format/portableBranches";
import {
  Fragment,
  Manifest,
  MAX_FRAGMENT_RECORDS,
  MANIFEST_NAME,
  PREFIX,
  type Fragment as CoreFragment,
  type Manifest as CoreManifest,
  type BackupRecord,
} from "@risuai/backup-core/stream/databaseBackup";
import {
  DEFAULT_LOCAL_BACKUP_PERFORMANCE,
  LOCAL_BACKUP_PERFORMANCE_LIMITS,
} from "./localBackupPerformance";
import { PortableDatabaseStreamCollector } from "@risuai/backup-core/stream/collector";

export {
  MANIFEST_NAME as PORTABLE_DATABASE_STREAM_MANIFEST,
  PREFIX as PORTABLE_DATABASE_STREAM_PREFIX,
  MAX_FRAGMENT_RECORDS as PORTABLE_DATABASE_STREAM_MAX_FRAGMENT_RECORDS,
  PortableDatabaseStreamCollector,
};
export const PORTABLE_DATABASE_STREAM_PAGE_SIZE =
  DEFAULT_LOCAL_BACKUP_PERFORMANCE.databasePageRecords;
export const PORTABLE_DATABASE_STREAM_FRAGMENT_RECORDS =
  DEFAULT_LOCAL_BACKUP_PERFORMANCE.fragmentRecords;

export type PortableDatabaseStreamPersistedRecord = BackupRecord;
export type PortableDatabaseStreamFragment = CoreFragment;
export type PortableDatabaseStreamManifest = CoreManifest;

type PersistedRecord = PortableDatabaseStreamPersistedRecord;
type PersistedRecordType = PersistedRecord["type"];
type StreamRecord =
  | PersistedRecord
  | { type: "cold-storage"; key: string; value: unknown };
type StorageSyncSummary = NonNullable<
  Awaited<ReturnType<ISqlStorage["getStorageSyncSummary"]>>
>;

export interface PortableDatabaseStreamProgress {
  stage: string;
  current: number;
  total: number;
}

export interface PortableDatabaseStreamExportHooks {
  writeFragment(fragment: PortableDatabaseStreamFragment): Promise<void>;
  writeColdStorage(key: string, value: unknown): Promise<void>;
  onRecord?(record: PersistedRecord): void;
  onProgress?(progress: PortableDatabaseStreamProgress): void;
}

/**
 * Builds a shallow clone carrying only the legacy branch fields we remove.
 * 제거할 레거시 브랜치 필드만 담은 얕은 복제본을 만듦.
 *
 * @param value - Chat record payload to clone shallowly. 얕게 복제할 채팅 레코드 페이로드.
 * @returns Shallow copy of the chat record payload. 채팅 레코드 페이로드의 얕은 복제본.
 */
function shallowCloneRecord(
  value: Extract<PersistedRecord, { type: "chat" }>["data"],
): object {
  if (!value || typeof value !== "object") {
    throw new Error("Streamed chat record data must be an object");
  }
  return { ...value };
}

function increment(
  counts: Partial<Record<PersistedRecordType, number>>,
  type: PersistedRecordType,
) {
  counts[type] = (counts[type] ?? 0) + 1;
}

/**
 * Clamps a requested database page size to supported limits.
 * 요청된 데이터베이스 페이지 크기를 지원 범위로 제한함.
 */
function normalizePageSize(value?: number): number {
  const limits = LOCAL_BACKUP_PERFORMANCE_LIMITS.databasePageRecords;
  const requested = value ?? PORTABLE_DATABASE_STREAM_PAGE_SIZE;
  return Math.max(limits.min, Math.min(limits.max, Math.round(requested)));
}

/**
 * Clamps the requested fragment record limit to the stream format bounds.
 * 요청된 프래그먼트 레코드 한도를 스트림 형식 범위로 제한함.
 */
function normalizeFragmentRecordLimit(value?: number): number {
  const limits = LOCAL_BACKUP_PERFORMANCE_LIMITS.fragmentRecords;
  const requested = value ?? PORTABLE_DATABASE_STREAM_FRAGMENT_RECORDS;
  return Math.max(limits.min, Math.min(limits.max, Math.round(requested)));
}

/**
 * Initializes storage when needed and returns its authoritative sync summary.
 * 필요하면 저장소를 초기화하고 권위 있는 동기화 요약을 반환함.
 */
async function requireBackupSummary(
  storage: ISqlStorage,
): Promise<StorageSyncSummary> {
  if (!storage.isEnabled()) {
    const initialized = await storage.init();
    if (!initialized || !storage.isEnabled()) {
      throw new Error("Failed to initialize SQL storage for streaming backup");
    }
  }
  const summary = await storage.getStorageSyncSummary();
  if (!summary?.initialized) {
    throw new Error("Cannot stream an empty database backup");
  }
  return summary;
}

interface StreamExportState {
  hooks: PortableDatabaseStreamExportHooks;
  fragmentIndex: number;
  totalRecords: number;
  fragmentRecords: PersistedRecord[];
  fragmentRecordLimit: number;
  counts: Partial<Record<PersistedRecordType, number>>;
}

/**
 * Writes and clears the buffered fragment when it has records.
 * 버퍼에 레코드가 있으면 프래그먼트를 기록하고 비움.
 */
async function flushStreamFragments(state: StreamExportState): Promise<void> {
  if (state.fragmentRecords.length === 0) return;
  state.fragmentIndex += 1;
  const fragment: PortableDatabaseStreamFragment = Fragment.create(
    state.fragmentIndex,
    state.fragmentRecords,
  );
  state.fragmentRecords = [];
  await state.hooks.writeFragment(fragment);
}

/**
 * Normalizes one streamed record and appends it to the export state.
 * 스트림 레코드 하나를 정규화해 내보내기 상태에 추가함.
 */
async function appendStreamRecord(
  state: StreamExportState,
  record: StreamRecord,
  totalExpected: number,
): Promise<void> {
  if (record.type === "cold-storage") {
    await state.hooks.writeColdStorage(record.key, record.value);
    return;
  }
  increment(state.counts, record.type);
  state.totalRecords++;
  state.hooks.onRecord?.(record);
  state.fragmentRecords.push(
    record.type === "chat"
      ? {
          ...record,
          // Runtime chat documents carry activeBranchId from SQL hydration,
          // but the backup format keeps branch fields only in the graph.
          // stripLegacyBranchFields mutates, so clone before normalizing.
          data: stripLegacyBranchFields(shallowCloneRecord(record.data)),
        }
      : record,
  );
  if (state.fragmentRecords.length >= state.fragmentRecordLimit) {
    await flushStreamFragments(state);
  }
  state.hooks.onProgress?.({
    stage: record.type,
    current: state.totalRecords,
    total: totalExpected,
  });
}

/**
 * Reuses the storage-sync iterator shared by every SQL backend. It performs
 * authoritative revision checks and pages branch messages; the backup layer
 * only groups those bounded records into small container entries.
 */
export async function exportPortableDatabaseStream(
  storage: ISqlStorage,
  hooks: PortableDatabaseStreamExportHooks,
  options: { pageSize?: number; fragmentRecords?: number } = {},
): Promise<PortableDatabaseStreamManifest> {
  const summary = await requireBackupSummary(storage);
  const state: StreamExportState = {
    hooks,
    fragmentIndex: 0,
    totalRecords: 0,
    fragmentRecords: [],
    fragmentRecordLimit: normalizeFragmentRecordLimit(options.fragmentRecords),
    counts: {},
  };
  const pageSize = normalizePageSize(options.pageSize);
  for await (const record of iterateStorageSyncSqlRecords(storage, {
    expectedRevision: summary.revision,
    pageSize,
  })) {
    await appendStreamRecord(state, record, summary.records.total);
  }
  await flushStreamFragments(state);

  return Manifest.create({
    revision: summary.revision,
    totalFragments: state.fragmentIndex,
    totalRecords: state.totalRecords,
    counts: state.counts,
  });
}
