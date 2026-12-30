import { z } from "zod";

export const cbsPrimitiveSchema = z.union([
  z.string(),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);
export type CbsPrimitive = z.infer<typeof cbsPrimitiveSchema>;

/**
 * Opaque user-authored CBS dictionary keyed by property name.
 * 속성 이름으로 키가 지정된 불투명 사용자 작성 CBS 사전.
 */
export type CbsDict = object;

/**
 * Read-only CBS array of opaque user-authored entries.
 * 불투명한 사용자 작성 항목으로 이루어진 읽기 전용 CBS 배열.
 */
export interface CbsArray extends Iterable<unknown> {
  readonly length: number;
  /**
   * Returns the entry at `index` as an opaque value.
   * `index` 위치의 항목을 불투명 값으로 반환함.
   */
  at(index: number): unknown;
  /**
   * Joins entries into a string using `separator`.
   * `separator`로 항목들을 이어 문자열로 만듦.
   */
  join(separator?: string): string;
}

const enMonthLongFormatter = new Intl.DateTimeFormat("en-US", {
  month: "long",
});
const enMonthShortFormatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
});
const enWeekdayLongFormatter = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
});
const enWeekdayShortFormatter = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
});

/**
 * Escapes braces and parentheses into RisuAI private-use placeholders so CBS does not re-parse them.
 * 중괄호와 괄호를 RisuAI 전용 플레이스홀더로 이스케이프해 CBS가 다시 파싱하지 않도록 함.
 *
 * @param text - Raw text to escape. 이스케이프할 원본 텍스트.
 * @returns Escaped string. 이스케이프된 문자열.
 */
export function risuEscape(text: string): string {
  return text.replace(/[{}()]/g, (f) => {
    switch (f) {
      case "{":
        return "\uE9B8";
      case "}":
        return "\uE9B9";
      case "(":
        return "\uE9BA";
      case ")":
        return "\uE9BB";
      default:
        return f;
    }
  });
}

/**
 * Deterministic 32-bit PRNG (sfc32) used by hash-based random CBS functions.
 * 해시 기반 난수 CBS 함수에서 사용하는 결정론적 32비트 의사난수 생성기(sfc32).
 *
 * @param a - First seed word. 첫 번째 시드 값.
 * @param b - Second seed word. 두 번째 시드 값.
 * @param c - Third seed word. 세 번째 시드 값.
 * @param d - Fourth seed word. 네 번째 시드 값.
 * @returns Function producing numbers in `[0, 1)`. `[0, 1)` 범위 숫자를 반환하는 함수.
 */
export function sfc32(
  a: number,
  b: number,
  c: number,
  d: number,
): () => number {
  const state = new Int32Array([a, b, c, d]);
  return function () {
    const t = Math.imul(state[0] + state[1] + state[3], 1);
    state[3] += 1;
    state[0] = state[1] ^ (state[1] >>> 9);
    state[1] = state[2] + (state[2] << 3);
    state[2] = (state[2] << 21) | (state[2] >>> 11);
    state[2] += t;
    return (t >>> 0) / 4294967296;
  };
}

/**
 * Produces a deterministic `[0, 1)` random number from a numeric seed and hash string.
 * 숫자 시드와 해시 문자열을 바탕으로 결정론적인 `[0, 1)` 난수를 생성함.
 *
 * @param cid - Numeric seed (e.g. message index). 숫자 시드(예: 메시지 인덱스).
 * @param word - Hash string salt. 솔트로 쓰는 해시 문자열.
 * @returns Deterministic number in `[0, 1)`. `[0, 1)` 범위의 결정론적 숫자.
 */
export function pickHashRand(cid: number, word: string): number {
  let hashAddress = 5515;
  const rand = (input: string): number => {
    for (let counter = 0; counter < input.length; counter++) {
      hashAddress =
        (hashAddress << 5) + hashAddress + input.charCodeAt(counter);
    }
    return hashAddress;
  };
  const randF = sfc32(rand(word), rand(word), rand(word), rand(word));
  const v = cid % 1000;
  for (let i = 0; i < v; i++) randF();

  return randF();
}

