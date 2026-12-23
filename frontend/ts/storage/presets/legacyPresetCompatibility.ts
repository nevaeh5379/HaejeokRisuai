import type { JsonObject } from "@risuai/protocol/json.ts";
import { z } from "zod";

const shallowObjectSchema = z.record(z.string(), z.unknown());

/** Aliases belong only to aggregate backups and their external API format. */
const legacyPresetKeys = {
  NAIsettings: "NAISettings",
  presetRegex: "regex",
  reasoningEffort: "reasonEffort",
} as const;

export function readLegacyPresetFields(root: JsonObject): void {
  for (const [legacy, current] of Object.entries(legacyPresetKeys)) {
    if (root[current] == null && root[legacy] != null) {
      root[current] = root[legacy];
    }
    delete root[legacy];
  }
}

/** Shallow copy: large aggregate character/asset data is never duplicated. */
export function writeLegacyPresetFields(root: JsonObject): JsonObject;
/**
 * Shallow-copies a runtime value and moves current preset keys to their legacy
 * aliases, returning non-object inputs unchanged.
 * 현재 프리셋 키를 레거시 별칭으로 옮기며 런타임 값을 얕게 복사하고,
 * 객체가 아닌 입력은 그대로 반환함.
 */
export function writeLegacyPresetFields(root: unknown): unknown;
export function writeLegacyPresetFields(root: unknown): unknown {
  const parsed = shallowObjectSchema.safeParse(root);
  if (!parsed.success) return root;
  const entries: [string, unknown][] = Object.entries(parsed.data);
  for (const [legacy, current] of Object.entries(legacyPresetKeys)) {
    const currentIndex = entries.findIndex(([key]) => key === current);
    if (currentIndex < 0) continue;
    const value = entries[currentIndex][1];
    entries.splice(currentIndex, 1);
    const legacyIndex = entries.findIndex(([key]) => key === legacy);
    if (legacyIndex >= 0) entries[legacyIndex] = [legacy, value];
    else entries.push([legacy, value]);
  }
  return Object.fromEntries(entries);
}