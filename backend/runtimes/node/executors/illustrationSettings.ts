/**
 * Parses the user-editable illustration setting.
 * 사용자가 편집하는 삽화 설정을 파싱한다.
 */
import type { IllustrationSettings } from "../../../../shared/protocol/src/illustration.ts";
import { objectProperty } from "../../../../shared/protocol/objectProperty.ts";

/** Reads a boolean setting field. 불리언 설정 필드를 읽는다. */
function parseBooleanSetting(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

/** Reads a numeric setting field. 숫자 설정 필드를 읽는다. */
function parseNumberSetting(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

/** Reads a string setting field. 문자열 설정 필드를 읽는다. */
function parseStringSetting(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** Reads the tag-request mode setting field. 태그 요청 모드 설정 필드를 읽는다. */
function parseTagRequestModeSetting(
  value: unknown,
): IllustrationSettings["tagRequestMode"] | undefined {
  return value === "sequential" || value === "parallel" ? value : undefined;
}

/** Parses scalar illustration setting fields. 삽화 설정의 스칼라 필드를 파싱한다. */
function parseScalarSettings(
  value: object,
): Partial<IllustrationSettings> {
  const result: Partial<IllustrationSettings> = {};
  const enabled = parseBooleanSetting(objectProperty(value, "enabled"));
  if (enabled !== undefined) result.enabled = enabled;
  const displayWidth = parseNumberSetting(
    objectProperty(value, "displayWidth"),
  );
  if (displayWidth !== undefined) result.displayWidth = displayWidth;
  const generationCount = parseNumberSetting(
    objectProperty(value, "generationCount"),
  );
  if (generationCount !== undefined) result.generationCount = generationCount;
  const tagRequestMode = parseTagRequestModeSetting(
    objectProperty(value, "tagRequestMode"),
  );
  if (tagRequestMode !== undefined) result.tagRequestMode = tagRequestMode;
  const recentMessages = parseNumberSetting(
    objectProperty(value, "recentMessages"),
  );
  if (recentMessages !== undefined) result.recentMessages = recentMessages;
  return result;
}

/** Parses boolean context toggle fields. 삽화 설정의 불리언 문맥 토글 필드를 파싱한다. */
function parseFlagSettings(value: object): Partial<IllustrationSettings> {
  const result: Partial<IllustrationSettings> = {};
  const includeDescription = parseBooleanSetting(
    objectProperty(value, "includeDescription"),
  );
  if (includeDescription !== undefined) {
    result.includeDescription = includeDescription;
  }
  const includePersona = parseBooleanSetting(
    objectProperty(value, "includePersona"),
  );
  if (includePersona !== undefined) result.includePersona = includePersona;
  const includeLorebook = parseBooleanSetting(
    objectProperty(value, "includeLorebook"),
  );
  if (includeLorebook !== undefined) result.includeLorebook = includeLorebook;
  const includeMemory = parseBooleanSetting(
    objectProperty(value, "includeMemory"),
  );
  if (includeMemory !== undefined) result.includeMemory = includeMemory;
  return result;
}

/** Parses instruction and prompt fields. 삽화 설정의 지침 및 프롬프트 필드를 파싱한다. */
function parseInstructionSettings(
  value: object,
): Partial<IllustrationSettings> {
  const result: Partial<IllustrationSettings> = {};
  const markerInstructions = parseStringSetting(
    objectProperty(value, "markerInstructions"),
  );
  if (markerInstructions !== undefined) {
    result.markerInstructions = markerInstructions;
  }
  const tagInstructions = parseStringSetting(
    objectProperty(value, "tagInstructions"),
  );
  if (tagInstructions !== undefined) {
    result.tagInstructions = tagInstructions;
  }
  const basePrompt = parseStringSetting(objectProperty(value, "basePrompt"));
  if (basePrompt !== undefined) result.basePrompt = basePrompt;
  const negativePrompt = parseStringSetting(
    objectProperty(value, "negativePrompt"),
  );
  if (negativePrompt !== undefined) result.negativePrompt = negativePrompt;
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
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  return {
    ...parseScalarSettings(value),
    ...parseFlagSettings(value),
    ...parseInstructionSettings(value),
  };
}