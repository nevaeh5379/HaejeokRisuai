export type SettingControlValue = string | number | boolean | null | undefined;

const BLOCKED_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const ARRAY_INDEX_PATTERN = /^(0|[1-9]\d*)$/;

/**
 * Logs a rejected settings save without losing non-Error rejection payloads.
 * Error가 아닌 거부 페이로드도 잃지 않고 설정 저장 실패를 로그로 남김.
 *
 * @param error - Rejected error value from a settings write promise. 설정 쓰기 Promise의 거부 값.
 */
export function reportSettingsSaveFailure(error: unknown): void {
  console.error("Settings save failed", error);
}

/**
 * Reads an own enumerable property from an object without prototype traversal.
 * 프로토타입 탐색 없이 객체의 고유 열거 가능 속성을 읽음.
 *
 * @param target - Object to read from. 읽을 객체.
 * @param key - Own property key. 고유 속성 키.
 * @returns Property value, or `undefined` if absent. 속성 값 또는 없으면 `undefined`.
 */
function readOwnProperty(target: object, key: string): unknown {
  if (!Object.hasOwn(target, key)) return undefined;
  for (const [entryKey, entryValue] of Object.entries(target)) {
    if (entryKey === key) return entryValue;
  }
  return undefined;
}

/**
 * Reads a single dynamic property from a runtime object or array while blocking
 * prototype-polluting keys.
 * 프로토타입 오염 키를 차단하며 런타임 객체 또는 배열에서 단일 동적 속성을 읽음.
 *
 * @param target - Object or array to inspect. 검사할 객체 또는 배열.
 * @param key - Property name or array index. 속성 이름 또는 배열 인덱스.
 * @returns Property value, or `undefined` when missing or blocked. 속성 값, 없거나 차단되면 `undefined`.
 */
function readSafeProperty(target: unknown, key: string): unknown {
  if (BLOCKED_KEYS.has(key)) return undefined;
  if (typeof target !== "object" || target === null) return undefined;
  if (Array.isArray(target)) {
    if (key === "length") return target.length;
    if (!ARRAY_INDEX_PATTERN.test(key)) return undefined;
    const item: unknown = target[Number(key)];
    return item;
  }
  return readOwnProperty(target, key);
}

/**
 * Narrows a dynamic leaf value to the scalar control domain used by setting widgets.
 * 동적 리프 값을 설정 위젯이 사용하는 스칼라 컨트롤 도메인으로 좁힘.
 *
 * @param value - Dynamic value read from a setting path. 설정 경로에서 읽은 동적 값.
 * @returns Control scalar value, or `undefined` when non-scalar. 컨트롤 스칼라 값, 스칼라가 아니면 `undefined`.
 */
function toSettingControlValue(value: unknown): SettingControlValue {
  if (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  return undefined;
}

/**
 * Reads a root setting or preset value for a runtime key string.
 * 런타임 키 문자열에 대해 루트 설정 또는 프리셋 값을 읽음.
 *
 * @param db - Partial settings snapshot object. 부분 설정 스냅샷 객체.
 * @param preset - Active preset snapshot object. 활성 프리셋 스냅샷 객체.
 * @param key - Runtime root key name. 런타임 루트 키 이름.
 * @param presetKeys - Keys sourced from the preset store. 프리셋 저장소에서 읽는 키 목록.
 * @returns Raw root setting value. 원시 루트 설정 값.
 */
function readRawRootValue(
  db: object,
  preset: object,
  key: string,
  presetKeys: readonly string[],
): unknown {
  if (presetKeys.includes(key)) return readSafeProperty(preset, key);
  return readSafeProperty(db, key);
}

/**
 * Reads a scalar setting control value from a root key.
 * 루트 키에서 스칼라 설정 컨트롤 값을 읽음.
 *
 * @param db - Partial settings snapshot object. 부분 설정 스냅샷 객체.
 * @param preset - Active preset snapshot object. 활성 프리셋 스냅샷 객체.
 * @param key - Runtime root key name. 런타임 루트 키 이름.
 * @param presetKeys - Keys sourced from the preset store. 프리셋 저장소에서 읽는 키 목록.
 * @returns Scalar control value, or `undefined` when missing or non-scalar. 스칼라 컨트롤 값 또는 `undefined`.
 */
export function readSettingRootControlValue(
  db: object,
  preset: object,
  key: string,
  presetKeys: readonly string[],
): SettingControlValue {
  return toSettingControlValue(readRawRootValue(db, preset, key, presetKeys));
}

/**
 * Reads a scalar setting control value by traversing a dotted `bindPath`.
 * 점으로 구분된 `bindPath`를 순회해 스칼라 설정 컨트롤 값을 읽음.
 *
 * @param db - Partial settings snapshot object. 부분 설정 스냅샷 객체.
 * @param preset - Active preset snapshot object. 활성 프리셋 스냅샷 객체.
 * @param bindPath - Dotted path string. 점으로 구분된 경로 문자열.
 * @param presetKeys - Keys sourced from the preset store. 프리셋 저장소에서 읽는 키 목록.
 * @returns Scalar control value, or `undefined` when missing or non-scalar. 스칼라 컨트롤 값 또는 `undefined`.
 */
export function readSettingPathControlValue(
  db: object,
  preset: object,
  bindPath: string,
  presetKeys: readonly string[],
): SettingControlValue {
  const parts = bindPath.split(".");
  const root = parts.shift();
  let value: unknown =
    root === undefined
      ? undefined
      : readRawRootValue(db, preset, root, presetKeys);
  for (const part of parts) {
    value = readSafeProperty(value, part);
  }
  return toSettingControlValue(value);
}

/**
 * Returns a shallow copy of `target` with `key` set to `value`.
 * `target`의 얕은 복사본에서 `key`를 `value`로 설정해 반환함.
 *
 * @param target - Base object. 기준 객체.
 * @param key - Field name to set. 설정할 필드 이름.
 * @param value - Value to assign. 할당할 값.
 * @returns Copied object with updated field. 갱신된 필드를 가진 복사 객체.
 */
function setObjectField(target: object, key: string, value: unknown): object {
  const entries = new Map(Object.entries(target));
  entries.set(key, value);
  return Object.fromEntries(entries);
}

/**
 * Builds a copy of a nested setting object with a leaf field updated at `parts`.
 * `parts` 경로의 리프 필드를 갱신한 중첩 설정 객체의 복사본을 생성함.
 *
 * @param target - Existing nested object or primitive. 기존 중첩 객체 또는 원시 값.
 * @param parts - Intermediate path segments. 중간 경로 세그먼트 목록.
 * @param leaf - Leaf field name to update. 갱신할 리프 필드 이름.
 * @param value - New leaf value. 새 리프 값.
 * @returns Updated nested object copy. 갱신된 중첩 객체 복사본.
 */
export function buildNestedBindPathObject(
  target: unknown,
  parts: readonly string[],
  leaf: string,
  value: unknown,
): object {
  const base =
    target !== null && typeof target === "object" && !Array.isArray(target)
      ? target
      : {};
  if (parts.length === 0) {
    return setObjectField(base, leaf, value);
  }
  const [part, ...rest] = parts;
  const child = buildNestedBindPathObject(
    readOwnProperty(base, part),
    rest,
    leaf,
    value,
  );
  return setObjectField(base, part, child);
}
