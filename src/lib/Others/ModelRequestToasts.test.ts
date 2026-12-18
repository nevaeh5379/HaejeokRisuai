import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { flushSync, mount, unmount } from "svelte";
import ModelRequestToasts from "./ModelRequestToasts.svelte";
import { notifyModelRequest } from "src/ts/process/request/modelRequestNotices";
import { settingsStore } from "src/ts/stores/domain";

describe("ModelRequestToasts", () => {
  let target: HTMLDivElement;
  let instance: ReturnType<typeof mount> | null = null;

  beforeAll(() => {
    notifyModelRequest("aux-model", "submodel");
  });

  afterEach(async () => {
    if (instance) await unmount(instance);
    instance = null;
    target.remove();
    settingsStore.state.generationStatsPosition = "bottom-right";
  });

  function render(position: "bottom-right" | "off") {
    settingsStore.state.generationStatsPosition = position;
    target = document.createElement("div");
    document.body.appendChild(target);
    instance = mount(ModelRequestToasts, { target });
    flushSync();
    return target.textContent ?? "";
  }

  it("shows auxiliary requests when no generation stats float is mounted", () => {
    expect(render("bottom-right")).toContain("aux-model");
  });

  it("stays hidden when the generation stats float is off", () => {
    expect(render("off").trim()).toBe("");
  });
});
