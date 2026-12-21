import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";

/** Repair only the stale active preset produced by the old SQL migration. */
export async function repairLegacyModuleIntegration(
  storage: ISqlStorage,
  activeId: string,
  _position: number,
  legacyValue: unknown,
): Promise<boolean> {
  if (typeof legacyValue !== "string" || !legacyValue) return false;
  try {
    const { moduleIntergration } = await storage.preset.read(
      activeId,
      "moduleIntergration",
    );
    const currentIntegration: unknown = moduleIntergration;
    if (currentIntegration !== undefined) return false;
    await storage.preset.update(activeId, { moduleIntergration: legacyValue });
    return true;
  } catch {
    return false;
  }
}
