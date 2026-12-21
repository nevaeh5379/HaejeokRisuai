/**
 * Parses the user-editable illustration setting.
 * 사용자가 편집하는 삽화 설정을 파싱한다.
 */
import { z } from "zod";
import type { IllustrationSettings } from "../../../../shared/protocol/src/illustration.ts";

const illustrationSettingsSchema = z.object({
  enabled: z.boolean().optional().catch(undefined),
  displayWidth: z.number().optional().catch(undefined),
  generationCount: z.number().optional().catch(undefined),
  tagRequestMode: z.enum(["sequential", "parallel"]).optional().catch(undefined),
  recentMessages: z.number().optional().catch(undefined),
  includeDescription: z.boolean().optional().catch(undefined),
  includePersona: z.boolean().optional().catch(undefined),
  includeLorebook: z.boolean().optional().catch(undefined),
  includeMemory: z.boolean().optional().catch(undefined),
  markerInstructions: z.string().optional().catch(undefined),
  tagInstructions: z.string().optional().catch(undefined),
  basePrompt: z.string().optional().catch(undefined),
  negativePrompt: z.string().optional().catch(undefined),
});

type ParsedIllustrationSettings = z.infer<typeof illustrationSettingsSchema>;

/** Parses scalar illustration setting fields. 삽화 설정의 스칼라 필드를 파싱한다. */
function parseScalarSettings(
  value: ParsedIllustrationSettings,
): Partial<IllustrationSettings> {
  const result: Partial<IllustrationSettings> = {};
  if (value.enabled !== undefined) result.enabled = value.enabled;
  if (value.displayWidth !== undefined) {
    result.displayWidth = value.displayWidth;
  }
  if (value.generationCount !== undefined) {
    result.generationCount = value.generationCount;
  }
  if (value.tagRequestMode !== undefined) {
    result.tagRequestMode = value.tagRequestMode;
  }
  if (value.recentMessages !== undefined) {
    result.recentMessages = value.recentMessages;
  }
  return result;
}

/** Parses boolean context toggle fields. 삽화 설정의 불리언 문맥 토글 필드를 파싱한다. */
function parseFlagSettings(
  value: ParsedIllustrationSettings,
): Partial<IllustrationSettings> {
  const result: Partial<IllustrationSettings> = {};
  if (value.includeDescription !== undefined) {
    result.includeDescription = value.includeDescription;
  }
  if (value.includePersona !== undefined) {
    result.includePersona = value.includePersona;
  }
  if (value.includeLorebook !== undefined) {
    result.includeLorebook = value.includeLorebook;
  }
  if (value.includeMemory !== undefined) {
    result.includeMemory = value.includeMemory;
  }
  return result;
}

/** Parses instruction and prompt fields. 삽화 설정의 지침 및 프롬프트 필드를 파싱한다. */
function parseInstructionSettings(
  value: ParsedIllustrationSettings,
): Partial<IllustrationSettings> {
  const result: Partial<IllustrationSettings> = {};
  if (value.markerInstructions !== undefined) {
    result.markerInstructions = value.markerInstructions;
  }
  if (value.tagInstructions !== undefined) {
    result.tagInstructions = value.tagInstructions;
  }
  if (value.basePrompt !== undefined) result.basePrompt = value.basePrompt;
  if (value.negativePrompt !== undefined) {
    result.negativePrompt = value.negativePrompt;
  }
  return result;
}

/**
 * Narrows a stored setting value to the illustration settings object.
 * Non-object values are treated as unset.
 * 저장된 설정 값을 삽화 설정 객체로 좁힌다. 객체가 아닌 값은 미설정으로 처리한다.
 *
 * @param value - Stored setting value. 저장된 설정 값.
 * @returns Settings object, or undefined when unset. 설정 객체, 미설정 시 undefined.
 */
export function parseIllustrationSettings(
  value: unknown,
): Partial<IllustrationSettings> | undefined {
  const parsed = illustrationSettingsSchema.safeParse(value);
  if (!parsed.success) return undefined;
  return {
    ...parseScalarSettings(parsed.data),
    ...parseFlagSettings(parsed.data),
    ...parseInstructionSettings(parsed.data),
  };
}