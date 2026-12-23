import { parseJsonValue } from "../../../../../shared/protocol/jsonValue.ts";
import type { JsonValue } from "../../../../../shared/protocol/json.ts";
import type { HypaAction } from "./types.ts";

/** Validates tokenizer counts returned by the client. 클라이언트가 반환한 토크나이저 카운트를 검증하는 함수. */
function validateCounts(value: unknown, expected: number): number[] {
  const parsed = parseJsonValue(value);
  if (
    parsed === null ||
    !Array.isArray(parsed) ||
    parsed.length !== expected
  ) {
    throw new TypeError("Tokenizer action returned invalid counts");
  }
  const counts: number[] = [];
  for (const item of parsed) {
    if (
      typeof item !== "number" ||
      !Number.isFinite(item) ||
      item < 0
    ) {
      throw new TypeError("Tokenizer action returned invalid counts");
    }
    counts.push(item);
  }
  return counts;
}

/** Yields a tokenize action and validates the reply. 토크나이저 동작을 내보내고 응답을 검증하는 제너레이터. */
export async function* tokenize(
  messages: JsonValue[],
): AsyncGenerator<HypaAction, number[], unknown> {
  await Promise.resolve();
  const result = yield { type: "tokenize", messages };
  return validateCounts(result, messages.length);
}

/** Yields a tokenize-texts action and validates the reply. 텍스트 토크나이저 동작을 내보내고 응답을 검증하는 제너레이터. */
export async function* tokenizeTexts(
  texts: string[],
): AsyncGenerator<HypaAction, number[], unknown> {
  await Promise.resolve();
  const result = yield { type: "tokenize-texts", texts };
  return validateCounts(result, texts.length);
}