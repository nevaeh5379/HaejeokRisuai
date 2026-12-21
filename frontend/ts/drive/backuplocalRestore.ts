import type {
  PortableDatabaseStreamRestoreSession,
} from "../storage/backup/portableDatabaseStreamRestore";
import {
  finishLegacyDatabaseRestore,
  finishStreamingDatabaseRestore,
  readRestoredArchiveSummary,
  restoreArchiveWithHandlers,
  createRestoreSessionState,
  type LocalBackupRestoreOptions,
  type RestoreOutcome,
} from "./backuplocalArchiveRestore";
import { restoreNodeLocalBackupSourceUnlocked } from "./backuplocalNodeRestore";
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
  alertNormalWait,
  alertStore,
} from "../gui/alert";
import * as m from "src/paraglide/messages";
import { isCapacitor, isTauri } from "src/ts/core/platform";
import { forageStorage } from "../core/globalApi.svelte";
import {
  decodeInlayAssetBackup,
  setInlayAsset,
} from "../process/files/inlays";
import {
  restoreInlayBackupEntry as restoreInlayBackupEntryCore,
  type InlayRestoreDecode,
  type InlayRestoreWrite,
  type InlayRestoreResult,
} from "@risuai/backup-core/inlayRestore";
import {
  createEncodedBackupSource,
  createImportCommit,
  createSequentialFileBackupSource,
  type LocalBackupSource,
} from "@risuai/backup-core/importSource";
import { reportLocalBackupRestoreProgress } from "./localBackupShared";
import { formatBackupBytes } from "./localBackupProgress";
import { usesRemoteBackupApi } from "./localBackupShared";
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

const NATIVE_IMPORT_CHUNK_SIZE = 512 * 1024;
const TAURI_IMPORT_CHUNK_SIZE = 4 * 1024 * 1024;

const nativeBackup = isCapacitor
  ? registerPlugin<NativeBackupPlugin>("NativeBackup")
  : undefined;

/**
 * Builds a once-only native asset commit callback for one import session.
 * A successful commit is remembered, so repeated calls are no-ops and the
 * staged assets are never double-committed. Until it succeeds, the next
 * call retries the commit, because a failed commit must not permanently
 * block the restore.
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
 */
export function createNativeImportSource(
  plugin: Pick<NativeBackupPlugin, "readImportChunk">,
  id: string,
  size: number,
): LocalBackupSource {
  return createEncodedBackupSource(plugin, id, size, {
    chunkSize: NATIVE_IMPORT_CHUNK_SIZE,
    decode(data: string): Uint8Array {
      return new Uint8Array(Buffer.from(data, "base64"));
    },
    importerLabel: "Native backup importer",
  });
}

export async function ensureTauriBackupAssetsDirectory(
  mkdirFn: typeof mkdir = mkdir,
) {
  await mkdirFn("assets", {
    baseDir: BaseDirectory.AppData,
    recursive: true,
  });
}

/**
 * Reads the staged Tauri backup file size, then closes the metadata handle.
 * 스테이징된 Tauri 백업 파일 크기를 읽고 메타데이터 핸들을 닫음.
 */
async function readTauriBackupFileSize(
  handle: Awaited<ReturnType<typeof openFile>>,
): Promise<number> {
  try {
    return Math.max(0, Number((await handle.stat()).size) || 0);
  } finally {
    await handle.close();
  }
}

async function createTauriImportSource(
  path: string,
): Promise<LocalBackupSource> {
  const metadataHandle: Awaited<ReturnType<typeof openFile>> = await openFile(
    path,
    { read: true },
  );
  const size = await readTauriBackupFileSize(metadataHandle);
  return createSequentialFileBackupSource(
    size,
    async (): Promise<Awaited<ReturnType<typeof openFile>>> =>
      await openFile(path, { read: true }),
    {
      chunkSize: TAURI_IMPORT_CHUNK_SIZE,
      importerLabel: "Tauri backup importer",
    },
  );
}

export async function restoreInlayBackupEntry(
  inlayKey: string,
  data: Uint8Array,
  dependencies: {
    decode?: typeof decodeInlayAssetBackup;
    write?: typeof setInlayAsset;
  } = {},
): Promise<InlayRestoreResult> {
  const decode: InlayRestoreDecode =
    dependencies.decode ?? decodeInlayAssetBackup;
  const write: InlayRestoreWrite = dependencies.write ?? setInlayAsset;
  return restoreInlayBackupEntryCore(inlayKey, data, { decode, write });
}

const DEFAULT_PARSER_PROGRESS = { start: 2, end: 90 } as const;

