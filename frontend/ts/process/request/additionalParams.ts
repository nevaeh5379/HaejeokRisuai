import { isValidJsonText } from "../boundaries/request";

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

/**
 * Normalizes and validates a relaxed `json::` additional parameter string.
 * 완화된 `json::` 추가 매개변수 문자열을 정규화하고 검증함.
 *
 * @param rawValue - Raw parameter string after `json::`. `json::` 뒤의 원본 매개변수 문자열.
 * @returns Validated JSON text, or `null` when invalid. 검증된 JSON 텍스트, 유효하지 않으면 `null`.
 */
export function normalizeAdditionalParamJsonText(
  rawValue: string,
): string | null {
  const normalized = normalizeRelaxedJsonKeywords(rawValue);
  return isValidJsonText(normalized) ? normalized : null;
}


