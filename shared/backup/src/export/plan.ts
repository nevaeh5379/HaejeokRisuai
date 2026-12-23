import type { LocalBackupMode } from "../protocol/api.ts";
import { getInlayBackupKey } from "../container/entryPolicy.ts";

export interface LocalBackupExportMetadata {
  baseName: string;
  filename: string;
}

export interface LocalBackupExportPlanInput {
  mode: LocalBackupMode;
  assetKeys: readonly string[];
  inlayKeys?: readonly string[];
  essentialAssetKeys?: ReadonlySet<string>;
}

export interface LocalBackupExportPlan {
  assetKeys: string[];
  inlayKeys: string[];
}

function backupBasePrefix(mode: LocalBackupMode): string {
  if (mode === "compatible") return "risu_compatible_backup";
  if (mode === "partial") return "haejeokrisu_partial_backup";
  return "haejeokrisu_backup";
}

export function createLocalBackupExportMetadata(
  mode: LocalBackupMode,
  date = new Date(),
): LocalBackupExportMetadata {
  const dateStr = date.toISOString().slice(0, 10);
  const baseName = `${backupBasePrefix(mode)}_${dateStr}`;

  return {
    baseName,
    filename: `${baseName}.risubackup`,
  };
}

export function createLocalBackupExportPlan(
  input: LocalBackupExportPlanInput,
): LocalBackupExportPlan {
  let assetKeys = input.assetKeys.filter((key) => key.startsWith("assets/"));

  if (input.mode === "partial") {
    const essentialAssetKeys = input.essentialAssetKeys ?? new Set<string>();
    assetKeys = assetKeys.filter((key) => essentialAssetKeys.has(key));
  }

  const inlayKeys =
    input.mode === "native"
      ? (input.inlayKeys ?? []).filter(
          (key) => getInlayBackupKey(key) !== null,
        )
      : [];

  return { assetKeys, inlayKeys };
}
