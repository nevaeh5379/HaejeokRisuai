import { repairLegacyModuleIntegration } from "../storage/presets/legacyPresetMigration";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import {
  getActivePresetIndex,
  presetMeta,
  refreshPresetsFromStorage,
} from "../storage/sql/presetStorage.svelte";
import {
  getBootstrapModuleIntegration,
  releaseBootstrapSettingsState,
} from "../storage/sql/settingsStorage.svelte";

/** Load the independent preset domain, then release legacy root mirrors. */
export async function initPresetDomain(storage: ISqlStorage): Promise<void> {
  try {
    await refreshPresetsFromStorage(storage);
    if (
      await repairLegacyModuleIntegration(
        storage,
        presetMeta.activeId,
        getActivePresetIndex(),
        getBootstrapModuleIntegration(),
      )
    ) {
      await refreshPresetsFromStorage(storage);
    }

    releaseBootstrapSettingsState();
    performance.mark("active-preset-ready");
  } catch (error) {
    console.error("[PRESET DOMAIN INIT ERROR]:", error);
  }
}
