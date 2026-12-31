/**
 * Serializes a JSON value for dialects that store JSON as text.
 * JSON을 텍스트로 저장하는 방언을 위해 값을 직렬화한다.
 *
 * @param value - Value to serialize. 직렬화할 값.
 * @returns Serialized JSON text, or `null`. 직렬화된 JSON 텍스트 또는 `null`.
 */
export function encodeJsonValue(value: unknown): string | null {
  if (value === undefined || value === null) return "null";
  if (typeof value === "string") {
    try {
      JSON.parse(value);
      return value;
    } catch {
      return JSON.stringify(value);
    }
  }

  return JSON.stringify(value);
}
