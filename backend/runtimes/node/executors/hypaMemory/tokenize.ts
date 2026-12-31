import {
  hypaTokenCountsSchema,
  type HypaAction,
  type HypaActionReply,
  type HypaTokenizerMessage,
} from "./types.ts";

/** Validates tokenizer counts returned by the client. 클라이언트가 반환한 토크나이저 카운트를 검증하는 함수. */
function validateCounts(
  value: HypaActionReply | undefined,
  expected: number,
): number[] {
  const parsed = hypaTokenCountsSchema.safeParse(value);
  if (!parsed.success || parsed.data.length !== expected) {
    throw new TypeError("Tokenizer action returned invalid counts");
  }
  return parsed.data;
}

/** Yields a tokenize action and validates the reply. 토크나이저 동작을 내보내고 응답을 검증하는 제너레이터. */
export async function* tokenize(
  messages: HypaTokenizerMessage[],
): AsyncGenerator<HypaAction, number[], HypaActionReply | undefined> {
  await Promise.resolve();
  const result = yield { type: "tokenize", messages };
  return validateCounts(result, messages.length);
}

/** Yields a tokenize-texts action and validates the reply. 텍스트 토크나이저 동작을 내보내고 응답을 검증하는 제너레이터. */
export async function* tokenizeTexts(
  texts: string[],
): AsyncGenerator<HypaAction, number[], HypaActionReply | undefined> {
  await Promise.resolve();
  const result = yield { type: "tokenize-texts", texts };
  return validateCounts(result, texts.length);
}
