import { afterEach, describe, expect, test, vi } from "vitest";
import type { PluginMetadata } from "@risuai/protocol/domain/pluginTypes.ts";
import { loadPluginRecords } from "src/ts/plugins/apiV3/host/pluginRecords";
import {
  getSqlStorage,
  setSqlStorageForTesting,
} from "src/ts/storage/sql/sqlStorageFactory";
import { batchStorageNotifications } from "src/ts/storage/sql/storageEvents.svelte";
import { openInMemorySqlStorage } from "../storage/helpers/sqliteStorage";

/**
 * Builds a minimal V3 plugin metadata record for storage tests.
 * 저장소 테스트용 최소 V3 플러그인 메타데이터 레코드를 생성한다.
 *
 * @param displayName - Display name to assign. 지정할 표시 이름.
 * @param versionOfPlugin - Plugin semantic version. 플러그인 버전 문자열.
 * @returns Plugin metadata record. 플러그인 메타데이터 레코드.
 */
function makePlugin(displayName: string, versionOfPlugin: string): PluginMetadata {
  return {
    id: "plugin-a",
    position: 0,
    name: "AnChan",
    displayName,
    version: "3.0",
    enabled: true,
    arguments: {},
    realArg: {},
    argMeta: {},
    customLink: [],
    versionOfPlugin,
    updateURL: "",
    allowedIPC: [],
  };
}

/**
 * Persists a plugin record and its script to storage for testing.
 * 테스트를 위해 플러그인 레코드와 스크립트를 저장소에 기록한다.
 *
 * @param storage - SQL storage instance. SQL 저장소 인스턴스.
 * @param displayName - Display name to assign. 지정할 표시 이름.
 * @param versionOfPlugin - Plugin semantic version. 플러그인 버전 문자열.
 * @param script - Plugin script source. 플러그인 스크립트 소스.
 */
async function seedPlugin(
  storage: Awaited<ReturnType<typeof getSqlStorage>>,
  displayName: string,
  versionOfPlugin: string,
  script: string,
): Promise<void> {
  await storage.plugin.upsert(makePlugin(displayName, versionOfPlugin));
  await storage.plugin.script.upsert({ pluginId: "plugin-a", script });
}

describe("Plugin V3 loadPluginRecords", () => {
  afterEach(() => {
    setSqlStorageForTesting(null);
  });

  test("loads plugins and scripts directly without triggering full exportSnapshot", async () => {
    const handle = await openInMemorySqlStorage();
    const exportSpy = vi.spyOn(handle.storage, "exportSnapshot");
    setSqlStorageForTesting(handle.storage);

    try {
      await seedPlugin(handle.storage, "An-Chan", "1.0.0", "Risuai.log('anchan');");
      const loaded = await loadPluginRecords();
      expect(loaded).toHaveLength(1);
      expect(loaded[0]?.name).toBe("AnChan");
      expect(loaded[0]?.script).toBe("Risuai.log('anchan');");
      expect(exportSpy).not.toHaveBeenCalled();
    } finally {
      exportSpy.mockRestore();
      setSqlStorageForTesting(null);
      await handle.close();
    }
  });

  test("returns a consistent metadata and script pair while batchStorageNotifications is open", async () => {
    const handle = await openInMemorySqlStorage();
    setSqlStorageForTesting(handle.storage);

    try {
      const storage = await getSqlStorage();
      await seedPlugin(storage, "An-Chan v0", "0.0.0", "Risuai.log('v0');");

      await batchStorageNotifications(async () => {
        const [loaded] = await Promise.all([
          loadPluginRecords(),
          (async () => {
            const sql = await getSqlStorage();
            await seedPlugin(sql, "An-Chan v1", "1.0.0", "Risuai.log('v1');");
          })(),
        ]);
        expect(loaded).toHaveLength(1);
        expect(loaded[0]?.displayName).toBe("An-Chan v0");
        expect(loaded[0]?.versionOfPlugin).toBe("0.0.0");
        expect(loaded[0]?.script).toBe("Risuai.log('v0');");

        const afterUpdate = await loadPluginRecords();
        expect(afterUpdate).toHaveLength(1);
        expect(afterUpdate[0]?.displayName).toBe("An-Chan v1");
        expect(afterUpdate[0]?.versionOfPlugin).toBe("1.0.0");
        expect(afterUpdate[0]?.script).toBe("Risuai.log('v1');");
      });
    } finally {
      setSqlStorageForTesting(null);
      await handle.close();
    }
  });
});
