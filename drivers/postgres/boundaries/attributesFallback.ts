import { z } from "zod";
import type { CharacterUpdate } from "../../../shared/protocol/domain/character.ts";
import type { ChatUpdate } from "../../../shared/protocol/domain/chat.ts";
import { decodeJsonValue } from "./jsonCodec.ts";

const groupCharactersSchema = z.array(z.string());
const groupTalksSchema = z.array(z.number());
const groupActiveSchema = z.array(z.boolean());

/** Normalized `chat.script_state` scalar map. 정규화된 `chat.script_state` 스칼라 맵. */
export type ScriptStateMap = Record<string, string | number | boolean | null>;

/** Group array payload collected while reading character fallback rows. 캐릭터 폴백 행 읽기 중 수집한 그룹 배열 페이로드. */
export type CharacterFallbackGroups = {
  characters?: string[];
  talks?: number[];
  active?: boolean[];
};

function setProperty<T extends object>(
  target: T,
  key: string,
  value: unknown,
): T {
  return { ...target, [key]: value };
}

function stripNulValue(value: unknown): unknown {
  if (typeof value === "string") {
    return value.replaceAll("\0", "");
  }
  if (Array.isArray(value)) {
    return Array.from(value, (item: unknown): unknown => stripNulValue(item));
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key.replaceAll("\0", ""),
        stripNulValue(item),
      ] as const),
    );
  }
  return value;
}

/**
 * Recursively strips NUL (`\0`) characters from strings, arrays, and plain object
 * keys and values for migration into PostgreSQL columns and relation tables.
 * PostgreSQL 컬럼과 관계 테이블 이관을 위해 문자열·배열·일반 객체의 키와 값에서 NUL(`\0`) 문자를 재귀적으로 제거한다.
 *
 * @param value - Decoded legacy attribute value. 디코딩된 레거시 속성 값.
 * @returns Sanitized value free of NUL characters. NUL 문자가 제거된 값.
 */
export function stripNul(value: unknown): unknown {
  return stripNulValue(value);
}

/** Decodes one legacy attribute value and strips NUL characters. 레거시 속성 값 하나를 디코딩하고 NUL 문자를 제거한다. */
function decodeFallbackAttr(value: unknown): unknown {
  return stripNul(decodeJsonValue(value));
}

/**
 * Serializes an unsupported legacy `scriptstate` entry so its data is preserved.
 * 레거시 `scriptstate`의 비지원 항목을 데이터 보존을 위해 직렬화한다.
 */
function stringifyLegacyValue(value: unknown): string {
  return JSON.stringify(value);
}

/**
 * Normalizes a legacy `scriptstate` entry to a `chat.script_state` scalar.
 * 레거시 `scriptstate` 항목을 `chat.script_state` 스칼라로 정규화한다.
 */
function normalizeLegacyScriptStateValue(
  value: unknown,
): string | number | boolean | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (
    typeof value === "string" ||
    typeof value === "boolean" ||
    value === null
  ) {
    return value;
  }
  return stringifyLegacyValue(value);
}

/**
 * Normalizes a legacy `scriptstate` object so every entry is a `chat.script_state`
 * scalar (`string | number | boolean | null`).
 * 레거시 `scriptstate` 객체를 `chat.script_state` 스칼라 타입으로 정규화한다.
 *
 * @param raw - Sanitized legacy scriptstate value. NUL이 제거된 레거시 scriptstate 값.
 * @returns Normalized scriptstate record, or `null` if input is not an object. 정규화된 객체, 입력이 객체가 아니면 `null`.
 */
function normalizeLegacyScriptState(raw: unknown): ScriptStateMap | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const normalized: ScriptStateMap = {};
  for (const [key, value] of Object.entries(raw)) {
    normalized[key] = normalizeLegacyScriptStateValue(value);
  }
  return normalized;
}

/** Collects one group array attribute into the group payload. 그룹 배열 속성 하나를 그룹 페이로드에 모은다. */
function collectGroupArray(
  groups: CharacterFallbackGroups,
  key: string,
  decoded: unknown,
): void {
  if (key === "characters") {
    groups.characters = groupCharactersSchema.parse(decoded);
  } else if (key === "characterTalks") {
    groups.talks = groupTalksSchema.parse(decoded);
  } else {
    groups.active = groupActiveSchema.parse(decoded);
  }
}

/**
 * Decodes one legacy chat fallback attribute and merges it into the candidate patch.
 * 레거시 채팅 폴백 속성 하나를 디코딩해 후보 패치에 병합한다.
 *
 * @param patch - Current chat update patch. 현재 채팅 업데이트 패치.
 * @param key - Attribute key. 속성 키.
 * @param rawValue - Stored attribute value. 저장된 속성 값.
 * @returns Updated chat patch. 갱신된 채팅 패치.
 */
export function applyChatFallbackAttribute(
  patch: ChatUpdate,
  key: string,
  rawValue: unknown,
): ChatUpdate {
  const decoded = decodeFallbackAttr(rawValue);
  if (decoded === undefined) return patch;
  if (key === "scriptstate") {
    const normalized = normalizeLegacyScriptState(decoded);
    if (normalized) patch.scriptstate = normalized;
    return patch;
  }
  return setProperty(patch, key, decoded);
}

/**
 * Decodes one legacy character fallback attribute and applies it to `patch` or `groups`.
 * 레거시 캐릭터 폴백 속성 하나를 디코딩해 `patch` 또는 `groups`에 반영한다.
 *
 * @param rawValue - Stored attribute value. 저장된 속성 값.
 * @param context - Patch, group collector, key, and classification flags. 패치, 그룹 수집기, 키 및 분류 플래그.
 * @returns Updated character patch. 갱신된 캐릭터 패치.
 */
export function applyCharacterFallbackAttribute(
  rawValue: unknown,
  context: {
    patch: CharacterUpdate;
    groups: CharacterFallbackGroups;
    key: string;
    isGroupKey: boolean;
    isCharacterKey: boolean;
  },
): CharacterUpdate {
  const decoded = decodeFallbackAttr(rawValue);
  if (decoded === undefined) return context.patch;
  if (context.isGroupKey) {
    collectGroupArray(context.groups, context.key, decoded);
    return context.patch;
  }
  if (context.isCharacterKey) {
    return setProperty(context.patch, context.key, decoded);
  }
  return context.patch;
}
