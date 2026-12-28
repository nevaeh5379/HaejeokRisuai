import { afterEach, expect, it, vi } from "vitest";
import { findUpdateTag } from "./updateRelease";

function release(tag_name: string, name = "latest.json") {
  return {
    tag_name,
    draft: false,
    prerelease: tag_name.startsWith("b"),
    assets: [{ name }],
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("ignores historical builds marked Latest until the first stable release", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(
        Response.json({ ...release("b8517"), prerelease: false }),
      )
      .mockResolvedValueOnce(Response.json(release("v26.12.1"))),
  );
  expect(await findUpdateTag("stable", "latest.json")).toBeNull();
  expect(await findUpdateTag("stable", "latest.json")).toBeNull();
  expect(await findUpdateTag("stable", "latest.json")).toBe("v26.12.1");
});

it("selects the highest published build with a manifest for this device", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        Response.json([
          { ...release("b8517"), prerelease: false },
          release("v26.12.1"),
          release("update-channels"),
          release("b8522"),
          release("b8523", "android-update.json"),
          { ...release("b8524"), draft: true },
        ]),
      ),
  );
  expect(await findUpdateTag("build", "latest.json")).toBe("b8522");
});

it("continues past a page without Android builds", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        Response.json([release("b9000")], {
          headers: { link: '<next>; rel="next"' },
        }),
      )
      .mockResolvedValueOnce(
        Response.json([release("b8999", "android-update.json")]),
      ),
  );
  expect(await findUpdateTag("build", "android-update.json")).toBe("b8999");
});

it("reports rate limiting instead of selecting another channel", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response(null, { status: 403 })),
  );
  await expect(findUpdateTag("stable", "latest.json")).rejects.toThrow("403");
});
