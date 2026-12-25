import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import { createSqlQuery, type SqlQuery } from "../storage/sql/sqlQuery.svelte";
import { SqlReadCache } from "../storage/sql/sqlReadCache";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import {
  onStorageChanged,
  trackSettingKeys,
} from "../storage/sql/storageEvents.svelte";

const CUSTOM_MODELS_KEY = ["customModels"] as const;

const customModelsReadCache = new SqlReadCache<
  string,
  SettingFields["customModels"]
>({ maxEntries: 1 });

onStorageChanged("setting", (changedKey) => {
  if (!changedKey || changedKey === "customModels") {
    customModelsReadCache.invalidatePrefix("setting:");
  }
});

/**
 * Creates a component-scoped reactive SQL query for persisted `customModels`,
 * sharing a single invalidated read cache across mounted components.
 * 컴포넌트 생명주기에 묶인 `customModels` 반응형 SQL 쿼리를 생성하며,
 * 마운트된 컴포넌트 간에 단일 무효화 읽기 캐시를 공유함.
 *
 * @returns Reactive `SqlQuery` handle for `customModels`. `customModels`용 반응형 `SqlQuery` 핸들.
 */
export function createCustomModelsQuery(): SqlQuery<
  SettingFields["customModels"]
> {
  return createSqlQuery({
    query: async () => {
      trackSettingKeys(CUSTOM_MODELS_KEY);
      const sql = await getSqlStorage();
      return (await sql.setting.get("customModels")) ?? [];
    },
    cache: {
      store: customModelsReadCache,
      key: () => "customModels",
      tags: ["setting:customModels"],
    },
  });
}
