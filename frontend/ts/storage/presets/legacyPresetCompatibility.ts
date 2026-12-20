import type { JsonObject } from "@risuai/protocol/json.ts";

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
export function writeLegacyPresetFields(
  root: JsonObject,
): JsonObject {
  if (!root || typeof root !== "object" || Array.isArray(root)) return root;
  const result = { ...root };
  for (const [legacy, current] of Object.entries(legacyPresetKeys)) {
    if (current in result) {
      result[legacy] = result[current];
      delete result[current];
    }
  }

  return result;
}