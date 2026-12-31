import { z } from "zod";

const displayMultiModalSchema = z.strictObject({
  type: z.enum(["image", "video", "audio", "signature"]),
  base64: z.string(),
  height: z.number().optional(),
  width: z.number().optional(),
});

const displayChatContentPartSchema = z.object({
  type: z.string().optional(),
  text: z.string().optional(),
});

/**
 * Schema for one chat request entry inspected or mutated by trigger IO effects.
 * 트리거 IO 이펙트가 조회·수정하는 채팅 요청 항목의 스키마.
 */
export const displayChatEntrySchema = z.object({
  role: z.string().optional(),
  content: z
    .union([z.string(), z.array(displayChatContentPartSchema)])
    .optional(),
  memo: z.string().optional(),
  name: z.string().optional(),
  removable: z.boolean().optional(),
  attr: z.array(z.string()).optional(),
  multimodals: z.array(displayMultiModalSchema).optional(),
  thoughts: z.array(z.string()).optional(),
  cachePoint: z.boolean().optional(),
});
export type DisplayChatEntry = z.infer<typeof displayChatEntrySchema>;

/**
 * Value stored inside user-authored trigger JSON arrays and dictionaries.
 * 사용자 작성 트리거 JSON 배열 및 딕셔너리 내부에 저장되는 값.
 */
export type TriggerJsonItem =
  | string
  | number
  | boolean
  | null
  | TriggerJsonItem[]
  | { [key: string]: TriggerJsonItem };

const triggerJsonItemSchema: z.ZodType<TriggerJsonItem> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(triggerJsonItemSchema),
    z.record(z.string(), triggerJsonItemSchema),
  ]),
);

const triggerJsonArraySchema = z.array(triggerJsonItemSchema);
const triggerJsonDictSchema = z.record(z.string(), triggerJsonItemSchema);

