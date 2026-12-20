import fs from "node:fs";
import * as path from "path";
import { errorMessage } from "./assetErrorInfo.ts";
import { hexToKey, isHex, keyToHex } from "./assetKeyPaths.ts";

// Concurrency for migration/rollback. Override via RISUAI_MIGRATE_CONCURRENCY env.
// The memory-first default keeps only a few file bodies/uploads live at once.
/** Bounded worker count for migration and rollback runs. 마이그레이션 및 롤백 실행의 제한된 워커 수입니다. */
export const MIGRATE_CONCURRENCY: number = Math.max(
  1,
  parseInt(process.env.RISUAI_MIGRATE_CONCURRENCY || "4", 10) || 4,
);

/** File size above which migration uploads via stream instead of buffer. 마이그레이션이 버퍼 대신 스트림으로 업로드하는 파일 크기 기준입니다. */
export const MIGRATE_STREAM_THRESHOLD: number = 512 * 1024;

/** Progress callback throttle in ms (avoids flooding the client on large sets). 진행률 콜백의 제한 시간(ms)입니다(대용량 집합에서 클라이언트 폭주 방지). */
export const MIGRATE_PROGRESS_INTERVAL_MS: number = 200;

/**
 * Runs an async worker over items with bounded concurrency, collecting no
 * errors itself: worker failures are swallowed so one item cannot abort the
 * whole batch.
 * 제한된 동시성으로 항목 목록에 비동기 워커를 실행합니다. 워커 실패는
 * 삼켜지므로 하나의 항목이 전체 배치를 중단시키지 못합니다.
 */
export async function runWithConcurrency<T>(
  items: T[],
  worker: (item: T, index: number) => Promise<void>,
  concurrency: number,
): Promise<void> {
  const limit = Math.max(1, concurrency | 0);
  let index = 0;
  const workers: Promise<void>[] = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (index < items.length) {
        const current = index++;
        try {
          await worker(items[current], current);
        } catch {
          // Swallow; worker is expected to record its own errors.
          // 삼킴; 워커가 자신의 오류를 기록하는 것으로 간주합니다.
        }
      }
    },
  );
  await Promise.all(workers);
}

/** Progress event emitted by migration and rollback runs. 마이그레이션 및 롤백 실행이 방출하는 진행률 이벤트입니다. */
export interface MigrationProgressEvent {
  current: number;
  total: number;
  migrated?: number;
  skipped?: number;
  downloaded?: number;
  percentage: number;
  currentKey: string;
}

/** Progress event emitted by thumbnail backfill runs. 썸네일 백필 실행이 방출하는 진행률 이벤트입니다. */
export interface ThumbnailProgressEvent {
  type: "progress";
  current: number;
  total: number;
  created: number;
  skipped: number;
  percentage: number;
  currentKey: string;
}

/** Callback receiving migration progress events. 마이그레이션 진행률 이벤트를 수신하는 콜백입니다. */
export type MigrationProgressSink = (progress: MigrationProgressEvent) => void;

/** Callback receiving thumbnail backfill progress events. 썸네일 백필 진행률 이벤트를 수신하는 콜백입니다. */
export type ThumbnailProgressSink = (
  progress: ThumbnailProgressEvent,
) => void;

/** Counters merged into every throttled progress event. 모든 제한된 진행률 이벤트에 병합되는 카운터입니다. */
export type MigrationProgressCounters = () => Partial<
  Pick<MigrationProgressEvent, "migrated" | "skipped" | "downloaded">
>;

/**
 * Builds the throttled progress reporter shared by transfer workers.
 * 전송 워커들이 공유하는 제한된 진행률 보고기를 만듭니다.
 */
export function createThrottledProgressReporter(
  onProgress: MigrationProgressSink | undefined,
  total: number,
  counters: MigrationProgressCounters,
): (completed: number, currentKey: string) => void {
  let lastProgressSent = 0;
  return (completed: number, currentKey: string): void => {
    if (!onProgress) return;
    const now = Date.now();
    const isFinal = completed >= total;
    if (!isFinal && now - lastProgressSent < MIGRATE_PROGRESS_INTERVAL_MS) {
      return;
    }
    lastProgressSent = now;
    onProgress({
      current: completed,
      total,
      ...counters(),
      percentage: total > 0 ? Math.round((completed / total) * 100) : 100,
      currentKey,
    });
  };
}

/**
 * Resolves the set of already-migrated keys, honoring the skip-exists env.
 * exists 확인 건너뛰기 환경 변수를 존중하며 이미 마이그레이션된 키 집합을 해석합니다.
 */
