// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginMetadata } from "./pluginTypes";
import type { ISqlStorage } from "../storage/sql/ISqlStorage";
import type { SqlCommit } from "../storage/sql/sqlCommit";
import { pluginStore } from "../stores/domain/pluginStore.svelte";

const { alertConfirmMock } = vi.hoisted(() => ({
  alertConfirmMock: vi.fn(async () => true),
}));

vi.mock("../alert", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../alert")>();
  return {
    ...actual,
    alertConfirm: alertConfirmMock,
  };
});

import { getV2PluginAPIs } from "./plugins.svelte";

function storedPlugin(): PluginMetadata {
  return {
    id: "plugin-1",
    position: 0,
    name: "Stored plugin",
    arguments: {},
    realArg: {},
    customLink: [],
    argMeta: {},
    version: "3.0",
    enabled: true,
  };
}

function incomingPlugin() {
  return {
    name: "Incoming plugin",
    arguments: {},
    realArg: {},
    customLink: [],
    argMeta: {},
    version: "3.0" as const,
    enabled: true,
    script: "incoming source",
  };
}

describe("plugin compatibility database writes", () => {
  let releaseCommit: () => void;
  let storage: ISqlStorage;

  beforeEach(async () => {
    alertConfirmMock.mockReset();
    alertConfirmMock.mockResolvedValue(true);
    const commitGate = new Promise<void>((resolve) => {
      releaseCommit = resolve;
    });
    storage = {
      getRevision: vi.fn(() => 0),
      loadSettingKey: vi.fn(async () => undefined),
      commit: vi.fn(async (_commit: SqlCommit) => {
        await commitGate;
        return { revision: 1 };
      }),
      plugin: {
        load: vi.fn(async () => null),
        loadAll: vi.fn(async () => [storedPlugin()]),
        upsert: vi.fn(async () => undefined),
        upsertMany: vi.fn(async () => undefined),
        delete: vi.fn(async () => undefined),
        deleteMany: vi.fn(async () => undefined),
        setEnabled: vi.fn(async () => undefined),
        reorder: vi.fn(async () => undefined),
        script: {
          load: vi.fn(async () => ({
            pluginId: "plugin-1",
            script: "stored source",
          })),
          upsert: vi.fn(async () => undefined),
          upsertMany: vi.fn(async () => undefined),
        },
      },
    } as unknown as ISqlStorage;
    await pluginStore.init(storage);
  });

  it("preserves installed plugins when setDatabase receives an empty plugin list", async () => {
    releaseCommit();
    await getV2PluginAPIs().setDatabase({ plugins: [] });

    expect(pluginStore.plugins).toHaveLength(1);
    expect(pluginStore.plugins[0]?.name).toBe("Stored plugin");
    expect(storage.commit).not.toHaveBeenCalled();
  });

  it("does not resolve setDatabase before an approved plugin installation commits", async () => {
    const writing = getV2PluginAPIs().setDatabase({
      plugins: [incomingPlugin()],
    });
    let settled = false;
    void writing.finally(() => {
      settled = true;
    });

    await vi.waitFor(() => {
      expect(storage.commit).toHaveBeenCalledOnce();
    });
    expect(settled).toBe(false);
    expect(pluginStore.plugins).toHaveLength(1);

    releaseCommit();
    await writing;

    expect(settled).toBe(true);
    expect(pluginStore.plugins.map((plugin) => plugin.name)).toEqual([
      "Stored plugin",
      "Incoming plugin",
    ]);
  });

  it("propagates approved plugin installation failures to setDatabase callers", async () => {
    releaseCommit();
    storage.commit = vi.fn(async () => {
      throw new Error("plugin commit failed");
    });

    await expect(
      getV2PluginAPIs().setDatabase({ plugins: [incomingPlugin()] }),
    ).rejects.toThrow("plugin commit failed");
    expect(pluginStore.plugins).toHaveLength(1);
  });
});