/**
 * Deep-clones a JSON-compatible or structured-cloneable value without browser globals.
 * 브라우저 전역 객체 없이 structuredClone 가능하거나 JSON 호환인 값을 깊은 복사함.
 *
 * @param data - Value to clone. 복사할 값.
 * @returns Deep-cloned value. 깊은 복사된 값.
 */
export function safeStructuredClone<T>(data: T): T {
  return structuredClone(data);
}

/**
 * Formats a date or timestamp (in milliseconds) according to CBS date/time tokens.
 * CBS 날짜·시간 토큰에 맞춰 현재 시각 또는 밀리초 타임스탬프를 문자열로 포맷함.
 *
 * @param main - Format pattern string (e.g. `"YYYY-MM-DD HH:mm:ss"`). 형식 패턴 문자열.
 * @param time - Optional timestamp in milliseconds; `0` uses current time. 선택적 밀리초 타임스탬프(`0`이면 현재 시각).
 * @returns Formatted date/time string. 포맷된 날짜·시간 문자열.
 */
export function dateTimeFormat(main: string, time = 0): string {
  const date = time === 0 ? new Date() : new Date(time);
  if (!main) return "";

  let pattern = main;
  if (pattern.startsWith(":")) pattern = pattern.substring(1);

  if (pattern.length > 300) return "";

  return pattern
    .replace(/YYYY/g, () => date.getFullYear().toString())
    .replace(/YY/g, () => date.getFullYear().toString().substring(2))
    .replace(/MMMM/g, () => enMonthLongFormatter.format(date))
    .replace(/MMM/g, () => enMonthShortFormatter.format(date))
    .replace(/MM/g, () => (date.getMonth() + 1).toString().padStart(2, "0"))
    .replace(/DDDD/g, () =>
      Math.floor(
        (date.getTime() - new Date(date.getFullYear(), 0, 0).getTime()) /
          (1000 * 60 * 60 * 24),
      ).toString(),
    )
    .replace(/DD/g, () => date.getDate().toString().padStart(2, "0"))
    .replace(/dddd/g, () => enWeekdayLongFormatter.format(date))
    .replace(/ddd/g, () => enWeekdayShortFormatter.format(date))
    .replace(/HH/g, () => date.getHours().toString().padStart(2, "0"))
    .replace(/hh/g, () =>
      (date.getHours() % 12 || 12).toString().padStart(2, "0"),
    )
    .replace(/mm/g, () => date.getMinutes().toString().padStart(2, "0"))
    .replace(/ss/g, () => date.getSeconds().toString().padStart(2, "0"))
    .replace(/X/g, () => Math.floor(date.getTime() / 1000).toString())
    .replace(/x/g, () => date.getTime().toString())
    .replace(/A/g, () => (date.getHours() >= 12 ? "PM" : "AM"));
}

/**
 * Returns the char code of the first non-whitespace character in `text`,
 * or `-1` if `text` is empty or whitespace-only.
 * `text`에서 공백이 아닌 첫 문자의 문자 코드를 반환하며, 비어 있거나 공백뿐이면 `-1`을 반환함.
 *
 * @param text - Input text. 입력 문자열.
 * @returns First non-whitespace char code or `-1`. 공백이 아닌 첫 문자 코드 또는 `-1`.
 */
function firstNonWhitespaceCode(text: string): number {
  const len = text.length;
  for (let i = 0; i < len; i++) {
    const code = text.charCodeAt(i);
    if (code > 32) return code;
    if (code !== 32 && code !== 9 && code !== 10 && code !== 13) return code;
  }
  return -1;
}

