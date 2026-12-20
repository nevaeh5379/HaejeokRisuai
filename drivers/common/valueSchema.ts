import * as v from "valibot";

/** True when the value is a non-null, non-array object. */
export function isJsonObject(value: unknown): boolean {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** True when the value is a string. */
export function isString(value: unknown): boolean {
  return typeof value === "string";
}

/** Runtime array check that does not narrow the declared element types. */
export function isArrayValue(value: unknown): boolean {
  return Array.isArray(value);
}

/**
 * Identity schema bridging a runtime JSON value into the projection shape
 * the caller declared. The value is validated as an object at runtime; the
 * projected field types are the caller's declared contract.
 * 런타임 JSON 값은 객체로 검증된 뒤 호출자가 선언한 투영 형태 그대로 전달됩니다.
 */
export function jsonObjectSchema<TValue>(): v.GenericSchema<TValue> {
  return v.custom<TValue>(isJsonObject);
}

/**
 * Identity schema bridging a runtime key string into the key union the
 * caller declared. The value is validated as a string at runtime.
 * 런타임 키 문자열은 문자열로 검증된 뒤 호출자가 선언한 키 집합으로 전달됩니다.
 */
export function keySchema<TKey extends string>(): v.GenericSchema<TKey> {
  return v.custom<TKey>(isString);
}

/**
 * Identity schema bridging a decoded runtime value into the caller-declared
 * shape. Decoded attribute values may legitimately be `undefined` (absent
 * keys), so the schema accepts any value; the declared type is the caller's
 * contract. Mirrors the `compatibility.ts` identity-schema pattern.
 * 디코딩된 속성 값은 키가 없을 때 `undefined`일 수 있으므로 어떤 값도 허용하며,
 * 선언된 타입은 호출자의 계약입니다.
 */
export function decodedValueSchema<TValue>(): v.GenericSchema<TValue> {
  return v.custom<TValue>(() => true);
}