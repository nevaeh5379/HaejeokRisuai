import { afterEach, describe, expect, test, vi } from "vitest";
import { loadPluginRecords } from "src/ts/plugins/apiV3/host/data.svelte";
import { setSqlStorageForTesting } from "src/ts/storage/sql/sqlStorageFactory";
import { openInMemorySqlStorage } from "../storage/helpers/sqliteStorage";

describe("Plugin V3 loadPluginRecords", () => {
  afterEach(() => {
    setSqlStorageForTesting(null);
  });

  test("loads plugins and scripts directly without triggering full exportSnapshot", async () => {
    const handle = await openInMemorySqlStorage();
    const exportSpy = vi.spyOn(handle.storage, "exportSnapshot");
    setSqlStorageForTesting(handle.storage);

    try {
      await handle.storage.plugin.upsert({
        id: "plugin-a",
        position: 0,
        name: "AnChan",
        displayName: "An-Chan",
        version: "3.0",
        enabled: true,
        arguments: {},
        realArg: {},
        argMeta: {},
        customLink: [],
        versionOfPlugin: "1.0.0",
        updateURL: "",
        allowedIPC: [],
      });
      await handle.storage.plugin.script.upsert({
        pluginId: "plugin-a",
        script: "Risuai.log('anchan');",
      });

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
});
