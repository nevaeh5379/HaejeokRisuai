import {
  LocalRestoreSession,
  restoreInlayBackupEntry,
  type RestoreOptions,
  type RestoreOutcome,
} from "./backuplocalArchiveRestore";
export { restoreInlayBackupEntry };
import {
  BlobUploadTransport,
  NodeRestorer,
  type ImportJob,
  type UploadProgress,
  type UploadTransport,
} from "./backuplocalNodeRestore";
import { registerPlugin } from "@capacitor/core";
import { Buffer } from "buffer";
import {
  BaseDirectory,
  mkdir,
  open as openFile,
} from "@tauri-apps/plugin-fs";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { relaunch } from "@tauri-apps/plugin-process";
import {
  alertClear,
  alertError,
  alertNormal,
  alertStore,
} from "../gui/alert";
import * as m from "src/paraglide/messages";
import { isCapacitor, isTauri } from "src/ts/core/platform";
import { forageStorage } from "../core/globalApi.svelte";
import type { NodeStorage } from "../storage/files/nodeStorage";
import type { LocalBackupImportJobCompletion } from "@risuai/backup-core/protocol/api";
import {
  createEncodedBackupSource,
  createImportCommit,
  createSequentialFileBackupSource,
  type LocalBackupSource,
} from "@risuai/backup-core/container/importSource";
import {
  reportLocalBackupRestoreProgress,
  usesRemoteBackupApi,
} from "./localBackupShared";
import { formatBackupBytes } from "./localBackupProgress";
import { runExclusiveLocalBackupOperation } from "./localBackupOperationGate";

interface NativeBackupPlugin {
  openImport(options?: { raw?: boolean; direct?: boolean }): Promise<{
    cancelled?: boolean;
    id?: string;
    size?: number;
    assetsWritten?: number;
    ignoredEntries?: number;
    raw?: boolean;
  }>;
  readImportChunk(options: {
    id: string;
    offset: number;
    length: number;
  }): Promise<{ data: string; bytesRead: number; eof: boolean }>;
  uploadImportFile(options: {
    id: string;
    url: string;
    headers: Record<string, string>;
  }): Promise<{ status: number; body: string }>;
  commitImport(options: { id: string }): Promise<void>;
  closeImport(options: { id: string }): Promise<void>;
  addListener(
    eventName: "importProgress",
    listener: (event: NativeImportProgress) => void,
  ): Promise<{ remove(): Promise<void> }>;
}

interface NativeImportProgress {
  stage:
    | "extracting"
    | "committing"
    | "fallback"
    | "staging"
    | "uploading"
    | "complete";
  bytesRead?: number;
  totalBytes?: number;
  assetsProcessed?: number;
  totalAssets?: number;
}

const NATIVE_CHUNK_SIZE = 512 * 1024;
const TAURI_CHUNK_SIZE = 4 * 1024 * 1024;
const DEFAULT_PROGRESS = { start: 2, end: 90 } as const;

const nativeBackup = isCapacitor
  ? registerPlugin<NativeBackupPlugin>("NativeBackup")
  : undefined;

/**
 * Builds a once-only native asset commit callback for one import session.
 * A successful commit is remembered, so repeated calls are no-ops and the
 * staged assets are never double-committed. Until it succeeds, the next
 * call retries the commit, because a failed commit must not permanently
 * block the restore.
 * 단일 가져오기 세션용 1회성 네이티브 에셋 커밋 콜백 생성.
 * 성공 후 재호출은 무시되며, 실패 시 복원을 막지 않도록 다음 호출에서 재시도.
 * @param plugin - Native plugin exposing `commitImport`. `commitImport` 제공 네이티브 플러그인.
 * @param id - Native import session identifier. 네이티브 가져오기 세션 ID.
 * @returns Idempotent commit callback that retries only after failure. 실패 시에만 재시도하는 멱등 커밋 콜백.
 *
 * @example
 * ```ts
 * // Pass once-only commit callback into restore / 1회성 커밋 콜백을 복원 훅으로 전달
 * const commitAssets = createNativeAssetCommit(nativePlugin, importId);
 * const session = new LocalRestoreSession(source, { start: 50, end: 90 }, {
 *   beforeDatabaseApply: commitAssets,
 * });
 * await session.run();
 * ```
 */
