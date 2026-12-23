import { loadTokenizer } from "./runtimeModules.ts";
import type { Tiktoken } from "@dqbd/tiktoken";
import { TOKENIZER_ENCODINGS } from "../../../../shared/protocol/compute.ts";
import type { TokenizerEncoding } from "../../../../shared/protocol/compute.ts";

const SUPPORTED_ENCODINGS = new Set(TOKENIZER_ENCODINGS);
const encoderCache = new Map<TokenizerEncoding, Tiktoken>();

function toTokenizerEncoding(value: unknown): TokenizerEncoding | null {
  if (typeof value !== "string") return null;
  return TOKENIZER_ENCODINGS.find((candidate) => candidate === value) ?? null;
}

function requireTokenizerEncoding(value: unknown): TokenizerEncoding {
  const encoding = toTokenizerEncoding(value);
  if (encoding === null) {
    throw new TypeError(`Unsupported tokenizer encoding: ${String(value)}`);
  }
  return encoding;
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

async function countTokensBatch(
  texts?: unknown,
  encoding?: unknown,
): Promise<number[]> {
  if (!Array.isArray(texts)) throw new TypeError("texts must be an array");

  if (texts.length > 4096) {
    throw new RangeError("A tokenize batch may contain at most 4096 texts");
  }

  const normalized: string[] = [];
  let totalChars = 0;
  for (const text of texts) {
    if (typeof text !== "string") {
      throw new TypeError("Every tokenize input must be a string");
    }
    totalChars += text.length;
    normalized.push(text);
  }
  if (totalChars > 32 * 1024 * 1024) {
    throw new RangeError("A tokenize batch may contain at most 32 MiB of text");
  }

  const encoder = await getEncoder(requireTokenizerEncoding(encoding));
  return normalized.map((text) => encoder.encode(text).length);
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