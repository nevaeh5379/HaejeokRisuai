import { z } from "zod";
import { loadTokenizer } from "./runtimeModules.ts";
import type { Tiktoken } from "@dqbd/tiktoken";
import { TOKENIZER_ENCODINGS } from "../../../../shared/protocol/compute.ts";
import type { TokenizerEncoding } from "../../../../shared/protocol/compute.ts";

const SUPPORTED_ENCODINGS = new Set(TOKENIZER_ENCODINGS);
const tokenizerEncodingSchema = z.enum(TOKENIZER_ENCODINGS);
const tokenizeTextsSchema = z.array(z.string()).max(4096);
const encoderCache = new Map<TokenizerEncoding, Tiktoken>();

/**
 * Validates the tokenizer encoding name using `tokenizerEncodingSchema`.
 * `tokenizerEncodingSchema`로 토크나이저 인코딩 이름을 검증한다.
 */
function requireTokenizerEncoding(value: unknown): TokenizerEncoding {
  const parsed = tokenizerEncodingSchema.safeParse(value);
  if (!parsed.success) {
    throw new TypeError(`Unsupported tokenizer encoding: ${String(value)}`);
  }
  return parsed.data;
}

async function getEncoder(encodingName: TokenizerEncoding): Promise<Tiktoken> {
  let encoder = encoderCache.get(encodingName);
  if (!encoder) {
    const { get_encoding } = await loadTokenizer();
    encoder = encoderCache.get(encodingName);
    if (!encoder) {
      encoder = get_encoding(encodingName);
      encoderCache.set(encodingName, encoder);
    }
  }
  return encoder;
}

/**
 * Validates batch inputs with Zod and counts tokens for each string.
 * Zod로 배치 입력을 검증하고 각 문자열의 토큰 수를 계산한다.
 */
async function countTokensBatch(
  texts?: unknown,
  encoding?: unknown,
): Promise<number[]> {
  const parsedTexts = tokenizeTextsSchema.safeParse(texts);
  if (!parsedTexts.success) {
    const issue = parsedTexts.error.issues[0];
    if (issue.code === "too_big") {
      throw new RangeError("A tokenize batch may contain at most 4096 texts");
    }
    if (issue.path.length > 0) {
      throw new TypeError("Every tokenize input must be a string");
    }
    throw new TypeError("texts must be an array");
  }

  let totalChars = 0;
  for (const text of parsedTexts.data) totalChars += text.length;
  if (totalChars > 32 * 1024 * 1024) {
    throw new RangeError("A tokenize batch may contain at most 32 MiB of text");
  }

  const encoder = await getEncoder(requireTokenizerEncoding(encoding));
  return parsedTexts.data.map((text) => encoder.encode(text).length);
}

function disposeEncoders(): void {
  for (const encoder of encoderCache.values()) {
    try {
      encoder.free();
    } catch {
      // Encoders are best-effort disposable; cleanup must not fail hard.
    }
  }

  encoderCache.clear();
}

export { SUPPORTED_ENCODINGS, countTokensBatch, disposeEncoders };