export function createNativeAssetCommit(
  plugin: Pick<NativeBackupPlugin, "commitImport">,
  id: string,
): () => Promise<void> {
  return createImportCommit(plugin, id);
}

/**
 * Exposes the native import staging file as a pull-based stream. Keeping the
 * data in Android's cache directory avoids retaining a second complete backup
 * in the WebView as Base64 strings, ArrayBuffers, and Blob parts.
 * 네이티브 스테이징 파일을 풀 기반 스트림으로 노출.
 * Android 캐시에 데이터를 유지해 WebView 내 중복 백업 점유 방지.
 * @param plugin - Native plugin exposing `readImportChunk`. `readImportChunk` 제공 네이티브 플러그인.
 * @param id - Native import session identifier. 네이티브 가져오기 세션 ID.
 * @param size - Declared backup file size in bytes. 선언된 백업 파일 크기(바이트).
 * @returns Pull-based backup source backed by native cache reads. 네이티브 캐시 읽기 기반 풀 소스.
 *
 * @example
 * ```ts
 * // Stream staged native cache bytes without copying whole backup / 전체 복사 없이 네이티브 캐시 스트리밍
 * const source = createNativeImportSource(nativePlugin, importId, fileSize);
 * const restorer = new NodeRestorer({ file: source });
 * await restorer.restore();
 * ```
 */
export function createNativeImportSource(
  plugin: Pick<NativeBackupPlugin, "readImportChunk">,
  id: string,
  size: number,
): LocalBackupSource {
  return createEncodedBackupSource(plugin, id, size, {
    chunkSize: NATIVE_CHUNK_SIZE,
    decode(data: string): Uint8Array {
      return new Uint8Array(Buffer.from(data, "base64"));
    },
    importerLabel: "Native backup importer",
  });
}

/**
 * Ensures the Tauri AppData `assets` directory exists.
 * Tauri AppData `assets` 디렉터리 존재 보장.
 *
 * @param mkdirFn - Optional `mkdir` implementation override for testing. 테스트용 선택적 `mkdir` 구현.
 */
export async function ensureTauriBackupAssetsDirectory(
  mkdirFn: typeof mkdir = mkdir,
) {
  await mkdirFn("assets", {
    baseDir: BaseDirectory.AppData,
    recursive: true,
  });
}

/**
 * Reads the byte size of an open Tauri file handle and closes it.
 * 열린 Tauri 파일 핸들의 바이트 크기를 읽고 닫음.
 *
 * @param handle - Open Tauri file handle. 열린 Tauri 파일 핸들.
 * @returns Non-negative file size in bytes. 비음수 파일 크기(바이트).
 */
async function readTauriFileSize(
  handle: Awaited<ReturnType<typeof openFile>>,
): Promise<number> {
  try {
    return Math.max(0, Number((await handle.stat()).size) || 0);
  } finally {
    await handle.close();
  }
}

/**
 * Opens a Tauri backup path as a sequential pull-based source.
 * Tauri 백업 경로를 순차 풀 기반 소스로 오픈.
 *
 * @param path - Absolute path selected from the Tauri file dialog. Tauri 대화상자에서 선택한 절대 경로.
 * @returns Sequential file-backed backup source. 순차 파일 기반 백업 소스.
 */
async function openTauriSource(path: string): Promise<LocalBackupSource> {
  const metadataHandle: Awaited<ReturnType<typeof openFile>> = await openFile(
    path,
    { read: true },
  );
  const size = await readTauriFileSize(metadataHandle);
  return createSequentialFileBackupSource(
    size,
    async (): Promise<Awaited<ReturnType<typeof openFile>>> =>
      await openFile(path, { read: true }),
    {
      chunkSize: TAURI_CHUNK_SIZE,
      importerLabel: "Tauri backup importer",
    },
  );
}

/**
 * Restores a backup source assuming the exclusive restore lock is already held.
 * 배타 복원 잠금을 이미 보유한 상태에서 백업 소스 복원.
 *
 * @param file - Backup archive source to restore. 복원할 백업 아카이브 소스.
 * @param parserProgress - Optional reading progress percentage range. 선택적 읽기 진행률 구간.
 * @param options - Optional pre-apply restore hook. 선택적 DB 적용 전 복원 훅.
 */
