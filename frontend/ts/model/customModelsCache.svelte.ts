import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import { onStorageChanged } from "../storage/sql/storageEvents.svelte";

let cachedCustomModels = $state.raw<SettingFields["customModels"]>([]);
let hasLoaded = false;
let inflight: Promise<void> | null = null;

/**
 * Returns whether the code is running inside a Vitest test process.
 * Vitest 테스트 프로세스 내부에서 실행 중인지 반환함.
 */
function isVitestEnv(): boolean {
  return typeof process !== "undefined" && Boolean(process.env?.VITEST);
}

/**
 * Loads the persisted `customModels` list from SQL storage into the reactive
 * synchronous cache used by `getModelInfo`.
 * `getModelInfo`가 사용하는 반응형 동기 캐시에 SQL 저장소의 `customModels`
 * 목록을 불러옴.
 */
export async function refreshCustomModelsCache(): Promise<void> {
  if (isVitestEnv()) return;
  if (inflight) return inflight;
  const run = (async () => {
    try {
      const sql = await getSqlStorage();
      const models = await sql.setting.get("customModels");
      cachedCustomModels = models ?? [];
      hasLoaded = true;
    } catch {
      // Ignore when SQL storage is not initialized (e.g. unit tests).
    } finally {
      inflight = null;
    }
  })();
  inflight = run;
  return run;
}

/**
 * Updates the reactive custom models cache directly from an already-loaded list.
 * 이미 불러온 목록으로 반응형 커스텀 모델 캐시를 직접 갱신함.
 *
 * @param models - Latest custom models list. 최신 커스텀 모델 목록.
 */
export function updateCustomModelsCache(
  models: SettingFields["customModels"] | undefined,
): void {
  cachedCustomModels = models ?? [];
  hasLoaded = true;
}

/**
 * Returns the latest cached `customModels` synchronously and triggers a
 * background SQL load on first access. Reading this inside a Svelte derived or
 * template automatically re-renders once the cache populates or updates.
 * 최신 캐시된 `customModels`를 동기적으로 반환하며, 최초 접근 시 백그라운드
 * SQL 로드를 시작함. Svelte derived나 템플릿 내부에서 읽으면 캐시가 채워지거나
 * 갱신될 때 자동으로 다시 렌더링됨.
 *
 * @returns Cached custom models array. 캐시된 커스텀 모델 배열.
 */
export function getCachedCustomModels(): SettingFields["customModels"] {
  if (!hasLoaded && !inflight) {
    void refreshCustomModelsCache();
  }
  return cachedCustomModels;
}

onStorageChanged("setting", (changedKey) => {
  if (!changedKey || changedKey === "customModels") {
    void refreshCustomModelsCache();
  }
});
