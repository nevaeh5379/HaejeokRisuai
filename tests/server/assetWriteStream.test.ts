// @vitest-environment node

import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { LocalFsStorage } from "../../backend/runtimes/node/storage/assets/assetLocalFsStorage.ts";

const key = Buffer.from("assets/truncated.png").toString("hex");

it("waits for pending file opens and closes before abort returns", async () => {
  const dir = await mkdtemp(join(tmpdir(), "risuai-abort-"));
  try {
    const writer = new LocalFsStorage(dir).createWriteStream(key);
    writer.stream.write(Buffer.from("abc"));
    await writer.abort();
    expect(writer.stream.closed).toBe(true);
    expect(await readdir(dir)).toEqual([]);
    await expect(writer.done()).rejects.toThrow("Asset write aborted");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("reports an early open failure through done even after cleanup", async () => {
  const dir = await mkdtemp(join(tmpdir(), "risuai-open-"));
  try {
    const writer = new LocalFsStorage(join(dir, "missing")).createWriteStream(key);
    writer.stream.end();
    await new Promise<void>((resolve) => writer.stream.once("close", resolve));
    await writer.abort();
    await expect(writer.done()).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