async function restoreSourceUnlocked(
  file: LocalBackupSource,
  parserProgress?: { start: number; end: number },
  options: RestoreOptions = {},
): Promise<void> {
  const progress = parserProgress ?? DEFAULT_PROGRESS;
  const session = new LocalRestoreSession(file, progress, options);
  const outcome: RestoreOutcome | null = await session.run();
  if (outcome === null) return;

  await finishRestore(outcome.storage, outcome.invalidInlayCount);
}

/**
 * Reports completion, closes storage when needed, and reloads or relaunches the app.
 * 완료 상태 보고 후 필요 시 스토리지 종료 및 앱 재시작·새로고침.
 *
 * @param storage - SQL storage instance to close on non-Tauri runtimes. 비 Tauri 환경에서 닫을 SQL 스토리지.
 * @param invalidInlayCount - Number of invalid inlay entries skipped during restore. 복원 중 건너뛴 손상 인레이 수.
 */
async function finishRestore(
  storage: RestoreOutcome["storage"],
  invalidInlayCount: number,
): Promise<void> {
  reportLocalBackupRestoreProgress("finalizing", { percent: 100 });

  const completionMessage =
    invalidInlayCount > 0
      ? `Success, but skipped ${invalidInlayCount} invalid inlay item(s). Refreshing your app.`
      : "Success, Refreshing your app.";

  if (isTauri) {
    alertStore.set({
      type: "wait",
      msg: completionMessage,
    });
    await relaunch();
  } else {
    await storage.close();
    alertStore.set({
      type: "wait",
      msg: completionMessage,
    });
    const cleanUrl = new URL(location.href);
    cleanUrl.search = "";
    location.replace(cleanUrl);
  }

  alertNormal(
    invalidInlayCount > 0
      ? `Success, but skipped ${invalidInlayCount} invalid inlay item(s).`
      : "Success",
  );
}

/**
 * Reports initial reading progress and restores a source under the exclusive lock.
 * 초기 읽기 진행률 보고 후 배타 잠금 아래에서 소스 복원.
 *
 * @param file - Backup archive source to restore. 복원할 백업 아카이브 소스.
 * @param parserProgress - Optional reading progress percentage range. 선택적 읽기 진행률 구간.
 */
async function restoreSource(
  file: LocalBackupSource,
  parserProgress?: { start: number; end: number },
): Promise<void> {
  const progress = parserProgress ?? DEFAULT_PROGRESS;
  reportLocalBackupRestoreProgress("reading", {
    percent: progress.start,
  });
  await runExclusiveLocalBackupOperation("restore", () =>
    restoreSourceUnlocked(file, progress),
  );
}

/**
 * Restores a browser `File` through the Node API or local archive restore.
 * 브라우저 `File`을 Node API 또는 로컬 아카이브 경로로 복원.
 *
 * @param file - Browser backup archive file. 브라우저 백업 아카이브 파일.
 *
 * @example
 * ```ts
 * // Restore a dropped or selected File / 드롭·선택된 File 복원
 * async function onDropFile(file: File): Promise<void> {
 *   await restoreLocalBackupFile(file);
 * }
 * ```
 */
export async function restoreLocalBackupFile(file: File) {
  if (usesRemoteBackupApi(forageStorage.realStorage)) {
    const restorer = new NodeRestorer({
      file,
      uploadStart: 2,
      transport: new BlobUploadTransport(file),
    });
    await runExclusiveLocalBackupOperation("restore", () => restorer.restore());
    return;
  }
  await restoreSource(file);
}

interface ProgressView {
  percent: number;
  detail: string;
}

/**
 * Formats byte counts into a compact upload progress label.
 * 바이트 수를 간결한 업로드 진행률 라벨로 포맷.
 *
 * @param bytesRead - Bytes transferred so far. 현재까지 전송된 바이트 수.
 * @param totalBytes - Total expected byte size. 예상 전체 바이트 크기.
 * @returns Formatted progress detail string. 포맷된 진행률 상세 문자열.
 */
function formatUploadDetail(bytesRead: number, totalBytes: number): string {
  if (totalBytes > 0) {
    return `${formatBackupBytes(bytesRead)} / ${formatBackupBytes(totalBytes)}`;
  }
  if (bytesRead > 0) return formatBackupBytes(bytesRead);
  return "";
}