/**
 * Parses a JSON value string without throwing.
 * 예외를 발생시키지 않고 JSON 값 문자열을 파싱함.
 *
 * @param text - Raw JSON value text. 원본 JSON 값 텍스트.
 * @returns Parsed opaque value, or `null` when invalid. 파싱된 불투명 값, 유효하지 않으면 `null`.
 */
export function parseCbsValueText(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Wraps an opaque value as a read-only CBS array when it is a real array.
 * 값이 실제 배열이면 읽기 전용 CBS 배열로 감쌈.
 *
 * @param value - Value to inspect. 확인할 값.
 * @returns CBS array, or `null`. CBS 배열, 아니면 `null`.
 */
function toCbsArray(value: unknown): CbsArray | null {
  if (!Array.isArray(value)) return null;
  return Array.from(value, (item: unknown): unknown => item);
}

/**
 * Parses a JSON array string into opaque entries without throwing.
 * 예외를 발생시키지 않고 JSON 배열 문자열을 불투명 항목 배열로 파싱함.
 *
 * @param text - Raw JSON array text. 원본 JSON 배열 텍스트.
 * @returns Parsed CBS array, or `null` when invalid. 파싱된 CBS 배열, 유효하지 않으면 `null`.
 */
export function parseCbsArrayText(
  text: string,
): CbsArray | null {
  if (firstNonWhitespaceCode(text) !== 91 /* '[' */) return null;
  try {
    const raw: unknown = JSON.parse(text);
    return toCbsArray(raw);
  } catch {
    return null;
  }
}

/**
 * Parses a JSON object string into a CBS dictionary without throwing.
 * 예외를 발생시키지 않고 JSON 객체 문자열을 CBS 딕셔너리로 파싱함.
 *
 * @param text - Raw JSON object text. 원본 JSON 객체 텍스트.
 * @returns Parsed CBS dictionary, or `null` when invalid. 파싱된 CBS 딕셔너리, 유효하지 않으면 `null`.
 */
export function parseCbsDictText(text: string): CbsDict | null {
  if (firstNonWhitespaceCode(text) !== 123 /* '{' */) return null;
  try {
    const raw: unknown = JSON.parse(text);
    return raw !== null && typeof raw === "object" && !Array.isArray(raw)
      ? raw
      : null;
  } catch {
    return null;
  }
}

/**
 * Parsed CBS JSON container: either an opaque array or a dictionary.
 * 파싱된 CBS JSON 컨테이너: 불투명 배열 또는 딕셔너리.
 */
export type CbsContainer =
  | { readonly kind: "array"; readonly entries: CbsArray }
  | { readonly kind: "dict"; readonly entries: CbsDict };

/**
 * Parses a JSON array or object string into its opaque container form.
 * JSON 배열 또는 객체 문자열을 불투명 컨테이너 형태로 파싱함.
 *
 * @param text - Raw JSON container text. 원본 JSON 컨테이너 텍스트.
 * @returns Parsed container, or `null`. 파싱된 컨테이너, 실패 시 `null`.
 */
export function parseCbsContainerText(text: string): CbsContainer | null {
  const first = firstNonWhitespaceCode(text);
  if (first === 91 /* '[' */) {
    const entries = parseCbsArrayText(text);
    return entries === null ? null : { kind: "array", entries };
  }
  if (first === 123 /* '{' */) {
    const entries = parseCbsDictText(text);
    return entries === null ? null : { kind: "dict", entries };
  }
  return null;
}

/**
 * Parses a `§`-delimited or JSON array literal into opaque entries.
 * `§` 구분 또는 JSON 배열 문자열을 불투명 항목 배열로 파싱함.
 *
 * @param p1 - Raw list text. 원본 목록 텍스트.
 * @returns Parsed entries. 파싱된 항목 배열.
 */
export function parseArray(p1: string): CbsArray {
  const parsed = parseCbsArrayText(p1);
  if (parsed !== null) return parsed;

  return p1.split("§");
}

/**
 * Parses a JSON object string, returning an empty dictionary when invalid.
 * JSON 객체 문자열을 파싱하며 유효하지 않으면 빈 딕셔너리를 반환함.
 *
 * @param p1 - Raw object text. 원본 객체 텍스트.
 * @returns Parsed CBS dictionary. 파싱된 CBS 딕셔너리.
 */
export function parseDict(p1: string): CbsDict {
  const parsed = parseCbsDictText(p1);
  return parsed === null ? {} : parsed;
}

/**
 * Serializes values back into a CBS array literal, escaping `::`.
 * 값을 CBS 배열 리터럴로 직렬화하며 `::`를 이스케이프함.
 *
 * @param p1 - Values to serialize. 직렬화할 값들.
 * @returns JSON string. JSON 문자열.
 */
export function makeArray(p1: CbsArray): string {
  let needsEscape = false;
  for (const item of p1) {
    if (typeof item === "string" && item.includes("::")) {
      needsEscape = true;
      break;
    }
  }
  if (!needsEscape) return JSON.stringify(p1);

  const escaped = Array.from(p1, (item) =>
    typeof item === "string" && item.includes("::")
      ? item.replaceAll("::", "\\u003A\\u003A")
      : item,
  );
  return JSON.stringify(escaped);
}

const BASE64_CHARS =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

const BASE64_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < BASE64_CHARS.length; i++) {
    table[BASE64_CHARS.charCodeAt(i)] = i;
  }
  return table;
})();

