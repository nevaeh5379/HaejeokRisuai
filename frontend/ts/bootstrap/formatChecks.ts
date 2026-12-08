import { checkCharOrder } from "../globalApi.svelte";

/**
 * Checks and updates the database format to the latest version.
 */
export async function checkNewFormat(): Promise<void> {
  // Runtime storage is SQL-only. Legacy aggregate migrations are completed
  // before startup data is installed, so format checks must never reach into
  // domain-owned state through SettingsStore.
  checkCharOrder();
}

/**
 * No-op: SQL storage assigns unique character and chat IDs at creation time,
 * so startup ID assignment is no longer needed. Kept as a named bootstrap
 * step for symmetry with the legacy migration pipeline.
 */
export function assignIds(): void {
  return;
}
