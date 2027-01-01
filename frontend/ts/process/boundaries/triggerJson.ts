/** Formats one JSON-encoded trigger value as a trigger variable string. JSON 인코딩된 트리거 값 하나를 트리거 변수 문자열로 포맷함. */
function formatEncodedJsonItem(encoded: string | undefined): string {
  if (encoded === undefined) return "null";
  const parsed: unknown = JSON.parse(encoded);
  if (parsed === undefined || parsed === null) return "null";
  if (typeof parsed === "string") return parsed;
  return encoded;
}

/** Encodes an opaque decoded JSON element into its canonical JSON text. 불투명 디코딩 JSON 요소를 표준 JSON 텍스트로 인코딩함. */
function encodeOpaqueItem(value: unknown): string {
  return JSON.stringify(value);
}

/**
 * Mutable array container for opaque user-authored JSON array trigger variables.
 * Stores each element as its JSON-encoded representation so nested user JSON
 * stays lossless without introducing disguised `JsonValue` catch-all types.
 * 불투명한 사용자 작성 JSON 배열 트리거 변수를 위한 가변 배열 컨테이너.
 * 각 항목을 JSON 인코딩 문자열로 보관해 위장 `JsonValue` 없이 중첩 JSON을 무손실 유지함.
 */
export class TriggerJsonArray {
  private readonly items: string[];

  constructor(encodedItems: string[]) {
    this.items = encodedItems;
  }

  get length(): number {
    return this.items.length;
  }

  /** Reads the element at `index` formatted as a trigger variable string. `index` 위치의 항목을 트리거 변수 문자열로 반환함. */
  atString(index: number): string {
    return formatEncodedJsonItem(this.items.at(index));
  }

  /** Replaces the element at `index` with a string value. `index` 위치의 항목을 문자열 값으로 교체함. */
  set(index: number, value: string): void {
    this.items[index] = JSON.stringify(value);
  }

  /** Appends a string value to the end of the array. 배열 끝에 문자열 값을 추가함. */
  push(value: string): void {
    this.items.push(JSON.stringify(value));
  }

  /** Removes and returns the last element formatted as a trigger variable string. 마지막 항목을 제거하고 트리거 변수 문자열로 반환함. */
  popString(): string {
    return formatEncodedJsonItem(this.items.pop());
  }

  /** Removes and returns the first element formatted as a trigger variable string. 첫 번째 항목을 제거하고 트리거 변수 문자열로 반환함. */
  shiftString(): string {
    return formatEncodedJsonItem(this.items.shift());
  }

  /** Prepends a string value to the start of the array. 배열 앞에 문자열 값을 추가함. */
  unshift(value: string): void {
    this.items.unshift(JSON.stringify(value));
  }

  /** Removes and/or inserts string items at `start`. `start` 위치에서 항목을 제거하거나 문자열 항목을 삽입함. */
  splice(start: number, deleteCount: number, ...values: string[]): void {
    this.items.splice(
      start,
      deleteCount,
      ...values.map((value) => JSON.stringify(value)),
    );
  }

  /** Returns a shallow copy of a sub-range as a new `TriggerJsonArray`. 부분 범위의 얕은 복사본을 새 `TriggerJsonArray`로 반환함. */
  slice(start?: number, end?: number): TriggerJsonArray {
    return new TriggerJsonArray(this.items.slice(start, end));
  }

  /** Finds the first index whose value strictly equals `value`. 값이 `value`와 엄격하게 일치하는 첫 인덱스를 찾음. */
  indexOf(value: string): number {
    return this.items.indexOf(JSON.stringify(value));
  }

  /** Joins array elements into a string separated by `separator`. 배열 항목들을 `separator`로 연결한 문자열을 반환함. */
  join(separator?: string): string {
    return this.items.map(formatEncodedJsonItem).join(separator);
  }

  /** Serializes the underlying JSON array to a JSON string. 내부 JSON 배열을 JSON 문자열로 직렬화함. */
  stringify(): string {
    return `[${this.items.join(",")}]`;
  }
}

/**
 * Mutable dictionary container for opaque user-authored JSON object trigger variables.
 * 불투명한 사용자 작성 JSON 객체 트리거 변수를 위한 가변 딕셔너리 컨테이너.
 */
export class TriggerJsonDict {
  private readonly entries = new Map<string, string>();

  constructor(source: object) {
    for (const [key, value] of Object.entries(source)) {
      this.entries.set(key, encodeOpaqueItem(value));
    }
  }

  /** Number of own entries stored in the dictionary. 딕셔너리에 저장된 자체 항목 수. */
  get size(): number {
    return this.entries.size;
  }

  /** Reads one entry formatted as a trigger variable string (`"null"` if absent). 항목 하나를 트리거 변수 문자열로 읽음(없으면 `"null"`). */
  getString(key: string): string {
    return formatEncodedJsonItem(this.entries.get(key));
  }

  /** Reports whether the dictionary contains `key`. 딕셔너리에 `key`가 있는지 반환함. */
  has(key: string): boolean {
    return this.entries.has(key);
  }

  /** Sets `key` to a string value and returns the serialized JSON object. `key`를 문자열 값으로 설정하고 직렬화된 JSON 객체를 반환함. */
  withEntryStringified(key: string, value: string): string {
    const copy = new Map(this.entries);
    copy.set(key, JSON.stringify(value));
    return serializeEncodedEntries(copy);
  }

  /** Removes `key` and returns the serialized JSON object. `key`를 제거하고 직렬화된 JSON 객체를 반환함. */
  withoutKeyStringified(key: string): string {
    const copy = new Map(this.entries);
    copy.delete(key);
    return serializeEncodedEntries(copy);
  }

  /** Returns the JSON-serialized list of keys. 키 목록의 JSON 직렬화 문자열을 반환함. */
  keysJson(): string {
    return JSON.stringify([...this.entries.keys()]);
  }

  /** Returns the JSON-serialized list of values. 값 목록의 JSON 직렬화 문자열을 반환함. */
  valuesJson(): string {
    return `[${[...this.entries.values()].join(",")}]`;
  }
}

/** Serializes a map of key to JSON-encoded value into a JSON object string. 키와 JSON 인코딩 값 맵을 JSON 객체 문자열로 직렬화함. */
function serializeEncodedEntries(entries: ReadonlyMap<string, string>): string {
  const parts: string[] = [];
  for (const [key, encodedValue] of entries) {
    parts.push(`${JSON.stringify(key)}:${encodedValue}`);
  }
  return `{${parts.join(",")}}`;
}

/**
 * Parses a JSON array string into a mutable {@link TriggerJsonArray}.
 * JSON 배열 문자열을 가변 {@link TriggerJsonArray}로 파싱함.
 *
 * @param text - Raw JSON text. 원시 JSON 텍스트.
 * @returns Parsed `TriggerJsonArray` or `null`. 파싱된 `TriggerJsonArray` 또는 `null`.
 */
export function parseJsonArrayText(text: string): TriggerJsonArray | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) return null;
    return new TriggerJsonArray(parsed.map((item) => encodeOpaqueItem(item)));
  } catch {
    return null;
  }
}

/**
 * Parses a JSON object string into a {@link TriggerJsonDict}.
 * JSON 객체 문자열을 {@link TriggerJsonDict}로 파싱함.
 *
 * @param text - Raw JSON text. 원시 JSON 텍스트.
 * @returns Parsed `TriggerJsonDict` or `null`. 파싱된 `TriggerJsonDict` 또는 `null`.
 */
export function parseJsonObjectText(text: string): TriggerJsonDict | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return new TriggerJsonDict(parsed);
  } catch {
    return null;
  }
}
