import type { botPreset } from "@risuai/protocol/domain/database.ts";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import { z } from "zod";

/** Aliases belong only to aggregate backups and their external API format. */
const legacyPresetAliases = [
  { legacy: "NAIsettings", current: "NAISettings" },
  { legacy: "presetRegex", current: "regex" },
  { legacy: "reasoningEffort", current: "reasonEffort" },
] as const;

const naiSettingsAliasSchema = z.strictObject({
  topK: z.number(),
  topP: z.number(),
  topA: z.number(),
  tailFreeSampling: z.number(),
  repetitionPenalty: z.number(),
  repetitionPenaltyRange: z.number(),
  repetitionPenaltySlope: z.number(),
  repostitionPenaltyPresence: z.number(),
  seperator: z.string(),
  frequencyPenalty: z.number(),
  presencePenalty: z.number(),
  typicalp: z.number(),
  starter: z.string(),
  mirostat_lr: z.number().optional(),
  mirostat_tau: z.number().optional(),
  cfg_scale: z.number().optional(),
});

const customScriptAliasSchema = z.strictObject({
  comment: z.string(),
  in: z.string(),
  out: z.string(),
  type: z.string(),
  flag: z.string().optional(),
  ableFlag: z.boolean().optional(),
});

const legacyPresetFieldsSchema = z.strictObject({
  NAIsettings: naiSettingsAliasSchema.optional(),
  NAISettings: naiSettingsAliasSchema.optional(),
  presetRegex: z.array(customScriptAliasSchema).optional(),
  regex: z.array(customScriptAliasSchema).optional(),
  reasoningEffort: z.number().optional(),
  reasonEffort: z.number().optional(),
}) satisfies z.ZodType<
  Pick<Partial<PresetFields>, "NAISettings" | "regex" | "reasonEffort"> &
    Pick<botPreset, "NAISettings" | "regex" | "reasonEffort"> & {
      NAIsettings?: PresetFields["NAISettings"];
      presetRegex?: PresetFields["regex"];
      reasoningEffort?: PresetFields["reasonEffort"];
    }
>;

export type LegacyPresetFields = z.infer<typeof legacyPresetFieldsSchema>;

/**
 * Validates one preset alias field value against its concrete schema when defined.
 * 정의되어 있는 경우 프리셋 별칭 필드 값 하나를 구체적 스키마로 검증함.
 */
function parseLegacyPresetAliasValue(
  key: "NAISettings" | "regex" | "reasonEffort",
  value: unknown,
):
  | PresetFields["NAISettings"]
  | PresetFields["regex"]
  | PresetFields["reasonEffort"]
  | undefined {
  if (value === undefined) return undefined;
  return legacyPresetFieldsSchema.shape[key].parse(value);
}

/**
 * Moves legacy backup preset aliases to their current `PresetFields` keys in place.
 * 레거시 백업 프리셋 별칭을 현재 `PresetFields` 키로 제자리에서 옮김.
 */
export function readLegacyPresetFields(root: LegacyPresetFields): void {
  if (root.NAISettings == null && root.NAIsettings != null) {
    root.NAISettings = root.NAIsettings;
  }
  delete root.NAIsettings;
  if (root.regex == null && root.presetRegex != null) {
    root.regex = root.presetRegex;
  }
  delete root.presetRegex;
  if (root.reasonEffort == null && root.reasoningEffort != null) {
    root.reasonEffort = root.reasoningEffort;
  }
  delete root.reasoningEffort;
}

/** Shallow copy: large aggregate character/asset data is never duplicated. */
export function writeLegacyPresetFields(
  root: LegacyPresetFields,
): LegacyPresetFields;
/**
 * Shallow-copies a runtime value and moves current preset keys to their legacy
 * aliases, returning non-object inputs or objects without preset keys unchanged.
 * 현재 프리셋 키를 레거시 별칭으로 옮기며 런타임 값을 얕게 복사하고,
 * 객체가 아닌 입력이나 프리셋 키가 없는 객체는 그대로 반환함.
 */
export function writeLegacyPresetFields(root: unknown): unknown;
export function writeLegacyPresetFields(root: unknown): unknown {
  if (root === null || typeof root !== "object" || Array.isArray(root)) {
    return root;
  }
  const hasCurrentAlias = legacyPresetAliases.some(({ current }) =>
    Object.hasOwn(root, current),
  );
  if (!hasCurrentAlias) return root;
  const entries: Array<[string, unknown]> = Object.entries(root);
  for (const { legacy, current } of legacyPresetAliases) {
    const currentIndex = entries.findIndex(([key]) => key === current);
    if (currentIndex < 0) continue;
    const value = parseLegacyPresetAliasValue(
      current,
      entries[currentIndex][1],
    );
    entries.splice(currentIndex, 1);
    const legacyIndex = entries.findIndex(([key]) => key === legacy);
    if (legacyIndex >= 0) entries[legacyIndex] = [legacy, value];
    else entries.push([legacy, value]);
  }
  return Object.fromEntries(entries);
}
