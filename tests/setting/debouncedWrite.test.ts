import { expect, test, vi } from "vitest";
import { createDebouncedWrite } from "src/ts/setting/debouncedWrite";

test("merges fields per target and drains pending timers exactly once", async () => {
  vi.useFakeTimers();
  try {
    type Patch = { name?: string; note?: string };
    const calls: Array<[string, Patch]> = [];
    const save = createDebouncedWrite<Patch>(
      (patch, id) => {
        calls.push([id, patch]);
        return Promise.resolve();
      },
      (previous, next) => ({ ...previous, ...next }),
    );
    save.schedule({ name: "old" }, "a");
    save.schedule({ name: "other" }, "b");
    await vi.advanceTimersByTimeAsync(250);
    save.schedule({ name: "new" }, "a");
    save.schedule({ note: "kept" }, "a");
    await vi.advanceTimersByTimeAsync(250);
    expect(calls).toEqual([["b", { name: "other" }]]);
    expect(save.pending).toBe(true);
    await save.flush();
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toEqual([
      ["b", { name: "other" }],
      ["a", { name: "new", note: "kept" }],
    ]);
    expect(save.pending).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

test("serializes overlapping saves and recovers after rejection", async () => {
  const calls: number[] = [];
  const save = createDebouncedWrite<number>((value) => {
    calls.push(value);
    return value === 1 ? Promise.reject(new Error("write failed")) : Promise.resolve();
  });
  save.schedule(1);
  const first = save.flush();
  save.schedule(2);
  const second = save.flush();
  await Promise.resolve();
  expect(calls).toEqual([1]);
  await expect(first).rejects.toThrow("write failed");
  await second;
  expect(calls).toEqual([1, 2]);
  expect(save.pending).toBe(false);
});
