import assert from "node:assert/strict";
import test from "node:test";
import { nextStableTag } from "./stableTag.ts";

test("counts numeric stable releases within a Korean calendar month", () => {
  const tags = [
    "v26.12.9",
    "v26.12.10",
    "v26.12.11-rc1",
    "v2026.12.240",
    "b8500",
  ];
  assert.equal(
    nextStableTag(new Date("2026-12-31T14:59Z"), tags, []),
    "v26.12.11",
  );
  assert.equal(
    nextStableTag(new Date("2026-12-31T15:00Z"), tags, []),
    "v27.1.1",
  );
});

test("retries reuse the stable tag for the same commit even after rollover", () => {
  const tags = ["b8500", "v26.12.1"];
  assert.equal(nextStableTag(new Date("2027-01-01"), tags, tags), "v26.12.1");
});
