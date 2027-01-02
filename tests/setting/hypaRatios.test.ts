import { expect, test } from "vitest";
import { createHypaV3Preset, normalizeMemoryRatios } from "src/ts/process/memory/hypav3Preset";

test("normalizes invalid imported and selected ratios and leaves valid settings intact", () => {
  const invalid = { recentMemoryRatio: 0.8, similarMemoryRatio: 0.8 };
  const { settings } = createHypaV3Preset("Imported", invalid);
  expect(settings.recentMemoryRatio).toBe(0.8);
  expect(settings.similarMemoryRatio).toBeCloseTo(0.2);
  expect(normalizeMemoryRatios({ ...settings, ...invalid })).toEqual(settings);
  expect(normalizeMemoryRatios(settings)).toBe(settings);
});
