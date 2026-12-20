/**
 * Assertion-free parsing of the user-editable illustration setting.
 * 사용자가 편집하는 삽화 설정을 단언 없이 파싱하는 모듈입니다.
 */
import type { IllustrationSettings } from "../../../../shared/protocol/src/illustration.ts";
import { objectProperty } from "../../../../shared/protocol/objectProperty.ts";

/**
 * Reads one boolean stored setting field without an assertion.
 * 단언 없이 불리언 저장 설정 필드 하나를 읽는 함수.
 *
 * @param value - Raw stored value. 원시 저장 값.
 * @returns The boolean, or undefined. 불리언 값 또는 undefined.
 */
function parseBooleanSetting(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

/**
 * Reads one numeric stored setting field without an assertion.
 * 단언 없이 숫자 저장 설정 필드 하나를 읽는 함수.
 *
 * @param value - Raw stored value. 원시 저장 값.
 * @returns The number, or undefined. 숫자 값 또는 undefined.
 */
function parseNumberSetting(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

/**
 * Reads one string stored setting field without an assertion.
 * 단언 없이 문자열 저장 설정 필드 하나를 읽는 함수.
 *
 * @param value - Raw stored value. 원시 저장 값.
 * @returns The string, or undefined. 문자열 값 또는 undefined.
 */
function parseStringSetting(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * Reads the tag-request mode stored setting field without an assertion.
 * 단언 없이 태그 요청 모드 저장 설정 필드를 읽는 함수.
 *
 * @param value - Raw stored value. 원시 저장 값.
 * @returns The mode, or undefined. 모드 값 또는 undefined.
 */
function parseTagRequestModeSetting(
  value: unknown,
): IllustrationSettings["tagRequestMode"] | undefined {
  return value === "sequential" || value === "parallel" ? value : undefined;
}

/**
 * Parses the scalar illustration settings fields.
 * 삽화 설정의 스칼라 필드를 파싱하는 함수.
 *
 * @param value - Stored setting object. 저장된 설정 객체.
 * @returns Parsed scalar fields. 파싱된 스칼라 필드.
 */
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

/**
 * Parses the boolean context toggles of the illustration settings.
 * 삽화 설정의 불리언 문맥 토글을 파싱하는 함수.
 *
 * @param value - Stored setting object. 저장된 설정 객체.
 * @returns Parsed toggle fields. 파싱된 토글 필드.
 */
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

/**
 * Parses the instruction and prompt fields of the illustration settings.
 * 삽화 설정의 지침·프롬프트 필드를 파싱하는 함수.
 *
 * @param value - Stored setting object. 저장된 설정 객체.
 * @returns Parsed instruction fields. 파싱된 지침 필드.
 */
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
 *
 * The setting is user-editable JSON, so anything that is not an object is
 * treated as unset and the defaults apply.
 * 저장된 설정 값을 삽화 설정 객체로 좁힙니다. 사용자가 편집하는 JSON이므로, 객체가
 * 아니면 미설정으로 보고 기본값을 사용합니다.
 *
 * @param value - Stored setting value. 저장된 설정 값입니다.
 * @returns The settings object, or undefined when unset. 설정 객체이거나, 미설정이면 undefined입니다.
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