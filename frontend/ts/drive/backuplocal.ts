import { alertError, alertConfirm } from "../gui/alert";
import * as m from "src/paraglide/messages";
import { forageStorage } from "../core/globalApi.svelte";
import { runExclusiveLocalBackupOperation } from "./localBackupOperationGate";
import { saveNodeLocalBackupStream } from "./backuplocalNodeStream";
import { saveLocalBackupWithOptions, listBackupAssetKeys } from "./backuplocalExport";
import {
  LoadLocalBackup,
  restoreLocalBackupFile,
  createAndroidAssetCommit,
  createAndroidImportSource,
  ensureTauriBackupAssetsDirectory,
  restoreInlayBackupEntry,
} from "./backuplocalRestore";
import {
  buildPortableLocalBackupDatabase,
  createBackupDatabaseSnapshot,
  logger,
  normalizeLocalBackupAssetPath,
  selectLocalBackupAssetRestoreMode,
  usesRemoteBackupApi,
  type LocalBackupMode,
} from "./localBackupShared";
import {
  createNodeBackupAssetRequest,
  streamNodeBackupAssets,
} from "@risuai/backup-core/node/export/assets";

export type { InlayRestoreResult } from "@risuai/backup-core/restore/inlay";
export { createNodeBackupAssetRequest, streamNodeBackupAssets };
export {
  streamRemoteBackupResponse,
} from "./backuplocalNodeStream";
export {
  buildPortableLocalBackupDatabase,
  createBackupDatabaseSnapshot,
  listBackupAssetKeys,
  LoadLocalBackup,
  restoreLocalBackupFile,
  createAndroidAssetCommit,
  createAndroidImportSource,
  ensureTauriBackupAssetsDirectory,
  normalizeLocalBackupAssetPath,
  restoreInlayBackupEntry,
  selectLocalBackupAssetRestoreMode,
  usesRemoteBackupApi,
};
export type { LocalBackupMode };

export async function SaveLocalBackup(mode: LocalBackupMode = "native") {
  const startedAt = Date.now();
  logger.info("save.start {mode}", { mode });
  try {
    await runExclusiveLocalBackupOperation("save", async () => {
      if (usesRemoteBackupApi(forageStorage.realStorage)) {
        logger.info("save.route {route}", { route: "node" });
        await saveNodeLocalBackupStream(mode);
        return;
      }
      logger.info("save.route {route}", { route: "local" });
      await saveLocalBackupWithOptions({
        mode,
        partial: false,
        assetScope: "all",
      });
    });
    logger.info("save.complete", {
      mode,
      elapsedMs: Date.now() - startedAt,
    });
  } catch (error) {
    logger.error("save.failed {error}", {
      mode,
      error: error instanceof Error ? error.message : String(error),
      elapsedMs: Date.now() - startedAt,
    });
    console.error("SaveLocalBackup failed:", error);
    void alertError(error);
  }
}

/** Save a native backup containing only the essential visual assets. */
export async function SavePartialLocalBackup() {
  const startedAt = Date.now();
  logger.info("partial-save.start");
  try {
    if (!(await alertConfirm(m.partialBackupFirstConfirm()))) {
      logger.info("partial-save.cancelled {at}", { at: "confirm-1" });
      return;
    }
    if (!(await alertConfirm(m.partialBackupSecondConfirm()))) {
      logger.info("partial-save.cancelled {at}", { at: "confirm-2" });
      return;
    }
    await runExclusiveLocalBackupOperation("partial-save", async () => {
      if (usesRemoteBackupApi(forageStorage.realStorage)) {
        logger.info("partial-save.route {route}", { route: "node" });
        await saveNodeLocalBackupStream("partial");
        return;
      }
      logger.info("partial-save.route {route}", { route: "local" });
      await saveLocalBackupWithOptions({
        mode: "native",
        partial: true,
        assetScope: "essential",
      });
    });
    logger.info("partial-save.complete", {
      elapsedMs: Date.now() - startedAt,
    });
  } catch (error) {
    logger.error("partial-save.failed {error}", {
      error: error instanceof Error ? error.message : String(error),
      elapsedMs: Date.now() - startedAt,
    });
    console.error("SavePartialLocalBackup failed:", error);
    void alertError(error);
  }
}