/**
 * Maps native asset commit progress to a UI progress view.
 * 네이티브 에셋 커밋 진행 이벤트를 UI 진행률 뷰로 매핑.
 *
 * @param event - Native import progress event payload. 네이티브 가져오기 진행 이벤트.
 * @returns UI percent and localized detail text. UI 퍼센트·지역화 상세 문구.
 */
function commitProgress(event: NativeImportProgress): ProgressView {
  const processed: number = Math.max(0, event.assetsProcessed ?? 0);
  const total: number = Math.max(0, event.totalAssets ?? 0);
  const percent: number =
    total > 0 ? 45 + Math.floor((processed / total) * 4) : 47;
  const detail: string =
    total > 0
      ? `${processed} / ${total} · ${m.localBackupRestoreReadingAssets()}`
      : m.localBackupRestoreReadingAssets();
  return { percent, detail };
}

/**
 * Maps native import progress events to a UI progress view.
 * 네이티브 가져오기 진행 이벤트를 UI 진행률 뷰로 매핑.
 *
 * @param event - Native import progress event. 네이티브 가져오기 진행 이벤트.
 * @param remote - Whether restoring to a remote Node server. 원격 Node 서버 복원 여부.
 * @param bytesRead - Non-negative bytes read so far. 현재까지 읽은 비음수 바이트 수.
 * @param totalBytes - Non-negative total expected bytes. 비음수 예상 전체 바이트 수.
 * @returns Mapped percent and detail string. 매핑된 퍼센트·상세 문자열.
 */
function importProgress(
  event: NativeImportProgress,
  remote: boolean,
  bytesRead: number,
  totalBytes: number,
): ProgressView {
  if (!remote && event.stage === "committing") {
    return commitProgress(event);
  }

  const copySpan: number = remote ? 18 : 43;
  const percent: number =
    totalBytes > 0
      ? 2 + Math.min(copySpan, Math.floor((bytesRead / totalBytes) * copySpan))
      : 2;
  const detail: string = formatUploadDetail(bytesRead, totalBytes);

  if (event.stage === "complete") {
    return { percent: remote ? 20 : 50, detail };
  }
  return { percent, detail };
}

/**
 * Node upload transport that delegates the HTTP upload to the Capacitor plugin.
 * HTTP 업로드를 Capacitor 플러그인에 위임하는 업로드 전략.
 */
class NativeUploadTransport implements UploadTransport {
  private readonly session: NativeImportSession;
  private readonly importId: string;

  /**
   * Creates a transport bound to a native import session and id.
   * 네이티브 가져오기 세션과 ID에 바인딩된 전송 전략 생성.
   *
   * @param session - Owning native import session. 소유 네이티브 가져오기 세션.
   * @param importId - Native plugin session identifier. 네이티브 플러그인 세션 ID.
   */
  constructor(session: NativeImportSession, importId: string) {
    this.session = session;
    this.importId = importId;
  }

  /**
   * Executes the native direct upload while binding progress events to the session.
   * 진행 이벤트를 세션에 바인딩해 네이티브 직접 업로드 실행.
   *
   * @param nodeStorage - Node storage API client. Node 스토리지 API 클라이언트.
   * @param job - Created import job descriptor. 생성된 가져오기 작업 정보.
   * @param progress - Upload byte progress sink. 업로드 바이트 진행률 싱크.
   * @returns Server import completion payload. 서버 가져오기 완료 페이로드.
   */
  upload(
    nodeStorage: NodeStorage,
    job: ImportJob,
    progress: UploadProgress,
  ): Promise<LocalBackupImportJobCompletion> {
    return this.session.uploadDirect(this.importId, nodeStorage, job, progress);
  }
}

/**
 * Prepared backup source and restore settings returned by a platform picker.
 * 플랫폼 선택기가 준비한 백업 소스·복원 설정.
 */