async function restoreLocalBackupSourceUnlocked(
  file: LocalBackupSource,
  parserProgress?: { start: number; end: number },
  options: LocalBackupRestoreOptions = {},
): Promise<void> {
  const progress = parserProgress ?? DEFAULT_PARSER_PROGRESS;
  const state = createRestoreSessionState();
  try {
    const archive = await restoreArchiveWithHandlers(
      file,
      progress,
      state,
    );
    state.archive = archive;
    const summary = readRestoredArchiveSummary(archive);
    if (summary.invalidInlayCount > 0) {
      await alertNormalWait(
        `This backup contains ${summary.invalidInlayCount} invalid inlay item(s). ` +
          "Those items will be skipped, but the database restore can continue.",
      );
    }

    const session: PortableDatabaseStreamRestoreSession | null =
      archive.streamRestore.sink;
    const context = { archive, summary, options, state };
    const outcome: RestoreOutcome | null = session
      ? await finishStreamingDatabaseRestore(session, context)
      : await finishLegacyDatabaseRestore(context);
    if (outcome === null) return;

    await completeLocalBackupRestore(
      outcome.storage,
      summary.invalidInlayCount,
    );
  } finally {
    const unfinishedStreamingSession =
      state.archive?.streamRestore.sink ?? null;
    if (unfinishedStreamingSession && !state.streamingRestoreFinished) {
      await unfinishedStreamingSession.abort().catch((): void => {});
    }
  }
}

/**
 * Finalizes a restored backup with a relaunch or a clean URL reload.
 * 재시작 또는 정리된 URL 리로드로 복원된 백업을 최종화함.
 */
