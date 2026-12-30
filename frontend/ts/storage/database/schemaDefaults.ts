import { z } from "zod";

/**
 * Creates a string schema defaulting to `value` when omitted.
 * 생략 시 `value`를 기본값으로 사용하는 문자열 스키마를 생성함.
 *
 * @param value - Default string value. 기본 문자열 값.
 * @returns Zod default string schema. 기본값이 적용된 문자열 스키마.
 */
export function defaultString(value = "") {
  return z.string().default(value);
}

/**
 * Creates a number schema defaulting to `value` when omitted.
 * 생략 시 `value`를 기본값으로 사용하는 숫자 스키마를 생성함.
 *
 * @param value - Default numeric value. 기본 숫자 값.
 * @returns Zod default number schema. 기본값이 적용된 숫자 스키마.
 */
export function defaultNumber(value: number) {
  return z.number().default(value);
}

/**
 * Creates a boolean schema defaulting to `value` when omitted.
 * 생략 시 `value`를 기본값으로 사용하는 불리언 스키마를 생성함.
 *
 * @param value - Default boolean value. 기본 불리언 값.
 * @returns Zod default boolean schema. 기본값이 적용된 불리언 스키마.
 */
export function defaultBoolean(value: boolean) {
  return z.boolean().default(value);
}

/**
 * Creates a literal picklist schema defaulting to `value` when omitted.
 * 생략 시 `value`를 기본값으로 사용하는 리터럴 선택 목록 스키마를 생성함.
 *
 * @param options - Allowed literal options. 허용된 리터럴 옵션 목록.
 * @param value - Default literal option. 기본 리터럴 옵션.
 * @returns Zod default literal schema. 기본값이 적용된 리터럴 스키마.
 */
export function defaultPicklist<
  const TOptions extends readonly [
    string | number | bigint,
    ...(string | number | bigint)[],
  ],
>(options: TOptions, value: TOptions[number]) {
  return z.literal(options).default(value);
}

/**
 * Creates an array schema defaulting to an empty array when omitted.
 * 생략 시 빈 배열을 기본값으로 사용하는 배열 스키마를 생성함.
 *
 * @param item - Element schema. 요소 스키마.
 * @returns Zod default array schema. 기본값이 적용된 배열 스키마.
 */
export function defaultArray<T extends z.ZodType>(item: T) {
  return z.array(item).default(() => []);
}

/**
 * Creates a string array schema defaulting to an empty array when omitted.
 * 생략 시 빈 배열을 기본값으로 사용하는 문자열 배열 스키마를 생성함.
 *
 * @returns Zod default string array schema. 기본값이 적용된 문자열 배열 스키마.
 */
export function defaultStringArray() {
  return defaultArray(z.string());
}

/**
 * Creates a nested object schema defaulting to its parsed empty-object defaults.
 * 생략 시 빈 객체 파싱 기본값을 사용하는 중첩 객체 스키마를 생성함.
 *
 * @param schema - Nested object Zod schema. 중첩 객체 Zod 스키마.
 * @returns Zod schema with default empty-object parse. 빈 객체 기본값이 적용된 스키마.
 */
export function defaultObject<T extends z.ZodType>(schema: T) {
  return schema.default(() => schema.parse({}));
}