interface PreparedLocalBackup {
  /** Backup archive source to restore. 복원할 백업 아카이브 소스. */
  source: LocalBackupSource;
  /** Optional progress percentage range for local archive restore. 로컬 아카이브 복원용 선택적 진행률 구간. */
  localProgress?: { start: number; end: number };
  /** Optional pre-apply hooks for local archive restore. 로컬 아카이브 복원용 선택적 DB 적용 전 훅. */
  localRestoreOptions?: RestoreOptions;
  /** Optional upload start percentage for remote Node restore. 원격 Node 복원용 선택적 업로드 시작 퍼센트. */
  uploadStart?: number;
  /** Optional upload transport override for remote Node restore. 원격 Node 복원용 선택적 업로드 전송 전략. */
  transport?: UploadTransport;
  /** Optional cleanup invoked after restore completes or fails. 복원 완료·실패 후 호출할 선택적 정리 작업. */
  release?: () => Promise<void>;
}

/**
 * Shared flow for platform-specific local backup importers. Subclasses only
 * implement how a backup is picked and staged; this class owns progress
 * reporting, remote/local routing, and post-restore cleanup.
 * 플랫폼별 로컬 백업 가져오기의 공통 흐름. 하위 클래스는 백업 선택·스테이징만 구현하고,
 * 진행률 보고·원격/로컬 분기·복원 후 정리를 담당.
 */
abstract class LocalBackupImporter {
  protected readonly remote: boolean;

  /**
   * Creates an importer configured for the current restore target.
   * 현재 복원 대상에 맞게 설정된 가져오기 객체 생성.
   *
   * @param remote - Whether to restore through a remote Node server. 원격 Node 서버 복원 여부.
   */
  constructor(remote: boolean) {
    this.remote = remote;
  }

  /**
   * Runs the importer: reports selection progress, asks the subclass to pick
   * and stage a backup, then routes it to remote or local restore.
   * 가져오기 실행: 선택 진행률 보고, 하위 클래스의 백업 선택·스테이징 후 원격·로컬 복원 분기.
   */
  async run(): Promise<void> {
    reportLocalBackupRestoreProgress("selectingSource", { percent: 0 });
    const prepared = await this.selectBackup();
    if (prepared === null) {
      alertClear();
      return;
    }
    try {
      await this.restorePrepared(prepared);
    } finally {
      await prepared.release?.();
    }
  }

  /**
   * Picks a backup archive from the platform picker and stages its source.
   * Returns `null` when the user cancels.
   * 플랫폼 선택기에서 백업 아카이브를 선택하고 소스를 스테이징. 취소 시 `null` 반환.
   *
   * @returns Prepared restore data, or `null` when cancelled. 준비된 복원 데이터, 취소 시 `null`.
   */
  protected abstract selectBackup(): Promise<PreparedLocalBackup | null>;

  /**
   * Restores a prepared backup through the remote Node API or local restore.
   * 원격 Node API 또는 로컬 복원으로 준비된 백업 복원.
   *
   * @param prepared - Prepared backup source and restore settings. 준비된 백업 소스·복원 설정.
   */
  private async restorePrepared(prepared: PreparedLocalBackup): Promise<void> {
    if (this.remote) {
      const uploadStart = prepared.uploadStart ?? 2;
      reportLocalBackupRestoreProgress("reading", { percent: uploadStart });
      await new NodeRestorer({
        file: prepared.source,
        uploadStart,
        transport: prepared.transport,
      }).restore();
      return;
    }
    const progress = prepared.localProgress ?? DEFAULT_PROGRESS;
    reportLocalBackupRestoreProgress("reading", { percent: progress.start });
    await restoreSourceUnlocked(
      prepared.source,
      progress,
      prepared.localRestoreOptions,
    );
  }
}

/**
 * Manages one Capacitor native backup import session and its progress listener.
 * Capacitor 네이티브 백업 가져오기 세션 및 진행 리스너 관리.
 */
class NativeImportSession extends LocalBackupImporter {
  private readonly plugin: NativeBackupPlugin;
  private activeUploadProgress: UploadProgress | null = null;

  /**
   * Creates a Capacitor native import session controller.
   * Capacitor 네이티브 가져오기 세션 컨트롤러 생성.
   *
   * @param plugin - Native backup Capacitor plugin instance. 네이티브 백업 Capacitor 플러그인 인스턴스.
   * @param remote - Whether to upload directly to a remote Node server. 원격 Node 서버 직접 업로드 여부.
   */
  constructor(plugin: NativeBackupPlugin, remote: boolean) {
    super(remote);
    this.plugin = plugin;
  }