/**
 * Encodes raw bytes into a standard Base64 string without relying on Node `Buffer` or DOM globals.
 * Node `Buffer`나 DOM 전역 객체에 의존하지 않고 원시 바이트를 표준 Base64 문자열로 인코딩함.
 *
 * @param bytes - Input byte array. 입력 바이트 배열.
 * @returns Base64-encoded string. Base64 인코딩 문자열.
 */
export function encodeBase64(bytes: Uint8Array): string {
  let out = "";
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < len;
    const has2 = i + 2 < len;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out +=
      BASE64_CHARS[(triple >>> 18) & 63] +
      BASE64_CHARS[(triple >>> 12) & 63] +
      (has1 ? BASE64_CHARS[(triple >>> 6) & 63] : "=") +
      (has2 ? BASE64_CHARS[triple & 63] : "=");
  }
  return out;
}

/**
 * Decodes the Base64 value of a single character code, supporting URL-safe variants.
 * URL-safe 변형을 포함해 단일 문자 코드의 Base64 값을 디코딩함.
 *
 * @param code - Character code from a Base64 string. Base64 문자열의 문자 코드.
 * @returns Decoded 6-bit value, or `-1` when invalid. 디코딩된 6비트 값, 유효하지 않으면 `-1`.
 */
function base64CharValue(code: number): number {
  if (code === 45 /* '-' */) return 62;
  if (code === 95 /* '_' */) return 63;
  if (code >= 128) return -1;
  return BASE64_LOOKUP[code];
}

/**
 * Decodes a standard or URL-safe Base64 string into raw bytes without relying on Node `Buffer` or DOM globals.
 * Node `Buffer`나 DOM 전역 객체에 의존하지 않고 표준 또는 URL-safe Base64 문자열을 원시 바이트로 디코딩함.
 *
 * @param base64 - Base64-encoded input string. Base64 인코딩 입력 문자열.
 * @returns Decoded byte array. 디코딩된 바이트 배열.
 */
export function decodeBase64(base64: string): Uint8Array {
  const out = new Uint8Array(Math.floor((base64.length * 3) / 4));
  let length = 0;
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < base64.length; i++) {
    const code = base64.charCodeAt(i);
    if (code === 61 /* '=' */) break;
    const val = base64CharValue(code);
    if (val === -1) continue;
    buffer = (buffer << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[length++] = (buffer >>> bits) & 0xff;
    }
  }
  return length === out.length ? out : out.slice(0, length);
}

