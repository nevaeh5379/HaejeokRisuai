import { z } from "zod";

/**
 * Removes top-level null and undefined entries from a legacy JSON object.
 * 레거시 JSON 객체에서 최상위 null 및 undefined 항목을 제거한다.
 *
 * @param value - Plain object parsed from legacy SQLite JSON. 레거시 SQLite JSON에서 파싱한 일반 객체.
 * @returns Shallow copy without nullish top-level keys. 널 계열 최상위 키가 제거된 얕은 복사본.
 */
export function stripNullishEntries(value: object): object {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry != null),
  );
}

/**
 * Wraps a schema so top-level nullish keys are stripped before validation.
 * 검증 전에 최상위 null·undefined 키를 제거하도록 스키마를 감싼다.
 *
 * @param schema - Inner object schema. 내부 객체 스키마.
 * @returns Preprocessed schema. 전처리된 스키마.
 */
export function withStrippedNullish<T extends z.ZodType>(schema: T) {
  return z.preprocess(
    (value) =>
      typeof value === "object" && value !== null && !Array.isArray(value)
        ? stripNullishEntries(value)
        : value,
    schema,
  );
}