function formatJsonItem(value: TriggerJsonItem | undefined): string {
  if (value === undefined || value === null) return "null";
  if (typeof value === "string") return value;
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

/**
 * Mutable array container for opaque user-authored JSON array trigger variables.
 * 불투명한 사용자 작성 JSON 배열 트리거 변수를 위한 가변 배열 컨테이너.
 */
export class TriggerJsonArray {
  private readonly items: TriggerJsonItem[];

  constructor(items: TriggerJsonItem[]) {
    this.items = items;
  }

  get length(): number {
    return this.items.length;
  }

  /**
   * Reads the element at `index` formatted as a trigger variable string.
   * `index` 위치의 항목을 트리거 변수 문자열로 반환한다.
   *
   * @param index - Zero-based element index. 0 기반 항목 인덱스.
   * @returns Formatted element string or `"null"`. 포맷된 문자열 또는 `"null"`.
   */
  atString(index: number): string {
    return formatJsonItem(this.items.at(index));
  }

  /**
   * Replaces the element at `index` with a string value.
   * `index` 위치의 항목을 문자열 값으로 교체한다.
   *
   * @param index - Zero-based element index. 0 기반 항목 인덱스.
   * @param value - String value to store. 저장할 문자열 값.
   */
  set(index: number, value: string): void {
    this.items[index] = value;
  }

  /**
   * Appends a string value to the end of the array.
   * 배열 끝에 문자열 값을 추가한다.
   *
   * @param value - String value to append. 추가할 문자열 값.
   */
  push(value: string): void {
    this.items.push(value);
  }

  /**
   * Removes and returns the last element formatted as a trigger variable string.
   * 마지막 항목을 제거하고 트리거 변수 문자열로 반환한다.
   *
   * @returns Formatted element string or `"null"`. 포맷된 문자열 또는 `"null"`.
   */
  popString(): string {
    return formatJsonItem(this.items.pop());
  }

  /**
   * Removes and returns the first element formatted as a trigger variable string.
   * 첫 번째 항목을 제거하고 트리거 변수 문자열로 반환한다.
   *
   * @returns Formatted element string or `"null"`. 포맷된 문자열 또는 `"null"`.
   */
  shiftString(): string {
    return formatJsonItem(this.items.shift());
  }

  /**
   * Prepends a string value to the start of the array.
   * 배열 앞에 문자열 값을 추가한다.
   *
   * @param value - String value to prepend. 추가할 문자열 값.
   */
  unshift(value: string): void {
    this.items.unshift(value);
  }

  /**
   * Removes and/or inserts string items at `start`.
   * `start` 위치에서 항목을 제거하거나 문자열 항목을 삽입한다.
   *
   * @param start - Start index. 시작 인덱스.
   * @param deleteCount - Number of items to remove. 제거할 항목 수.
   * @param values - String items to insert. 삽입할 문자열 항목.
   */
  splice(start: number, deleteCount: number, ...values: string[]): void {
    this.items.splice(start, deleteCount, ...values);
  }

  /**
   * Returns a shallow copy of a sub-range as a new `TriggerJsonArray`.
   * 부분 범위의 얕은 복사본을 새 `TriggerJsonArray`로 반환한다.
   *
   * @param start - Optional start index. 선택적 시작 인덱스.
   * @param end - Optional end index. 선택적 끝 인덱스.
   * @returns Sliced array wrapper. 잘라낸 배열 래퍼.
   */
  slice(start?: number, end?: number): TriggerJsonArray {
    return new TriggerJsonArray(this.items.slice(start, end));
  }

  /**
   * Finds the first index whose value strictly equals `value`.
   * 값이 `value`와 엄격하게 일치하는 첫 인덱스를 찾는다.
   *
   * @param value - Target string to search for. 검색할 문자열.
   * @returns Matching index or `-1`. 일치 인덱스 또는 `-1`.
   */
  indexOf(value: string): number {
    return this.items.indexOf(value);
  }

  /**
   * Joins array elements into a string separated by `separator`.
   * 배열 항목들을 `separator`로 연결한 문자열을 반환한다.
   *
   * @param separator - Optional delimiter. 선택적 구분자.
   * @returns Joined string. 연결된 문자열.
   */
  join(separator?: string): string {
    return this.items.join(separator);
  }

  /**
   * Serializes the underlying JSON array to a JSON string.
   * 내부 JSON 배열을 JSON 문자열로 직렬화한다.
   *
   * @returns Serialized JSON array string. 직렬화된 JSON 배열 문자열.
   */
  stringify(): string {
    return JSON.stringify(this.items);
  }
}

type JsonParseResult =
  | { ok: true; value: unknown }
  | { ok: false };

function parseJsonRaw(text: string): JsonParseResult {
  try {
    const value: unknown = JSON.parse(text);
    return { ok: true, value };
  } catch {
    return { ok: false };
  }
}

/**
 * Parses a JSON text and returns its length when it is an array or string.
 * JSON 텍스트를 파싱하여 배열 또는 문자열일 때 길이를 반환한다.
 *
 * @param text - Raw JSON text. 원시 JSON 텍스트.
 * @returns Array/string length, or `0` otherwise. 배열/문자열 길이 또는 `0`.
 */
export function parseJsonLengthText(text: string): number {
  const parsed = parseJsonRaw(text);
  if (!parsed.ok) return 0;
  if (Array.isArray(parsed.value) || typeof parsed.value === "string") {
    return parsed.value.length;
  }
  return 0;
}

/**
 * Parses a JSON array string into a mutable `TriggerJsonArray`.
 * JSON 배열 문자열을 가변 `TriggerJsonArray`로 파싱한다.
 *
 * @param text - Raw JSON text. 원시 JSON 텍스트.
 * @returns Parsed `TriggerJsonArray` or `null`. 파싱된 `TriggerJsonArray` 또는 `null`.
 */
export function parseJsonArrayText(text: string): TriggerJsonArray | null {
  const parsed = parseJsonRaw(text);
  if (!parsed.ok) return null;
  const arr = triggerJsonArraySchema.safeParse(parsed.value);
  return arr.success ? new TriggerJsonArray(arr.data) : null;
}

/**
 * Parses a JSON object string for trigger dictionary operations.
 * 트리거 딕셔너리 연산을 위해 JSON 객체 문자열을 파싱한다.
 *
 * @param text - Raw JSON text. 원시 JSON 텍스트.
 * @returns Parsed plain object or `null`. 파싱된 객체 또는 `null`.
 */
export function parseJsonObjectText(
  text: string,
): Record<string, TriggerJsonItem> | null {
  const parsed = parseJsonRaw(text);
  if (!parsed.ok) return null;
  const dict = triggerJsonDictSchema.safeParse(parsed.value);
  return dict.success ? dict.data : null;
}

/**
 * Parses a serialized display chat array for trigger request-state effects.
 * 트리거 요청 상태 이펙트를 위해 직렬화된 표시 채팅 배열을 파싱한다.
 *
 * @param text - Raw JSON text. 원시 JSON 텍스트.
 * @returns Parsed `DisplayChatEntry[]` or `null`. 파싱된 `DisplayChatEntry[]` 또는 `null`.
 */
export function parseJsonChatArrayText(
  text: string,
): DisplayChatEntry[] | null {
  const parsed = parseJsonRaw(text);
  if (!parsed.ok) return null;
  const arr = z.array(displayChatEntrySchema).safeParse(parsed.value);
  return arr.success ? arr.data : null;
}

/**
 * Parses a JSON array or string and tests whether it includes `needle`.
 * JSON 배열 또는 문자열을 파싱하여 `needle` 포함 여부를 검사한다.
 *
 * @param text - Raw JSON text. 원시 JSON 텍스트.
 * @param needle - Substring or array item to search for. 검색할 문자열 또는 항목.
 * @returns Inclusion result, or `null` when not an array/string. 포함 여부 또는 `null`.
 */
export function parseJsonIncludesText(
  text: string,
  needle: string,
): boolean | null {
  const parsed = parseJsonRaw(text);
  if (!parsed.ok) return null;
  if (Array.isArray(parsed.value)) return parsed.value.includes(needle);
  if (typeof parsed.value === "string") return parsed.value.includes(needle);
  return null;
}

export function getArrayItem<T>(
  items: readonly T[],
  index: number,
): T | undefined {
  return items[index];
}

export function getRecordItem<T>(
  record: Record<string, T>,
  key: string,
): T | undefined {
  return record[key];
}

/**
 * Reads an own property from a trigger JSON dictionary as a string (`"null"` if absent).
 * 트리거 JSON 딕셔너리의 자체 속성을 문자열로 읽는다(없으면 `"null"`).
 *
 * @param record - Parsed JSON dictionary object. 파싱된 JSON 딕셔너리 객체.
 * @param key - Property key to read. 읽을 속성 키.
 * @returns Stringified property value or `"null"`. 문자열화된 값 또는 `"null"`.
 */
export function readJsonDictEntry(
  record: Record<string, TriggerJsonItem>,
  key: string,
): string {
  if (!Object.hasOwn(record, key)) return "null";
  return String(record[key]);
}

export function getStringItem(
  value: string,
  index: number,
): string | undefined {
  return value[index];
}
