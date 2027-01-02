/**
 * Compares two array values element by element.
 * 두 배열 값을 요소별로 비교함.
 *
 * @param a - First value. 첫 번째 값.
 * @param b - Second value. 두 번째 값.
 * @returns `true` when both are arrays of the same length with deep-equal
 * elements. 길이가 같고 요소가 깊이 같으면 `true`.
 */
function deepEqualArrays(a: unknown, b: unknown): boolean {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (!deepEqual(a[i], b[i])) return false;
  }
  return true;
}

/**
 * Compares two typed array views byte by byte.
 * 두 타이프드 배열 뷰를 바이트 단위로 비교함.
 *
 * @param a - First value. 첫 번째 값.
 * @param b - Second value. 두 번째 값.
 * @returns `true` when both are views with identical bytes. 둘 다 뷰이고
 * 바이트가 동일하면 `true`.
 */
function deepEqualViews(a: unknown, b: unknown): boolean {
  if (!ArrayBuffer.isView(a) || !ArrayBuffer.isView(b)) return false;
  if (a.byteLength !== b.byteLength) return false;
  const viewA = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const viewB = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 0; i < viewA.length; i++) {
    if (viewA[i] !== viewB[i]) return false;
  }
  return true;
}

/**
 * Compares two plain records, treating missing keys and keys set to
 * `undefined` as equivalent.
 * 두 일반 레코드를 비교하며, 키가 누락된 경우와 `undefined`인 경우를
 * 동일하게 취급함.
 *
 * @param a - First record. 첫 번째 레코드.
 * @param b - Second record. 두 번째 레코드.
 * @returns `true` when the records are structurally equal. 구조적으로 같으면
 * `true`.
 */
function deepEqualRecords(a: object, b: object): boolean {
  const entriesA = Object.entries(a);
  const entriesB = Object.entries(b);
  for (const [key, valueA] of entriesA) {
    const match = entriesB.find(([entryKey]) => entryKey === key);
    if (!deepEqual(valueA, match ? match[1] : undefined)) return false;
  }
  const keysA = new Set(entriesA.map(([key]) => key));
  for (const [key, valueB] of entriesB) {
    if (!keysA.has(key) && valueB !== undefined) return false;
  }
  return true;
}

/**
 * Performs structural deep equality comparison for plugin legacy collection sync.
 * 플러그인 레거시 컬렉션 동기화를 위한 구조적 깊은 동등성 비교를 수행함.
 *
 * @param a - First value. 첫 번째 값.
 * @param b - Second value. 두 번째 값.
 * @returns `true` when both values are deeply equal. 두 값이 깊이 같으면 `true`.
 */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (
    typeof a !== "object" ||
    typeof b !== "object" ||
    a === null ||
    b === null
  ) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) return deepEqualArrays(a, b);
  if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) {
    return deepEqualViews(a, b);
  }
  return deepEqualRecords(a, b);
}

/**
 * Serializes a dynamic plugin database entry value by key for custom storage.
 * 사용자 정의 저장소를 위해 키로 동적 플러그인 데이터베이스 항목 값을 직렬화함.
 *
 * @param value - Record-like plugin database payload. 레코드 형태의 플러그인 데이터베이스 페이로드.
 * @param key - Database key to serialize. 직렬화할 데이터베이스 키.
 * @returns String value to persist, or `undefined` when absent/unset. 저장할 문자열 값, 없거나 미설정이면 `undefined`.
 */
export function serializeRecordEntry(
  value: object,
  key: string,
): string | undefined {
  for (const [entryKey, rawEntryValue] of Object.entries(value)) {
    if (entryKey !== key) continue;
    const entryValue: unknown = rawEntryValue;
    if (entryValue === undefined) return undefined;
    return typeof entryValue === "string"
      ? entryValue
      : JSON.stringify(entryValue);
  }
  return undefined;
}

/**
 * Serializes a plugin storage value to a string, returning `undefined` when unset.
 * 플러그인 저장소 값을 문자열로 직렬화하며 미설정이면 `undefined`를 반환함.
 *
 * @param value - Value provided by a plugin. 플러그인이 제공한 값.
 * @returns Serialized string, or `undefined` to delete the entry. 직렬화된 문자열, 항목 삭제 시 `undefined`.
 */
export function serializeStorageValue(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  return typeof value === "string" ? value : JSON.stringify(value);
}
