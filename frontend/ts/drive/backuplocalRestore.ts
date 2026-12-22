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
 */
export async function ensureTauriBackupAssetsDirectory(
  mkdirFn: typeof mkdir = mkdir,
) {
  await mkdirFn("assets", {
    baseDir: BaseDirectory.AppData,
    recursive: true,
  });
}

async function readTauriFileSize(
  handle: Awaited<ReturnType<typeof openFile>>,
): Promise<number> {
  try {
    return Math.max(0, Number((await handle.stat()).size) || 0);
  } finally {
    await handle.close();
  }
}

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

async function runRestore<T>(operation: () => Promise<T>): Promise<T> {
  return await runExclusiveLocalBackupOperation("restore", async () => {
    return await operation();
  });
}

async function restoreSource(
  file: LocalBackupSource,
  parserProgress?: { start: number; end: number },
): Promise<void> {
  const progress = parserProgress ?? DEFAULT_PROGRESS;
  reportLocalBackupRestoreProgress("reading", {
    percent: progress.start,
  });
  await runRestore(() => restoreSourceUnlocked(file, progress));
}

/**
 * Restores a browser {@link File} through the Node API or local archive restore.
 * 브라우저 {@link File}을 Node API 또는 로컬 아카이브 경로로 복원.
 */
export async function restoreLocalBackupFile(file: File) {
  if (usesRemoteBackupApi(forageStorage.realStorage)) {
    const restorer = new NodeRestorer({
      file,
      uploadStart: 2,
      transport: new BlobUploadTransport(file),
    });
    await runRestore(() => restorer.restore());
    return;
  }
  await restoreSource(file);
}

interface ProgressView {
  percent: number;
  detail: string;
}

function formatUploadDetail(bytesRead: number, totalBytes: number): string {
  if (totalBytes > 0) {
    return `${formatBackupBytes(bytesRead)} / ${formatBackupBytes(totalBytes)}`;
  }
  if (bytesRead > 0) return formatBackupBytes(bytesRead);
  return "";
}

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

  constructor(session: NativeImportSession, importId: string) {
    this.session = session;
    this.importId = importId;
  }

  /**
   * Executes the native direct upload while binding progress events to the session.
   * 진행 이벤트를 세션에 바인딩해 네이티브 직접 업로드 실행.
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
 * Manages one Capacitor native backup import session and its progress listener.
 * Capacitor 네이티브 백업 가져오기 세션 및 진행 리스너 관리.
 */
class NativeImportSession {
  private readonly plugin: NativeBackupPlugin;
  private readonly remote: boolean;
  private activeUploadProgress: UploadProgress | null = null;

  constructor(plugin: NativeBackupPlugin, remote: boolean) {
    this.plugin = plugin;
    this.remote = remote;
  }

  /**
   * Runs the native picker, routes the staged source to remote or local restore,
   * and always releases the native session and listener.
   * 네이티브 선택기 실행 후 원격·로컬 복원 전달. 종료 시 세션·리스너 해제.
   */
  async run(): Promise<void> {
    reportLocalBackupRestoreProgress("selectingSource", { percent: 0 });
    const progressListener = await this.plugin.addListener(
      "importProgress",
      (event: NativeImportProgress): void => this.handleProgress(event),
    );
    try {
      const selected = await this.plugin.openImport(
        this.remote ? { direct: true } : undefined,
      );
      if (selected.cancelled) {
        alertClear();
        return;
      }
      if (!selected.id) {
        throw new Error("Native backup import session was not created");
      }
      await this.restoreSelected(selected.id, Math.max(0, selected.size ?? 0));
    } finally {
      await progressListener.remove().catch(() => {});
    }
  }

  /**
   * Performs a direct plugin upload while forwarding native progress events.
   * 네이티브 진행 이벤트 전달과 함께 플러그인 직접 업로드 수행.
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

  private async restoreSelected(id: string, size: number): Promise<void> {
    const commitNativeAssets = createNativeAssetCommit(this.plugin, id);
    try {
      const source = createNativeImportSource(this.plugin, id, size);
      if (this.remote) {
        reportLocalBackupRestoreProgress("reading", { percent: 2 });
        const restorer = new NodeRestorer({
          file: source,
          uploadStart: 2,
          transport: new NativeUploadTransport(this, id),
        });
        await restorer.restore();
        return;
      }
      reportLocalBackupRestoreProgress("reading", { percent: 50 });
      await restoreSourceUnlocked(
        source,
        { start: 50, end: 90 },
        { beforeDatabaseApply: commitNativeAssets },
      );
    } finally {
      await this.plugin.closeImport({ id }).catch(() => {});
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
class TauriImporter {
  /**
   * Opens the file dialog and restores the selected backup archive.
   * 파일 대화상자 오픈 후 선택 아카이브 복원.
   */
  async run(): Promise<void> {
    reportLocalBackupRestoreProgress("selectingSource", { percent: 0 });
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
    if (path === null) {
      alertClear();
      return;
    }
    reportLocalBackupRestoreProgress("reading", { percent: 2 });
    const source = await openTauriSource(path);
    if (usesRemoteBackupApi(forageStorage.realStorage)) {
      await new NodeRestorer({ file: source }).restore();
      return;
    }
    await restoreSourceUnlocked(source);
  }
}

/**
 * Opens a hidden browser file input for choosing a local backup archive.
 * 로컬 백업 선택용 숨김 브라우저 파일 입력 오픈.
 */
class BrowserFilePicker {
  private readonly onError: (error: unknown) => void;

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
 */
export async function LoadLocalBackup(): Promise<void> {
  try {
    if (isCapacitor) {
      if (!nativeBackup) throw new Error("Native backup importer is unavailable");
      const session = new NativeImportSession(
        nativeBackup,
        usesRemoteBackupApi(forageStorage.realStorage),
      );
      await runRestore(() => session.run());
      return;
    }
    if (isTauri) {
      const importer = new TauriImporter();
      await runRestore(() => importer.run());
      return;
    }
    new BrowserFilePicker(reportLoadFailure).open();
  } catch (error) {
    reportLoadFailure(error);
  }
}