async function completeLocalBackupRestore(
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

async function runLocalBackupRestore<T>(
  operation: () => Promise<T>,
): Promise<T> {
  return await runExclusiveLocalBackupOperation("restore", async () => {
    return await operation();
  });
}

async function restoreLocalBackupSource(
  file: LocalBackupSource,
  parserProgress?: { start: number; end: number },
): Promise<void> {
  const progress = parserProgress ?? DEFAULT_PARSER_PROGRESS;
  reportLocalBackupRestoreProgress("reading", {
    percent: progress.start,
  });
  await runLocalBackupRestore(() =>
    restoreLocalBackupSourceUnlocked(file, progress),
  );
}

export async function restoreLocalBackupFile(file: File) {
  if (usesRemoteBackupApi(forageStorage.realStorage)) {
    await runLocalBackupRestore(() =>
      restoreNodeLocalBackupSourceUnlocked(file, 2, file),
    );
    return;
  }
  await restoreLocalBackupSource(file);
}

interface NativeUploadHolder {
  progress: ((receivedBytes: number, totalBytes: number) => void) | null;
}

interface NativeImportProgressView {
  percent: number;
  detail: string;
}

function buildNativeUploadDetail(
  bytesRead: number,
  totalBytes: number,
): string {
  if (totalBytes > 0) {
    return `${formatBackupBytes(bytesRead)} / ${formatBackupBytes(totalBytes)}`;
  }
  if (bytesRead > 0) return formatBackupBytes(bytesRead);
  return "";
}

/**
 * Computes the committing-stage progress for native asset restores.
 * 네이티브 에셋 복원의 커밋 단계 진행률을 계산함.
 */
function computeNativeCommitProgress(
  event: NativeImportProgress,
): NativeImportProgressView {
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
 * Computes the mascot reading progress for one native import event.
 * 하나의 네이티브 가져오기 이벤트에 대한 마스코트 읽기 진행률을 계산함.
 */
function computeNativeImportProgress(
  event: NativeImportProgress,
  remote: boolean,
  bytesRead: number,
  totalBytes: number,
): NativeImportProgressView {
  if (!remote && event.stage === "committing") {
    return computeNativeCommitProgress(event);
  }

  const copySpan: number = remote ? 18 : 43;
  const percent: number =
    totalBytes > 0
      ? 2 + Math.min(copySpan, Math.floor((bytesRead / totalBytes) * copySpan))
      : 2;
  const detail: string = buildNativeUploadDetail(bytesRead, totalBytes);

  if (event.stage === "complete") {
    return { percent: remote ? 20 : 50, detail };
  }
  return { percent, detail };
}

/**
 * Creates the native import progress listener for one restore session.
 * 하나의 복원 세션에 대한 네이티브 가져오기 진행률 리스너를 생성함.
 */
function createNativeImportProgressListener(
  remote: boolean,
  uploadHolder: NativeUploadHolder,
) {
  return (event: NativeImportProgress): void => {
    const bytesRead: number = Math.max(0, event.bytesRead ?? 0);
    const totalBytes: number = Math.max(0, event.totalBytes ?? 0);
    if (remote && event.stage === "uploading") {
      uploadHolder.progress?.(bytesRead, totalBytes);
      return;
    }
    const view = computeNativeImportProgress(
      event,
      remote,
      bytesRead,
      totalBytes,
    );
    reportLocalBackupRestoreProgress("reading", {
      percent: view.percent,
      detail: view.detail,
    });
  };
}

interface NativeImportContext {
  plugin: NativeBackupPlugin;
  source: LocalBackupSource;
  remote: boolean;
  id: string;
  commitNativeAssets: () => Promise<void>;
  uploadHolder: NativeUploadHolder;
}

async function runNativeImport(context: NativeImportContext): Promise<void> {
  if (context.remote) {
    reportLocalBackupRestoreProgress("reading", { percent: 2 });
    await restoreNodeLocalBackupSourceUnlocked(
      context.source,
      2,
      undefined,
      async (nodeStorage, job, onUploadProgress) => {
        context.uploadHolder.progress = onUploadProgress;
        try {
          const target = nodeStorage.backup.getDirectUploadTarget(
            job.id,
            job.uploadToken,
          );
          const response = await context.plugin.uploadImportFile({
            id: context.id,
            url: target.url,
            headers: target.headers,
          });
          return nodeStorage.backup.parseImportCompletionResponse(
            response.status,
            response.body,
          );
        } finally {
          context.uploadHolder.progress = null;
        }
      },
    );
    return;
  }
  reportLocalBackupRestoreProgress("reading", { percent: 50 });
  await restoreLocalBackupSourceUnlocked(
    context.source,
    { start: 50, end: 90 },
    {
      beforeDatabaseApply: async (): Promise<void> => {
        await context.commitNativeAssets();
      },
    },
  );
}

async function loadCapacitorLocalBackupUnlocked(): Promise<void> {
  if (!nativeBackup) throw new Error("Native backup importer is unavailable");
  const remote: boolean = usesRemoteBackupApi(forageStorage.realStorage);
  reportLocalBackupRestoreProgress("selectingSource", { percent: 0 });
  const uploadHolder: NativeUploadHolder = { progress: null };
  const progressListener: Awaited<
    ReturnType<NativeBackupPlugin["addListener"]>
  > = await nativeBackup.addListener(
    "importProgress",
    createNativeImportProgressListener(remote, uploadHolder),
  );

  try {
    const selected: Awaited<ReturnType<NativeBackupPlugin["openImport"]>> =
      await nativeBackup.openImport(remote ? { direct: true } : undefined);
    if (selected.cancelled) {
      alertClear();
      return;
    }
    if (!selected.id) {
      throw new Error("Native backup import session was not created");
    }

    const id: string = selected.id;
    const commitNativeAssets: () => Promise<void> = createNativeAssetCommit(
      nativeBackup,
      id,
    );
    try {
      const size: number = Math.max(0, selected.size ?? 0);
      const source: LocalBackupSource = createNativeImportSource(
        nativeBackup,
        id,
        size,
      );
      await runNativeImport({
        plugin: nativeBackup,
        source,
        remote,
        id,
        commitNativeAssets,
        uploadHolder,
      });
    } finally {
      await nativeBackup.closeImport({ id }).catch(() => {});
    }
  } finally {
    await progressListener.remove().catch(() => {});
  }
}

/**
 * Reads the selected path from a Tauri dialog result, or `null`.
 * Tauri 대화상자 결과에서 선택된 경로를 읽고 없으면 `null`을 반환함.
 */
function readDialogSelectedPath(value: unknown): string | null {
  if (typeof value === "string") return value.length > 0 ? value : null;
  if (!Array.isArray(value)) return null;
  const first: unknown = value[0];
  if (typeof first !== "string" || first.length === 0) return null;
  return first;
}

async function loadTauriLocalBackupUnlocked(): Promise<void> {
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
  const source = await createTauriImportSource(path);
  if (usesRemoteBackupApi(forageStorage.realStorage)) {
    await restoreNodeLocalBackupSourceUnlocked(source);
    return;
  }
  await restoreLocalBackupSourceUnlocked(source);
}

/**
 * Reports a failed local backup load to the user.
 * 실패한 로컬 백업 로드 상태를 사용자에게 보고함.
 */
function reportLoadFailure(error: unknown): void {
  console.error(error);
  const detail = error instanceof Error ? error.message : `${error}`;
  void alertError(
    `Failed to load local backup: ${detail}\nCheck the server console or logs for details.`,
  );
}

export async function LoadLocalBackup(): Promise<void> {
  try {
    if (isCapacitor) {
      await runLocalBackupRestore(loadCapacitorLocalBackupUnlocked);
      return;
    }
    if (isTauri) {
      await runLocalBackupRestore(loadTauriLocalBackupUnlocked);
      return;
    }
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
        reportLoadFailure(error);
      }
    };
    reportLocalBackupRestoreProgress("selectingSource", { percent: 0 });
    input.click();
  } catch (error) {
    reportLoadFailure(error);
  }
}