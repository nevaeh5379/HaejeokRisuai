import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  localStorage.removeItem("risu_update_channel");
  vi.unstubAllEnvs();
  vi.resetModules();
});

it("defaults to the installed channel and keeps explicit choices across upgrades", async () => {
  vi.stubEnv("VITE_HAEJEOK_BUILD_TAG", "b8502");
  vi.stubEnv("VITE_HAEJEOK_STABLE_TAG", "");
  const build = await import("./updateChannel");
  expect(build.getUpdateChannel()).toBe("build");
  build.setUpdateChannel("build");
  vi.resetModules();
  vi.stubEnv("VITE_HAEJEOK_STABLE_TAG", "v26.12.1");
  const stable = await import("./updateChannel");
  expect((await import("./appVersion")).appVer).toBe("v26.12.1");
  expect(stable.getUpdateChannel()).toBe("build");
  localStorage.removeItem("risu_update_channel");
  expect(stable.getUpdateChannel()).toBe("stable");
  expect(() => stable.setUpdateChannel("other")).toThrow();
});
