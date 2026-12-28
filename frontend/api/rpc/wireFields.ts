import { z } from "zod";

/** Zod schema for wire `[key, value]` entry pair arrays. */
export const wireEntriesSchema = z.array(z.tuple([z.unknown(), z.unknown()]));

const plainObjectSchema = z.looseObject({});

/**
 * Narrows an unknown runtime value to a non-null, non-array object using Zod.
 * Zod를 사용해 알 수 없는 런타임 값을 non-null·비배열 객체로 좁힙니다.
 *
 * @param value - Runtime value to narrow. 좁힐 런타임 값.
 * @returns The object when the value is a plain object, otherwise null. 일반 객체면 해당 객체, 아니면 null.
 */
export function asObject(value: unknown): object | null {
  const parsed = plainObjectSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Parses a wire `[key, value]` pair array with `wireEntriesSchema`.
 * `wireEntriesSchema`로 와이어 `[키, 값]` 쌍 배열을 파싱함.
 *
 * @param value - Runtime value to parse. 파싱할 런타임 값.
 * @returns Parsed entry pairs, or undefined. 파싱된 항목 쌍 또는 undefined.
 */
export function asEntries(value: unknown): [unknown, unknown][] | undefined {
  const parsed = wireEntriesSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
