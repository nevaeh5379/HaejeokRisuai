import { z } from "zod";
import type { JsonValue } from "@risuai/protocol/json.ts";

const jsonValueSchema = z.json();

const relaxedJsonKeywords = [
  ["True", "true"],
  ["False", "false"],
  ["None", "null"],
] as const;

function isRelaxedJsonBoundary(char: string | undefined) {
  return !char || !/[A-Za-z0-9_$]/.test(char);
}

function readQuotedSegment(
  value: string,
  start: number,
): { text: string; next: number } | null {
  const quote = value[start];
  if (quote !== '"' && quote !== "'") return null;

  let text = quote;
  let index = start + 1;
  while (index < value.length) {
    const char = value[index];
    text += char;
    if (char === "\\" && index + 1 < value.length) {
      text += value[index + 1];
      index += 2;
      continue;
    }
    if (char === quote) return { text, next: index + 1 };
    index++;
  }
  return { text, next: index };
}

function readRelaxedKeyword(
  value: string,
  index: number,
): { replacement: string; next: number } | null {
  for (const [keyword, replacement] of relaxedJsonKeywords) {
    if (
      value.startsWith(keyword, index) &&
      isRelaxedJsonBoundary(value[index - 1]) &&
      isRelaxedJsonBoundary(value[index + keyword.length])
    ) {
      return { replacement, next: index + keyword.length };
    }
  }
  return null;
}

function normalizeRelaxedJsonKeywords(value: string) {
  let normalized = "";
  let index = 0;

  while (index < value.length) {
    const quoted = readQuotedSegment(value, index);
    if (quoted) {
      normalized += quoted.text;
      index = quoted.next;
      continue;
    }

    const keyword = readRelaxedKeyword(value, index);
    if (keyword) {
      normalized += keyword.replacement;
      index = keyword.next;
      continue;
    }

    normalized += value[index];
    index++;
  }

  return normalized;
}

function tryParseJson(value: string): JsonValue | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return undefined;
  }
  const result = jsonValueSchema.safeParse(parsed);
  return result.success ? result.data : undefined;
}

export function parseAdditionalParamJsonValue(
  value: string,
): JsonValue | undefined {
  const direct = tryParseJson(value);
  if (direct !== undefined) return direct;

  const normalized = normalizeRelaxedJsonKeywords(value);
  if (normalized === value) return undefined;

  return tryParseJson(normalized);
}