async function resolveExistingKeySet(
  listExistingKeys: () => Promise<string[]>,
): Promise<Set<string> | null> {
  const skipCheck =
    process.env.RISUAI_MIGRATE_SKIP_EXISTS_CHECK === "1" ||
    process.env.RISUAI_MIGRATE_SKIP_EXISTS_CHECK === "true";
  if (skipCheck) return null;
  try {
    const listed = await listExistingKeys();
    return listed.length === 0 ? null : new Set(listed);
  } catch {
    return null;
  }
}

/** Per-file migration state shared by the transfer workers. 전송 워커들이 공유하는 파일별 마이그레이션 상태입니다. */
interface MigrationState {
  migrated: number;
  skipped: number;
  completed: number;
}

/**
 * Uploads one local file unless it is not a file or already migrated.
 * 파일이 아니거나 이미 마이그레이션된 경우가 아니면 로컬 파일 하나를 업로드합니다.
 */
async function transferOneMigratedFile(context: {
  savePath: string;
  existingKeys: Set<string> | null;
  state: MigrationState;
  uploadFile: (hexName: string, key: string, stat: fs.Stats) => Promise<void>;
  hexName: string;
  key: string;
}): Promise<void> {
  const filePath = path.join(context.savePath, context.hexName);
  const stat = await fs.promises.stat(filePath);
  if (!stat.isFile()) return;
  if (context.existingKeys !== null && context.existingKeys.has(context.key)) {
    context.state.skipped++;
    return;
  }
  await context.uploadFile(context.hexName, context.key, stat);
  context.state.migrated++;
}

/** Result of a local-directory migration run. 로컬 디렉터리 마이그레이션 실행 결과입니다. */
export interface DirectoryMigrationResult {
  total: number;
  migrated: number;
  skipped: number;
  errors: string[];
}

/**
 * Migrates one local directory of hex-named files into remote storage.
 * 16진수 이름의 로컬 디렉터리를 원격 저장소로 마이그레이션합니다.
 */
export async function migrateLocalDirectory(options: {
  savePath: string;
  onProgress?: MigrationProgressSink;
  listExistingKeys: () => Promise<string[]>;
  uploadFile: (hexName: string, key: string, stat: fs.Stats) => Promise<void>;
}): Promise<DirectoryMigrationResult> {
  const { savePath, onProgress, listExistingKeys, uploadFile } = options;
  if (!fs.existsSync(savePath)) {
    return { total: 0, migrated: 0, skipped: 0, errors: [] };
  }

  const entries = await fs.promises.readdir(savePath);
  const hexEntries = entries.filter(
    (entry) => !entry.startsWith("__") && isHex(entry),
  );
  const existingKeys = await resolveExistingKeySet(listExistingKeys);
  const state: MigrationState = { migrated: 0, skipped: 0, completed: 0 };
  const errors: string[] = [];
  const report = createThrottledProgressReporter(onProgress, hexEntries.length, () => ({
    migrated: state.migrated,
    skipped: state.skipped,
  }));

  const worker = async (hexName: string): Promise<void> => {
    const key = hexToKey(hexName);
    try {
      await transferOneMigratedFile({
        savePath,
        existingKeys,
        state,
        uploadFile,
        hexName,
        key,
      });
    } catch (err: unknown) {
      errors.push(`Failed to migrate ${key}: ${errorMessage(err)}`);
    } finally {
      state.completed++;
      report(state.completed, key);
    }
  };

  await runWithConcurrency(hexEntries, worker, MIGRATE_CONCURRENCY);
  report(hexEntries.length, "");

  return {
    total: hexEntries.length,
    migrated: state.migrated,
    skipped: state.skipped,
    errors,
  };
}

/** Result of a remote-to-local rollback run. 원격에서 로컬로의 롤백 실행 결과입니다. */
export interface RollbackTransferResult {
  total: number;
  downloaded: number;
  errors: string[];
}

/**
 * Rolls one remote key listing back into a local directory.
 * 원격 키 목록 하나를 로컬 디렉터리로 롤백합니다.
 */
export async function rollbackRemoteDirectory(options: {
  savePath: string;
  onProgress?: MigrationProgressSink;
  listKeys: () => Promise<string[]>;
  downloadKey: (key: string) => Promise<boolean>;
}): Promise<RollbackTransferResult> {
  const { savePath, onProgress, listKeys, downloadKey } = options;
  if (!fs.existsSync(savePath)) fs.mkdirSync(savePath, { recursive: true });

  const keys = await listKeys();
  const total = keys.length;
  const state = { downloaded: 0, completed: 0 };
  const errors: string[] = [];
  const report = createThrottledProgressReporter(onProgress, total, () => ({
    downloaded: state.downloaded,
  }));

  const worker = async (key: string): Promise<void> => {
    try {
      if (await downloadKey(key)) state.downloaded++;
    } catch (err: unknown) {
      errors.push(`Failed to rollback ${key}: ${errorMessage(err)}`);
    } finally {
      state.completed++;
      report(state.completed, key);
    }
  };

  await runWithConcurrency(keys, worker, MIGRATE_CONCURRENCY);
  report(total, "");

  return { total, downloaded: state.downloaded, errors };
}

