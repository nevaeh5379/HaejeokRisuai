import { type JsonObject } from "@risuai/protocol/json.ts";
import { parseJsonObject } from "@risuai/protocol/jsonValue.ts";
import { readStreamLines } from "./readStreamLines";

/**
 * Parses one newline-delimited JSON line into a JSON object, returning
 * `null` for blank or invalid lines.
 *
 * (KO) 줄 단위 JSON 한 줄을 JSON 객체로 파싱하며, 빈 줄이거나 유효하지
 * 않은 줄이면 `null`을 반환합니다.
 */
export function parseNdjsonEvent(line: string): JsonObject | null {
  if (!line.trim()) return null;
  try {
    const value: unknown = JSON.parse(line);
    return parseJsonObject(value);
  } catch {
    return null;
  }
}

/**
 * Iterates newline-delimited JSON events from a stream reader, skipping
 * blank and invalid lines. Errors thrown by the handler propagate.
 *
 * (KO) 스트림 리더에서 줄 단위 JSON 이벤트를 반복하며 빈 줄과 유효하지
 * 않은 줄은 건너뜁니다. 핸들러가 던진 에러는 그대로 전파됩니다.
 */
export async function forEachNdjsonEvent(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  onEvent: (event: JsonObject) => void,
): Promise<void> {
  for await (const line of readStreamLines(reader)) {
    const event = parseNdjsonEvent(line);
    if (event !== null) onEvent(event);
  }
}