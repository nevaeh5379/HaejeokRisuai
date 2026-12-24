export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
export type JsonObject = { [key: string]: JsonValue };

function parseJsonArray<T>(value: readonly T[]): JsonValue[] | null {
  const len = value.length;
  const result = new Array<JsonValue>(len);
  for (let i = 0; i < len; i++) {
    const item: unknown = value[i];
    if (
      item === null ||
      typeof item === "string" ||
      typeof item === "boolean"
    ) {
      result[i] = item;
      continue;
    }
    if (typeof item === "number") {
      if (!Number.isFinite(item)) return null;
      result[i] = item;
      continue;
    }
    const parsed = parseJsonValue(item);
    if (parsed === null) return null;
    result[i] = parsed;
  }
  return result;
}

function parseJsonObjectValue(value: object): JsonObject | null {
  const result: JsonObject = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue;
    if (item === null) {
      result[key] = null;
      continue;
    }
    const parsed = parseJsonValue(item);
    if (parsed === null) return null;
    result[key] = parsed;
  }
  return result;
}

/**
 * Validates and normalizes an unknown value into a `JsonValue`, returning `null` if unsupported.
 * 알 수 없는 값을 검증·정규화해 `JsonValue`로 변환하며, 지원되지 않으면 `null`을 반환함.
 *
 * @param value - Unknown input value. 알 수 없는 입력 값.
 * @returns Normalized `JsonValue`, or `null` when invalid. 정규화된 `JsonValue`, 유효하지 않으면 `null`.
 */
export function parseJsonValue(value: unknown): JsonValue | null {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (Array.isArray(value)) return parseJsonArray(value);
  if (value && typeof value === "object") return parseJsonObjectValue(value);
  return null;
}

/**
 * Validates and normalizes an unknown value into a `JsonObject`, returning `null` if not a plain object.
 * 알 수 없는 값을 검증·정규화해 `JsonObject`로 변환하며, 객체가 아니면 `null`을 반환함.
 *
 * @param value - Unknown input value. 알 수 없는 입력 값.
 * @returns Normalized `JsonObject`, or `null` when invalid. 정규화된 `JsonObject`, 유효하지 않으면 `null`.
 */
export function parseJsonObject(value: unknown): JsonObject | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return parseJsonObjectValue(value);
}

/**
 * Returns the char code of the first non-whitespace character in `text`,
 * or `-1` if `text` is empty or whitespace-only.
 * `text`에서 공백이 아닌 첫 문자의 문자 코드를 반환하며, 비어 있거나 공백뿐이면 `-1`을 반환함.
 *
 * @param text - Input text. 입력 문자열.
 * @returns First non-whitespace char code or `-1`. 공백이 아닌 첫 문자 코드 또는 `-1`.
 */
function firstNonWhitespaceCode(text: string): number {
  const len = text.length;
  for (let i = 0; i < len; i++) {
    const code = text.charCodeAt(i);
    if (code > 32) return code;
    if (code !== 32 && code !== 9 && code !== 10 && code !== 13) return code;
  }
  return -1;
}

/**
 * Parses a JSON array string without throwing on malformed or non-array input.
 * 잘못된 JSON이나 배열이 아닌 입력에서도 예외를 발생시키지 않고 파싱함.
 *
 * @param text - Raw JSON array text. 원본 JSON 배열 텍스트.
 * @returns Parsed array, or `null` when input is not a valid JSON array. 파싱된 배열, 입력이 유효한 JSON 배열이 아니면 `null`.
 */
export function parseJsonArrayText(text: string): JsonValue[] | null {
  if (firstNonWhitespaceCode(text) !== 91 /* '[' */) return null;

  try {
    const raw: unknown = JSON.parse(text);
    if (!Array.isArray(raw)) return null;
    const parsed = parseJsonValue(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Parses a JSON object string without throwing on malformed or non-object input.
 * 잘못된 JSON이나 객체가 아닌 입력에서도 예외를 발생시키지 않고 파싱함.
 *
 * @param text - Raw JSON object text. 원본 JSON 객체 텍스트.
 * @returns Parsed object, or `null` when input is not a valid JSON object. 파싱된 객체, 입력이 유효한 JSON 객체가 아니면 `null`.
 */
export function parseJsonObjectText(text: string): JsonObject | null {
  if (firstNonWhitespaceCode(text) !== 123 /* '{' */) return null;

  try {
    const raw: unknown = JSON.parse(text);
    return parseJsonObject(raw);
  } catch {
    return null;
  }
}
