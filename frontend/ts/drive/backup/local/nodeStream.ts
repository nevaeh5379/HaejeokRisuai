import { LocalWriter, forageStorage } from "../../../core/globalApi.svelte";
import { alertClear, alertNormal } from "../../../gui/alert";
import { isCapacitor, isTauri } from "src/ts/core/platform";
import { sleep } from "../../../util/util";
import { NodeStorage } from "../../../storage/files/nodeStorage";
import { createLocalBackupExportMetadata } from "@risuai/backup-core/export/plan";
import { streamBackupResponse } from "@risuai/backup-core/container/importSource";
import {
  getLocalBackupPerformance,
  logger,
  reportLocalBackupProgress,
} from "./shared";
import type { LocalBackupPerformanceSettings } from "../../../storage/backup/localBackupPerformance";

export const streamRemoteBackupResponse: typeof streamBackupResponse =
  streamBackupResponse;

type NodeServerBackupMode = "native" | "compatible" | "partial";

type NodeExportElapsed = () => number;

interface NodeNativeWriterHolder {
  writer: LocalWriter | null;
}

interface NodeExportStreamContext {
  nodeStorage: NodeStorage;
  mode: NodeServerBackupMode;
  holder: NodeNativeWriterHolder;
  elapsed: NodeExportElapsed;
  jobId: string;
}

interface NodeExportPolling {
  keepPolling: boolean;
  promise: Promise<void>;
}

/**
 * Reads and validates the Node storage instance required by Node backups.
 * Node 백업에 필요한 NodeStorage 인스턴스를 읽고 검증함.
 */
function requireNodeStreamStorage(elapsed: NodeExportElapsed): NodeStorage {
  const storage = forageStorage.realStorage;
  if (!(storage instanceof NodeStorage)) {
    logger.error("node-stream.storage-mismatch", {
      actualStorage: storage.constructor.name,
      elapsedMs: elapsed(),
    });
    throw new Error("Node local backup requires NodeStorage");
  }
  return storage;
}

/**
 * Opens the native document writer for a Node-streamed backup, or `null`
 * when the user cancelled the picker.
 * Node 스트리밍 백업을 위한 네이티브 문서 라이터를 엶. 사용자가
 * 선택기를 취소한 경우 `null`을 반환함.
 */
async function openNodeNativeWriter(
  mode: NodeServerBackupMode,
  performance: LocalBackupPerformanceSettings,
  elapsed: NodeExportElapsed,
): Promise<LocalWriter | null> {
  const writer = new LocalWriter();
  writer.setBufferSize(performance.writerBufferKiB * 1024);
  reportLocalBackupProgress("selectingDestination", { percent: 1 });
  const { baseName } = createLocalBackupExportMetadata(mode);
  logger.info("node-stream.writer-init {baseName}", {
    baseName,
    elapsedMs: elapsed(),
  });
  if (!(await writer.init(baseName, ["risubackup"]))) {
    // Quiet-failure suspect #1: the native document picker was cancelled
    // (either by the system on cold start or by the user). The progress UI
    // was already shown, so alertClear() makes it vanish silently.
    logger.warn("node-stream.writer-cancelled {platform}", {
      platform: isCapacitor ? "capacitor" : "tauri",
      elapsedMs: elapsed(),
    });
    alertClear();
    return null;
  }
  logger.info("node-stream.writer-opened", { elapsedMs: elapsed() });
  return writer;
}

/**
 * Polls the export job progress until stopped, logging terminal states.
 * 종료 상태를 로깅하며 작업 진행률이 중지될 때까지 폴링함.
 */
function startNodeExportProgressPolling(
  nodeStorage: NodeStorage,
  jobId: string,
  updateIntervalMs: number,
  elapsed: NodeExportElapsed,
): NodeExportPolling {
  const polling: NodeExportPolling = {
    keepPolling: true,
    promise: Promise.resolve(),
  };
  polling.promise = (async (): Promise<void> => {
    while (polling.keepPolling) {
      await pollNodeExportProgressOnce(nodeStorage, jobId, elapsed);
      await sleep(updateIntervalMs);
    }
  })();
  return polling;
}

async function pollNodeExportProgressOnce(
  nodeStorage: NodeStorage,
  jobId: string,
  elapsed: NodeExportElapsed,
): Promise<void> {
  try {
    const state = await nodeStorage.backup.getExportProgress(jobId);
    const progress = state.progress;
    if (progress !== undefined) {
      reportLocalBackupProgress(progress.stage, {
        current: progress.current,
        total: progress.total,
      });
    }

    const logInfo = {
      status: state.status,
      stage: progress?.stage ?? "none",
      elapsedMs: elapsed(),
    };
    const message = "node-stream.poll-final-state";

    if (state.status === "complete") logger.info(message, logInfo);
    else if (state.status === "error") logger.error(message, logInfo);
  } catch (error) {
    // The completion request remains authoritative. A transient status
    // polling failure must not abort the actual browser download.
    logger.warn("node-stream.poll-error", {
      error: error instanceof Error ? error.message : String(error),
      elapsedMs: elapsed(),
    });
  }
}

