// @vitest-environment node

import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { removeThumbCacheFiles } from "../../backend/runtimes/node/storage/assets/assetThumbnails.ts";
import { keyToHex } from "../../backend/runtimes/node/storage/assets/assetKeyPaths.ts";

const assetA = keyToHex("assets/img1");
const assetB = keyToHex("assets/img10.png");

async function seedThumbDir(dir: string, files: readonly string[]): Promise<void> {
  await Promise.all(files.map((file) => writeFile(join(dir, file), "thumb")));
}

it("keeps thumbnails of assets that merely share a hex prefix", async () => {
  const dir = await mkdtemp(join(tmpdir(), "risuai-thumb-prefix-"));
  const thumbA = `${assetA}_128x128.webp`;
  const thumbB = `${assetB}_128x128.webp`;
  try {
    await seedThumbDir(dir, [thumbA, thumbB, "unrelated.webp"]);
    await removeThumbCacheFiles(dir, [assetA]);
    expect(await readdir(dir)).toEqual(expect.arrayContaining([thumbB, "unrelated.webp"]));
    expect(await readdir(dir)).not.toContain(thumbA);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("ignores empty and malformed hex paths instead of wiping the cache", async () => {
  const dir = await mkdtemp(join(tmpdir(), "risuai-thumb-invalid-"));
  const files = [`${assetA}_128x128.webp`, `${assetB}_512x512.webp`, "unrelated.webp"];
  try {
    await seedThumbDir(dir, files);
    await removeThumbCacheFiles(dir, ["", "not-hex", "../escape", assetA.slice(0, -1)]);
    expect((await readdir(dir)).sort()).toEqual([...files].sort());
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("removes every cached size of the removed asset", async () => {
  const dir = await mkdtemp(join(tmpdir(), "risuai-thumb-sizes-"));
  const thumbsA = ["64x64", "128x128", "256x256", "512x512"].map(
    (size) => `${assetA}_${size}.webp`,
  );
  const thumbB = `${assetB}_128x128.webp`;
  try {
    await seedThumbDir(dir, [...thumbsA, thumbB]);
    await removeThumbCacheFiles(dir, [assetA]);
    expect(await readdir(dir)).toEqual([thumbB]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
