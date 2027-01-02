import { beforeEach, describe, expect, test, vi } from "vitest";
import type { RisuPlugin } from "@risuai/protocol/domain/legacy/plugin.ts";
import * as alerts from "src/ts/gui/alert";
import { setPluginDatabase } from "src/ts/plugins/apiV3/host/data.svelte";
import {
  getSqlStorage,
  setSqlStorageForTesting,
} from "src/ts/storage/sql/sqlStorageFactory";
import { openInMemorySqlStorage } from "../storage/helpers/sqliteStorage";

function plugin(name: string, script = name): RisuPlugin {
  return {
    name,
    script,
    version: "3.0",
    enabled: true,
    allowedIPC: [],
    arguments: {},
    realArg: {},
    argMeta: {},
    customLink: [],
  };
}

beforeEach(async () => {
  const handle = await openInMemorySqlStorage();
  setSqlStorageForTesting(handle.storage);
  vi.spyOn(alerts, "alertConfirm").mockResolvedValue(true);
  return async () => {
    vi.restoreAllMocks();
    setSqlStorageForTesting(null);
    await handle.close();
  };
});

describe("Plugin V3 setDatabase({ plugins })", () => {
  test("keeps installed plugins when nothing is approved", async () => {
    const storage = await getSqlStorage();
    const confirm = vi.mocked(alerts.alertConfirm);
    await setPluginDatabase({ plugins: [plugin("A"), plugin("B")] });
    const before = await storage.plugin.loadAllWithScripts();
    expect(before).toHaveLength(2);
    confirm.mockClear().mockResolvedValue(false);
    await setPluginDatabase({
      plugins: [plugin("A"), plugin("B", "update")],
    });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(await storage.plugin.loadAllWithScripts()).toEqual(before);
    await setPluginDatabase({ plugins: [] });
    expect(await storage.plugin.loadAllWithScripts()).toEqual(before);
  });

  test("updates in place and appends only approved names in request order", async () => {
    const storage = await getSqlStorage();
    const confirm = vi.mocked(alerts.alertConfirm);
    await setPluginDatabase({
      plugins: [
        plugin("A"),
        { ...plugin("B"), enabled: false, allowedIPC: ["A"] },
        plugin("C"),
      ],
    });
    const before = await storage.plugin.loadAllWithScripts();
    confirm.mockResolvedValueOnce(false);
    await setPluginDatabase({
      plugins: [
        plugin("A", "rejected"),
        plugin("D"),
        plugin("B", "updated"),
        plugin("E"),
        plugin("D", "latest"),
      ],
    });
    const after = await storage.plugin.loadAllWithScripts();
    expect(after.map(({ metadata }) => metadata.name)).toEqual([
      "A",
      "B",
      "C",
      "D",
      "E",
    ]);
    expect(after.slice(0, 3)).toEqual([
      before[0],
      { ...before[1], script: "updated" },
      before[2],
    ]);
    expect(after[3]?.script).toBe("latest");
  });
});
