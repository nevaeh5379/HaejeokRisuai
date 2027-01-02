import type { botPreset } from "@risuai/protocol/domain/database.ts";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import { naiSettingsSchema } from "@risuai/protocol/domain/presetSchema.ts";
import { z } from "zod";
import { parseDefinedWithSchema } from "../../boundaries/storage";

/** Aliases belong only to aggregate backups and their external API format. */
const legacyPresetAliases = [
  { legacy: "NAIsettings", current: "NAISettings" },
  { legacy: "presetRegex", current: "regex" },
  { legacy: "reasoningEffort", current: "reasonEffort" },
] as const;

const customScriptAliasSchema = z.strictObject({
  comment: z.string(),
  in: z.string(),
  out: z.string(),
  type: z.string(),
  flag: z.string().optional(),
  ableFlag: z.boolean().optional(),
});

const legacyPresetFieldsSchema = z.strictObject({
  NAIsettings: naiSettingsSchema.optional(),
  NAISettings: naiSettingsSchema.optional(),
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

/**
 * Shallow-copies an object and moves current preset keys to their legacy
 * aliases, returning objects without preset keys unchanged.
 * 현재 프리셋 키를 레거시 별칭으로 옮기며 객체를 얕게 복사하고,
 * 프리셋 키가 없는 객체는 그대로 반환함.
 *
 * @param root - Object whose preset alias keys should be rewritten. 프리셋 별칭 키를 변환할 객체.
 * @returns Original object when unchanged, or a shallow copy with legacy keys. 변경이 없으면 원본 객체, 아니면 레거시 키로 변환된 얕은 복사본.
 */
export function writeLegacyPresetFields(root: object): object {
  const hasCurrentAlias = legacyPresetAliases.some(({ current }) =>
    Object.hasOwn(root, current),
  );
  if (!hasCurrentAlias) return root;
  const next = new Map(Object.entries(root));
  for (const { legacy, current } of legacyPresetAliases) {
    if (!next.has(current)) continue;
    let value: PresetFields["NAISettings"] | PresetFields["regex"] | PresetFields["reasonEffort"] | undefined;
    if (current === "NAISettings") {
      value = parseDefinedWithSchema(legacyPresetFieldsSchema.shape.NAISettings, next.get(current));
    } else if (current === "regex") {
      value = parseDefinedWithSchema(legacyPresetFieldsSchema.shape.regex, next.get(current));
    } else {
      value = parseDefinedWithSchema(legacyPresetFieldsSchema.shape.reasonEffort, next.get(current));
    }
    next.delete(current);
    next.set(legacy, value);
  }
  return Object.fromEntries(next);
}
