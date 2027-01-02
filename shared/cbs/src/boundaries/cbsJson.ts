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

/**
 * Parsed CBS JSON container: either an opaque array or a dictionary.
 * 파싱된 CBS JSON 컨테이너: 불투명 배열 또는 딕셔너리.
 */
export type CbsContainer =
  | { readonly kind: "array"; readonly entries: CbsArray }
  | { readonly kind: "dict"; readonly entries: CbsDict };

const BLOCKED_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const ARRAY_INDEX_PATTERN = /^(0|[1-9]\d*)$/;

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
export function parseCbsArrayText(text: string): CbsArray | null {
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
 * Serializes one CBS entry to string form, returning `"null"` for nullish entries when requested.
 * CBS 항목 하나를 문자열로 직렬화함.
 *
 * @param entry - Opaque CBS entry. 불투명 CBS 항목.
 * @returns String representation. 문자열 표현.
 */
export function stringifyCbsEntry(entry: unknown): string {
  return typeof entry === "string" ? entry : JSON.stringify(entry);
}

/**
 * Reads a CBS dictionary entry and formats it as a string (`"null"` if absent).
 * CBS 딕셔너리 항목을 읽어 문자열로 포맷함(없으면 `"null"`).
 *
 * @param dict - Parsed CBS dictionary. 파싱된 CBS 딕셔너리.
 * @param key - Entry key to look up. 조회할 항목 키.
 * @returns Formatted element string. 포맷된 원소 문자열.
 */
export function readCbsDictElementText(dict: CbsDict, key: string): string {
  const entry = Object.entries(dict).find(([entryKey]) => entryKey === key);
  const raw: unknown = entry?.[1];
  return stringifyCbsEntry(raw ?? "null");
}

function selectCbsChild(container: CbsContainer, key: string): unknown {
  if (BLOCKED_KEYS.has(key)) return null;
  if (container.kind === "array") {
    const entries = container.entries;
    if (key === "length") return entries.length;
    if (!ARRAY_INDEX_PATTERN.test(key)) return null;
    const index = Number(key);
    return index < entries.length ? entries.at(index) : null;
  }
  const dict: CbsDict = container.entries;
  const entry = Object.entries(dict).find(([entryKey]) => entryKey === key);
  return entry ? (entry[1] ?? null) : null;
}

/**
 * Traverses a nested JSON structure by key/index path and formats the leaf value.
 * 키/인덱스 경로로 중첩 JSON 구조를 탐색해 리프 값을 문자열로 포맷함.
 *
 * @param root - Root JSON text. 루트 JSON 텍스트.
 * @param path - Sequence of property names or array indices. 속성 이름 또는 배열 인덱스 목록.
 * @returns Formatted element string, or `"null"` when traversal fails. 포맷된 원소 문자열, 탐색 실패 시 `"null"`.
 */
export function readCbsElementPathText(
  root: string,
  path: readonly string[],
): string {
  let current: unknown = root;
  for (const arg of path) {
    const parsed = parseCbsContainerText(stringifyCbsEntry(current));
    if (parsed === null) return "null";

    const next = selectCbsChild(parsed, arg);
    if (!next) return "null";
    current = next;
  }
  return stringifyCbsEntry(current);
}
