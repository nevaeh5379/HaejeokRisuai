import { loadPlugins } from "../plugins/plugins.svelte";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { refreshModulesFromStorage } from "../storage/sql/moduleStorage.svelte";
import { refreshActivePersona } from "../storage/sql/activePersona.svelte";
import {
  ensureDeferredSettingLoaded,
  hydratePluginCustomStorageKeyList,
} from "../storage/sql/settingsStorage.svelte";
import { androidDiagnosticCheckpoint } from "../android/androidCrashDiagnostics";

/**
 * Hydrates the relational settings that are not part of the shallow startup
 * snapshot. Hydration is deliberately sequential: the Android (Capacitor)
 * bridge serializes every returned row to JSON, so loading domains one by
 * one limits temporary peak memory on low-RAM devices.
 */
export async function initRuntimeSettings(storage: ISqlStorage): Promise<void> {
  await androidDiagnosticCheckpoint("startup:custom-models");
  await ensureDeferredSettingLoaded("customModels", storage);

  // Persona hydration is correctness-critical because prompts depend on it.
  await androidDiagnosticCheckpoint("startup:personas");
  await refreshActivePersona(storage);

  // The remaining runtime extras retain their historical best-effort
  // behavior. Persona hydration above deliberately stays outside this catch.
  try {
    await androidDiagnosticCheckpoint("startup:modules");
    await refreshModulesFromStorage(storage);

    hydratePluginCustomStorageKeyList(
      await storage.pluginCustomStorage.keys({ offset: 0, limit: 10000 }),
    );
    await androidDiagnosticCheckpoint("startup:plugins");
    await loadPlugins();
  } catch (err) {
    console.error("[RUNTIME SETTINGS INIT ERROR]:", err);
  }
}
