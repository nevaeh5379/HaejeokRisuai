import { repairLegacyModuleIntegration } from "../storage/presets/legacyPresetMigration";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";

/**
 * Initializes the preset domain by repairing legacy module integration data and
 * marks it ready. Returns whether initialization succeeded.
 * 레거시 모듈 통합 데이터를 복구하여 프리셋 도메인을 초기화하고 준비 완료로
 * 표시합니다. 초기화 성공 여부를 반환합니다.
 */
export async function initPresetDomain(storage: ISqlStorage): Promise<boolean> {
  try {
    const legacyModuleIntegration =
      await storage.setting.get("moduleIntergration");
    let activePresetId = (await storage.preset.active.get())?.id ?? null;
    if (!activePresetId) {
      const first = await storage.preset.list({ offset: 0, limit: 1 });
      activePresetId = first[0]?.id ?? null;
    }
    if (activePresetId) {
      await repairLegacyModuleIntegration(
        storage,
        activePresetId,
        0,
        legacyModuleIntegration,
      );
    }

    performance.mark("active-preset-ready");
    return true;
  } catch (error) {
    console.error("[PRESET DOMAIN INIT ERROR]:", error);
    return false;
  }
}
