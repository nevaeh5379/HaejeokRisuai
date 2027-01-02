import type { z } from "zod";
import { parseJsonText } from "./jsonBody";
import { readStreamLines } from "./readStreamLines";

/**
 * Parses one newline-delimited JSON line with the given schema, returning
 * `null` for blank lines or lines that are not valid JSON. Schema mismatches
 * throw a validation error.
 *
 * 줄 단위 JSON 한 줄을 주어진 스키마로 파싱하며, 빈 줄이거나 유효하지
 * 않은 JSON이면 `null`을 반환함. 스키마 불일치는 검증 에러를 던짐.
 */
export function parseNdjsonEvent<T>(
  line: string,
  schema: z.ZodType<T>,
): T | null {
  if (!line.trim()) return null;
  const value = parseJsonText(line);
  if (value === null) return null;
  return schema.parse(value);
}

/**
 * Iterates newline-delimited JSON events from a stream reader, parsing each
 * line with the given schema. Blank and non-JSON lines are skipped; schema
 * mismatches and errors thrown by the handler propagate.
 *
 * 스트림 리더에서 줄 단위 JSON 이벤트를 반복하며 각 줄을 주어진 스키마로
 * 파싱함. 빈 줄과 JSON이 아닌 줄은 건너뛰고, 스키마 불일치와 핸들러가
 * 던진 에러는 그대로 전파함.
 */
export async function forEachNdjsonEvent<T>(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  schema: z.ZodType<T>,
  onEvent: (event: T) => void,
): Promise<void> {
  for await (const line of readStreamLines(reader)) {
    const event = parseNdjsonEvent(line, schema);
    if (event !== null) onEvent(event);
  }
}