  /**
   * Runs the native picker under an active progress listener and always
   * releases the listener afterward.
   * 진행 리스너를 등록한 상태로 네이티브 선택기를 실행하고 종료 시 항상 리스너 해제.
   */
  async run(): Promise<void> {
    const progressListener = await this.plugin.addListener(
      "importProgress",
      (event: NativeImportProgress): void => this.handleProgress(event),
    );
    try {
      await super.run();
    } finally {
      await progressListener.remove().catch(() => {});
    }
  }

  /**
   * Performs a direct plugin upload while forwarding native progress events.
   * 네이티브 진행 이벤트 전달과 함께 플러그인 직접 업로드 수행.
   *
   * @param importId - Native plugin session identifier. 네이티브 플러그인 세션 ID.
   * @param nodeStorage - Node storage API client. Node 스토리지 API 클라이언트.
   * @param job - Created import job descriptor. 생성된 가져오기 작업 정보.
   * @param progress - Upload byte progress sink. 업로드 바이트 진행률 싱크.
   * @returns Server import completion payload. 서버 가져오기 완료 페이로드.
   */
  async uploadDirect(
    importId: string,
    nodeStorage: NodeStorage,
    job: ImportJob,
    progress: UploadProgress,
  ): Promise<LocalBackupImportJobCompletion> {
    this.activeUploadProgress = progress;
    try {
      const target = nodeStorage.backup.getDirectUploadTarget(
        job.id,
        job.uploadToken,
      );
      const response = await this.plugin.uploadImportFile({
        id: importId,
        url: target.url,
        headers: target.headers,
      });
      return nodeStorage.backup.parseImportCompletionResponse(
        response.status,
        response.body,
      );
    } finally {
      this.activeUploadProgress = null;
    }
  }

  /**
   * Opens the native picker and stages the selected backup with its commit hook.
   * 네이티브 선택기를 열고 선택된 백업을 커밋 훅과 함께 스테이징.
   *
   * @returns Prepared native backup data, or `null` when cancelled. 준비된 네이티브 백업 데이터, 취소 시 `null`.
   */
  protected async selectBackup(): Promise<PreparedLocalBackup | null> {
    const selected = await this.plugin.openImport(
      this.remote ? { direct: true } : undefined,
    );
    if (selected.cancelled) return null;
    if (!selected.id) {
      throw new Error("Native backup import session was not created");
    }
    const id = selected.id;
    const release = async (): Promise<void> => {
      await this.plugin.closeImport({ id }).catch(() => {});
    };
    try {
      const source = createNativeImportSource(
        this.plugin,
        id,
        Math.max(0, selected.size ?? 0),
      );
      const commitNativeAssets = createNativeAssetCommit(this.plugin, id);
      return {
        source,
        localProgress: { start: 50, end: 90 },
        localRestoreOptions: { beforeDatabaseApply: commitNativeAssets },
        uploadStart: 2,
        transport: new NativeUploadTransport(this, id),
        release,
      };
    } catch (error) {
      await release();
      throw error;
    }
  }

  private handleProgress(event: NativeImportProgress): void {
    const bytesRead: number = Math.max(0, event.bytesRead ?? 0);
    const totalBytes: number = Math.max(0, event.totalBytes ?? 0);
    if (this.remote && event.stage === "uploading") {
      this.activeUploadProgress?.updateUpload(bytesRead, totalBytes);
      return;
    }
    const view = importProgress(event, this.remote, bytesRead, totalBytes);
    reportLocalBackupRestoreProgress("reading", {
      percent: view.percent,
      detail: view.detail,
    });
  }
}

/**
 * Extracts a single non-empty file path from a Tauri dialog result.
 * Tauri 대화상자 결과에서 비어 있지 않은 단일 파일 경로 추출.
 *
 * @param value - Raw return value from `openDialog`. `openDialog` 원본 반환 값.
 * @returns Selected file path, or `null` when cancelled or empty. 선택한 파일 경로, 취소·빈 값이면 `null`.
 */
function readDialogSelectedPath(value: unknown): string | null {
  if (typeof value === "string") return value.length > 0 ? value : null;
  if (!Array.isArray(value)) return null;
  const first: unknown = value[0];
  if (typeof first !== "string" || first.length === 0) return null;
  return first;
}

/**
 * Coordinates picking a backup file via Tauri dialogs and running restore.
 * Tauri 파일 대화상자 선택 및 복원 실행.
 */
