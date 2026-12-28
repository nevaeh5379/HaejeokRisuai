import { z } from "zod";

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
