/**
 * Compares two object keys in UTF-16 code unit order.
 * 두 객체 키를 UTF-16 코드 단위 순서로 비교한다.
 */
function compareEntryKeys(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function serializeCanonicalJsonText(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return serializeCanonicalValue(parsed);
    } catch {
      return JSON.stringify(value);
    }
  }
  return JSON.stringify(value);
}

function serializeCanonicalObject(value: object): string {
  const entries = Object.entries(value).sort((left, right) =>
    compareEntryKeys(left[0], right[0]),
  );
  const parts: string[] = [];
  for (const [key, entry] of entries) {
    parts.push(`${JSON.stringify(key)}:${serializeCanonicalValue(entry)}`);
  }
  return `{${parts.join(",")}}`;
}

/**
 * Serializes an untrusted relation row or nested JSON value into a canonical
 * key-sorted string for equality comparison.
 * 동등성 비교를 위해 신뢰할 수 없는 관계 행이나 중첩 JSON 값을 키가 정렬된
 * 정규 문자열로 직렬화한다.
 *
 * @param value - Value to serialize canonically. 정규 직렬화할 값.
 * @returns Canonical JSON string representation. 정규 JSON 문자열 표현.
 */
export function serializeCanonicalValue(value: unknown): string {
  if (value === undefined || value === null) return "null";
  if (typeof value === "string") return serializeCanonicalJsonText(value);
  if (Array.isArray(value)) {
    return `[${value.map((entry: unknown) => serializeCanonicalValue(entry)).join(",")}]`;
  }
  if (typeof value === "object") return serializeCanonicalObject(value);
  if (typeof value === "number" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  return "null";
}