/**
 * Streams the finished export through the native writer or an anchor download.
 * 완료된 내보내기를 네이티브 라이터 또는 앵커 다운로드로 스트리밍함.
 */
async function streamNodeExport(
  context: NodeExportStreamContext,
): Promise<void> {
  const { nodeStorage, mode, holder, elapsed, jobId } = context;
  if (holder.writer) {
    logger.info("node-stream.opening-export-stream {jobId}", {
      jobId,
      elapsedMs: elapsed(),
    });
    const response = await nodeStorage.backup.openExportStream(jobId);
    reportLocalBackupProgress("database", { percent: 5 });
    await streamRemoteBackupResponse(response, holder.writer);
    logger.info("node-stream.download-streamed", {
      elapsedMs: elapsed(),
    });
    await holder.writer.close();
    holder.writer = null;
    logger.info("node-stream.writer-closed", { elapsedMs: elapsed() });
    return;
  }

  const anchor = document.createElement("a");
  anchor.href = await nodeStorage.backup.getExportDownloadUrl(jobId);
  anchor.download = createLocalBackupExportMetadata(mode).filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  reportLocalBackupProgress("database", { percent: 5 });
  logger.info("node-stream.anchor-download-clicked", {
    elapsedMs: elapsed(),
  });
}

/**
 * Creates the export job, downloads the archive, and finalizes the backup.
 * 내보내기 작업을 생성하고 아카이브를 다운로드한 뒤 백업을 최종화함.
 */
async function runNodeExportStream(
  context: Omit<NodeExportStreamContext, "jobId">,
  performance: LocalBackupPerformanceSettings,
): Promise<void> {
  // The server streams persisted inlays directly; exporting must not mutate them.
  reportLocalBackupProgress("preparing", { percent: 4 });
  logger.info("node-stream.creating-export-job", {
    elapsedMs: context.elapsed(),
  });
  const job = await context.nodeStorage.backup.createExportJob({
    mode: context.mode,
    pageSize: performance.databasePageRecords,
    fragmentRecords: performance.fragmentRecords,
  });
  logger.info("node-stream.export-job-created {jobId}", {
    jobId: job.id,
    elapsedMs: context.elapsed(),
  });
  const polling = startNodeExportProgressPolling(
    context.nodeStorage,
    job.id,
    performance.progressUpdateMs,
    context.elapsed,
  );
  try {
    await streamNodeExport({ ...context, jobId: job.id });
    const completion = await context.nodeStorage.backup.waitForExport(job.id);    if (completion.status !== "complete") {
      logger.error("node-stream.export-failed {reason}", {
        reason: completion.error ?? "unknown",
        elapsedMs: context.elapsed(),
      });
      throw new Error(completion.error ?? "Local backup download failed");
    }
    logger.info("node-stream.complete", { elapsedMs: context.elapsed() });
    reportLocalBackupProgress("finalizing", { percent: 100 });
    alertNormal("Success");
  } finally {
    polling.keepPolling = false;
    await polling.promise;
  }
}

export async function saveNodeLocalBackupStream(
  mode: NodeServerBackupMode,
): Promise<void> {
  const startedAt = Date.now();
  const elapsed = (): number => Date.now() - startedAt;
  logger.info("node-stream.start {mode}", { mode, elapsedMs: elapsed() });
  await forageStorage.Init();
  const nodeStorage = requireNodeStreamStorage(elapsed);
  const performance = await getLocalBackupPerformance();
  logger.debug("node-stream.performance", {
    databasePageRecords: performance.databasePageRecords,
    fragmentRecords: performance.fragmentRecords,
    writerBufferKiB: performance.writerBufferKiB,
    progressUpdateMs: performance.progressUpdateMs,
  });
  const holder: NodeNativeWriterHolder = { writer: null };
  if (isTauri || isCapacitor) {
    holder.writer = await openNodeNativeWriter(mode, performance, elapsed);
    if (holder.writer === null) return;
  }
  try {
    await runNodeExportStream(
      { nodeStorage, mode, holder, elapsed },
      performance,
    );
  } catch (error) {
    logger.error("node-stream.failed {error}", {
      error: error instanceof Error ? error.message : String(error),
      elapsedMs: elapsed(),
    });
    throw error;
  } finally {
    if (holder.writer) await holder.writer.close().catch(() => {});
  }
}