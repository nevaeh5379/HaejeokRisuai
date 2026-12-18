import { loadPlugins } from "../plugins/plugins.svelte";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { androidDiagnosticCheckpoint } from "../android/androidCrashDiagnostics";

/**
 * Initializes runtime domains directly from SQL storage. Persona loading stays
 * outside the best-effort catch because prompts depend on it.
 * SQL 저장소에서 런타임 도메인을 직접 초기화합니다. 프롬프트가 의존하므로
 * 페르소나 로딩은 최선 노력 캐치 블록 밖에 유지합니다.
 */
export async function initRuntimeSettings(storage: ISqlStorage): Promise<void> {
  await androidDiagnosticCheckpoint("startup:custom-models");

  // Persona loading is correctness-critical because prompts depend on it.
  await androidDiagnosticCheckpoint("startup:personas");
  const activePersona = await storage.persona.active.get();
  if (activePersona) {
    await activePersona.get();
  } else {
    await storage.persona.list(
      { offset: 0, limit: 1 },
      "name",
      "icon",
      "personaPrompt",
      "note",
      "largePortrait",
    );
  }

  // The remaining runtime extras retain their historical best-effort
  // behavior. Persona loading above deliberately stays outside this catch.
  try {
    await androidDiagnosticCheckpoint("startup:modules");
    await androidDiagnosticCheckpoint("startup:plugins");
    await loadPlugins();
  } catch (err) {
    console.error("[RUNTIME SETTINGS INIT ERROR]:", err);
  }
}