/** Outcome of one thumbnail backfill attempt for a single key. 단일 키에 대한 썸네일 백필 시도 결과입니다. */
export type ThumbnailBackfillOutcome =
  | "created"
  | "generation-failed"
  | "original-missing";

/** Result of a thumbnail backfill run. 썸네일 백필 실행 결과입니다. */
export interface ThumbnailBackfillResult {
  total: number;
  created: number;
  skipped: number;
  errors: string[];
}

/** One backfill attempt result: an outcome or an error message.
 * 백필 시도 결과: 결과 종류 또는 오류 메시지입니다. */
type BackfillAttemptResult =
  | { kind: "outcome"; outcome: ThumbnailBackfillOutcome }
  | { kind: "error"; message: string };

/**
 * Runs one thumbnail attempt, converting throws into error results.
 * 썸네일 시도를 한 번 실행하며 예외를 오류 결과로 변환합니다.
 */
async function runBackfillAttempt(
  attemptThumbnail: (
    key: string,
    hexPath: string,
  ) => Promise<ThumbnailBackfillOutcome>,
  key: string,
  hexPath: string,
): Promise<BackfillAttemptResult> {
  try {
    return { kind: "outcome", outcome: await attemptThumbnail(key, hexPath) };
  } catch (err: unknown) {
    return {
      kind: "error",
      message: `Error generating thumbnail for ${key}: ${errorMessage(err)}`,
    };
  }
}

/**
 * Backfills missing thumbnails over one key listing with progress events.
 * 진행률 이벤트와 함께 키 목록에 대한 누락 썸네일을 백필합니다.
 */
/** Mutable counters of one thumbnail backfill run. 썸네일 백필 실행의 가변 카운터입니다. */
interface BackfillState {
  created: number;
  skipped: number;
  errors: string[];
}

/**
 * Records one attempt outcome into the backfill state.
 * 백필 상태에 시도 결과 하나를 기록합니다.
 */
function recordBackfillAttempt(
  state: BackfillState,
  attempt: BackfillAttemptResult,
  key: string,
): void {
  if (attempt.kind === "error") {
    state.errors.push(attempt.message);
    return;
  }
  if (attempt.outcome === "created") {
    state.created++;
    return;
  }
  if (attempt.outcome === "generation-failed") {
    state.errors.push(`Failed to generate thumbnail for ${key}`);
    return;
  }
  state.errors.push(`Could not read original file for ${key}`);
}

/**
 * Reports throttled backfill progress every fifth key.
 * 다섯 번째 키마다 제한된 백필 진행률을 보고합니다.
 */
function reportBackfillProgress(
  context: {
    onProgress: ThumbnailProgressSink | undefined;
    total: number;
    state: BackfillState;
  },
  index: number,
  key: string,
): void {
  const { onProgress, total, state } = context;
  if (!onProgress) return;
  if (index % 5 !== 0 && index !== total - 1) return;
  onProgress({
    type: "progress",
    current: index + 1,
    total,
    created: state.created,
    skipped: state.skipped,
    percentage: total > 0 ? Math.round(((index + 1) / total) * 100) : 100,
    currentKey: key,
  });
}

export async function runThumbnailBackfill(options: {
  imageKeys: string[];
  onProgress?: ThumbnailProgressSink;
  hasExistingThumbnail: (key: string) => boolean;
  attemptThumbnail: (
    key: string,
    hexPath: string,
  ) => Promise<ThumbnailBackfillOutcome>;
}): Promise<ThumbnailBackfillResult> {
  const { imageKeys, onProgress, hasExistingThumbnail, attemptThumbnail } =
    options;
  const total = imageKeys.length;
  const state: BackfillState = { created: 0, skipped: 0, errors: [] };
  const progressContext = { onProgress, total, state };

  for (let i = 0; i < imageKeys.length; i++) {
    const key = imageKeys[i];
    if (hasExistingThumbnail(key)) {
      state.skipped++;
    } else {
      const attempt = await runBackfillAttempt(
        attemptThumbnail,
        key,
        keyToHex(key),
      );
      recordBackfillAttempt(state, attempt, key);
    }

    reportBackfillProgress(progressContext, i, key);
  }

  return { total, created: state.created, skipped: state.skipped, errors: state.errors };
}