class TauriImporter extends LocalBackupImporter {
  /**
   * Creates a Tauri backup importer for the current restore target.
   * 현재 복원 대상에 맞는 Tauri 백업 가져오기 객체 생성.
   *
   * @param remote - Whether to restore through a remote Node server. 원격 Node 서버 복원 여부.
   */
  constructor(remote: boolean) {
    super(remote);
  }

  /**
   * Opens the Tauri file dialog and stages the selected archive as a source.
   * Tauri 파일 대화상자를 열고 선택 아카이브를 소스로 스테이징.
   *
   * @returns Prepared backup source, or `null` when cancelled. 준비된 백업 소스, 취소 시 `null`.
   */
  protected async selectBackup(): Promise<PreparedLocalBackup | null> {
    const selected = await openDialog({
      multiple: false,
      filters: [
        {
          name: "RisuAI local backup",
          extensions: ["bin", "risubackup"],
        },
      ],
    });
    const path = readDialogSelectedPath(selected);
    if (path === null) return null;
    const source = await openTauriSource(path);
    return { source };
  }
}

/**
 * Opens a hidden browser file input for choosing a local backup archive.
 * 로컬 백업 선택용 숨김 브라우저 파일 입력 오픈.
 */
class BrowserFilePicker {
  private readonly onError: (error: unknown) => void;

  /**
   * Creates a hidden browser file picker with an error handler.
   * 오류 핸들러를 포함한 숨김 브라우저 파일 선택기 생성.
   *
   * @param onError - Callback invoked when restoring the selected file fails. 선택 파일 복원 실패 시 호출할 콜백.
   */
  constructor(onError: (error: unknown) => void) {
    this.onError = onError;
  }

  /**
   * Displays the browser file picker and triggers restore when a file is chosen.
   * 파일 선택기 표시 후 선택 시 복원 시작.
   */
  open(): void {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".bin,.risubackup";
    input.addEventListener(
      "cancel",
      () => {
        input.remove();
        alertClear();
      },
      { once: true },
    );
    input.onchange = async () => {
      await this.handleSelection(input);
    };
    reportLocalBackupRestoreProgress("selectingSource", { percent: 0 });
    input.click();
  }

  private async handleSelection(input: HTMLInputElement): Promise<void> {
    if (!input.files || input.files.length === 0) {
      input.remove();
      alertClear();
      return;
    }
    const file = input.files[0];
    input.remove();
    reportLocalBackupRestoreProgress("reading", { percent: 2 });
    try {
      await restoreLocalBackupFile(file);
    } catch (error) {
      this.onError(error);
    }
  }
}

/**
 * Logs a local backup load failure and shows an error alert to the user.
 * 로컬 백업 로드 실패 로그 기록 및 사용자 오류 알림 표시.
 *
 * @param error - Thrown error value. 발생한 오류 값.
 */
function reportLoadFailure(error: unknown): void {
  console.error(error);
  const detail = error instanceof Error ? error.message : `${error}`;
  void alertError(
    `Failed to load local backup: ${detail}\nCheck the server console or logs for details.`,
  );
}

/**
 * Entry point for selecting and restoring a local backup on the current platform.
 * 현재 플랫폼의 로컬 백업 선택·복원 진입점.
 *
 * @example
 * ```ts
 * // Trigger platform picker and restore / 플랫폼 선택기 호출 및 복원 실행
 * button.addEventListener("click", () => {
 *   void LoadLocalBackup();
 * });
 * ```
 */
export async function LoadLocalBackup(): Promise<void> {
  try {
    if (isCapacitor) {
      if (!nativeBackup) throw new Error("Native backup importer is unavailable");
      const session = new NativeImportSession(
        nativeBackup,
        usesRemoteBackupApi(forageStorage.realStorage),
      );
      await runExclusiveLocalBackupOperation("restore", () => session.run());
      return;
    }
    if (isTauri) {
      const importer = new TauriImporter(
        usesRemoteBackupApi(forageStorage.realStorage),
      );
      await runExclusiveLocalBackupOperation("restore", () =>
        importer.run(),
      );
      return;
    }
    new BrowserFilePicker(reportLoadFailure).open();
  } catch (error) {
    reportLoadFailure(error);
  }
}
