import { displayOtherSettingsItems } from "src/ts/setting/displaySettingsDataOther";
import { setSettingValue } from "src/ts/setting/utils";
import { flushSync, mount, unmount } from "svelte";
import { expect, test, vi } from "vitest";
import { createPresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
import SettingText from "src/lib/Setting/Wrappers/SettingText.svelte";
import { getModelInfo } from "src/ts/model/modellist";
import { setSqlStorageForTesting } from "src/ts/storage/sql/sqlStorageFactory";
import { describeSqlStorage, withSqlStorage } from "./helpers/storageDrivers.ts";

function edit(element: HTMLInputElement, value: string) {
  element.value = value;
  element.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
  expect(element.value).toBe(value);
}

describeSqlStorage("settings input debounce", (driver) => {
  test("keeps the latest edit, pins its preset and flushes on unmount", async () => {
    await withSqlStorage(driver, async (storage) => {
      const first = await storage.preset.create("First");
      const second = await storage.preset.create("Second");
      await first.update({ mainPrompt: "before" });
      await second.update({ mainPrompt: "untouched" });
      await storage.preset.active.set(first.id);
      setSqlStorageForTesting(storage);
      const target = document.createElement("div");
      const saved: string[] = [];
      const defaults = createPresetSettings();
      const component = mount(SettingText, {
        target,
        props: {
          item: {
            id: "prompt",
            type: "text",
            bindKey: "mainPrompt",
            onChange: (value) => { saved.push(String(value)); },
          },
          ctx: {
            db: defaults,
            preset: { ...defaults, id: first.id, position: 0, name: "First", mainPrompt: "before" },
            modelInfo: getModelInfo(""),
            subModelInfo: getModelInfo(""),
          },
        },
      });
      try {
        flushSync();
        const input = target.querySelector("input");
        if (!input) throw new Error("Missing text input");
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        edit(input, "a");
        await vi.advanceTimersByTimeAsync(400);
        edit(input, "ab");
        await vi.advanceTimersByTimeAsync(499);
        expect(saved).toEqual([]);
        expect(await storage.preset.read(first.id, "mainPrompt")).toEqual({ mainPrompt: "before" });
        await storage.preset.active.set(second.id);
        await vi.advanceTimersByTimeAsync(1);
        vi.useRealTimers();
        await vi.waitFor(() => expect(saved).toEqual(["ab"]));
        edit(input, "abc");
        await unmount(component);
        await vi.waitFor(() => expect(saved).toEqual(["ab", "abc"]), { timeout: 400 });
        expect(await storage.preset.read(first.id, "mainPrompt")).toEqual({ mainPrompt: "abc" });
        expect(await storage.preset.read(second.id, "mainPrompt")).toEqual({ mainPrompt: "untouched" });
      } finally {
        vi.useRealTimers();
        setSqlStorageForTesting(null);
      }
    });
  });
});

describeSqlStorage("custom setting saves", (driver) => {
  test("combines sibling edits from stale contexts without mutating query state", async () => {
    await withSqlStorage(driver, async (storage) => {
      const left = displayOtherSettingsItems.find((item) => item.id === "display.leadingDoubleQuote");
      const right = displayOtherSettingsItems.find((item) => item.id === "display.trailingDoubleQuote");
      if (!left || !right) throw new Error("Missing quote settings");
      const defaults = createPresetSettings();
      const original: [string, string, string, string] = ["a", "b", "c", "d"];
      await storage.setting.set("customQuotesData", original);
      const ctx = {
        db: { ...defaults, customQuotesData: original },
        preset: { ...defaults, id: "", position: 0, name: "" },
        modelInfo: getModelInfo(""),
        subModelInfo: getModelInfo(""),
      };
      setSqlStorageForTesting(storage);
      try {
        await Promise.all([
          setSettingValue(left, "L", ctx),
          setSettingValue(right, "R", { ...ctx, db: { ...ctx.db } }),
        ]);
        expect(ctx.db.customQuotesData).toEqual(["a", "b", "c", "d"]);
        expect(await storage.setting.get("customQuotesData")).toEqual(["L", "R", "c", "d"]);
      } finally {
        setSqlStorageForTesting(null);
      }
    });
  });
});
