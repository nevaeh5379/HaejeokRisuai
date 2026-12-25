/**
 * Primitive JSON value.
 * 원시 JSON 값.
 *
 * @deprecated Use `unknown` when you do not read the value's shape, or a concrete domain type when you do.
 * 값의 구조를 읽지 않는다면 `unknown`을, 구조를 읽어야 한다면 구체적인 도메인 타입을 사용하세요.
 */
export type JsonPrimitive = null | boolean | number | string;

/**
 * Arbitrary JSON value.
 * 임의의 JSON 값.
 *
 * @deprecated Use `unknown` when you do not read the value's shape, or a concrete domain type parsed with Zod when you do. JSON value aliases are retained only for compatibility.
 * 값의 구조를 읽지 않는다면 `unknown`을, 구조를 읽어야 한다면 Zod로 파싱한 구체적인 도메인 타입을 사용하세요. JSON 값 별칭은 호환성을 위해서만 유지됩니다.
 */
export type JsonValue =
  | JsonPrimitive
  | JsonValue[]
  | { [key: string]: JsonValue };

/**
 * JSON object with JSON values as fields.
 * 필드 값이 JSON 값인 JSON 객체.
 *
 * @deprecated Use `unknown` when you do not read the value's shape, or a concrete domain type parsed with Zod when you do. JSON value aliases are retained only for compatibility.
 * 값의 구조를 읽지 않는다면 `unknown`을, 구조를 읽어야 한다면 Zod로 파싱한 구체적인 도메인 타입을 사용하세요. JSON 값 별칭은 호환성을 위해서만 유지됩니다.
 */
export type JsonObject = { [key: string]: JsonValue };

/**
 * JSON object whose fields may be `undefined`.
 * 필드 값이 `undefined`일 수 있는 JSON 객체.
 *
 * @deprecated Use `unknown` when you do not read the value's shape, or a concrete domain type parsed with Zod when you do. JSON value aliases are retained only for compatibility.
 * 값의 구조를 읽지 않는다면 `unknown`을, 구조를 읽어야 한다면 Zod로 파싱한 구체적인 도메인 타입을 사용하세요. JSON 값 별칭은 호환성을 위해서만 유지됩니다.
 */
export type JsonRecord = { [key: string]: JsonValue | undefined };

export type SqlBindValue =
  | string
  | number
  | boolean
  | bigint
  | Uint8Array
  | null;
