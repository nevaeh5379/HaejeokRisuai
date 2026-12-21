import pick from "lodash/pick.js";
import type { JsonObject } from "../../shared/protocol/json.ts";

/**
 * Returns a copy of an object with one property set from a runtime value.
 * 런타임 값으로 객체의 속성 하나를 설정한 복사본을 반환합니다.
 *
 * @param target - Object to copy. 복사할 객체입니다.
 * @param key - Property name to set. 설정할 속성 이름입니다.
 * @param value - Runtime property value. 런타임 속성 값입니다.
 * @returns A new object carrying the property. 속성을 포함한 새 객체입니다.
 */
export function withProperty<T extends object>(
  target: T,
  key: string,
  value: unknown,
): T {
  return { ...target, [key]: value };
}

/**
 * Removes every own property from a typed base object and returns it.
 * 타입이 지정된 기준 객체의 모든 자체 속성을 제거한 뒤 반환합니다.
 *
 * @param base - Fresh typed base object. 새로 만든 타입 기준 객체입니다.
 * @returns The same object with no own properties. 자체 속성이 없는 같은 객체입니다.
 */
export function emptyTypedObject<T extends object>(base: T): T {
  for (const key of Object.keys(base)) {
    Reflect.deleteProperty(base, key);
  }
  return base;
}

/**
 * Projects the requested keys from a typed full object.
 * 타입이 지정된 전체 객체에서 요청한 키만 투영합니다.
 *
 * @param full - Full typed source object. 타입이 지정된 전체 원본 객체입니다.
 * @param keys - Keys to keep in the result. 결과에 유지할 키입니다.
 * @returns A typed object containing only the requested keys. 요청한 키만 담은 타입 객체입니다.
 */
export function projectFields<T extends object, K extends keyof T>(
  full: T,
  keys: readonly K[],
): Pick<T, K> {
  let out: T = { ...full };
  for (const key of keys) {
    out = withProperty(out, String(key), full[key]);
  }
  return pick(out, ...keys);
}

/**
 * Overlays requested runtime JSON values onto a typed base and projects them.
 * 요청한 런타임 JSON 값을 타입 기준 객체에 덮어쓰고 투영합니다.
 *
 * @param base - Typed base object carrying the target shape. 대상 형태를 가진 타입 기준 객체입니다.
 * @param values - Runtime JSON values keyed by field name. 필드 이름별 런타임 JSON 값입니다.
 * @param keys - Keys to overlay and project. 덮어쓰고 투영할 키입니다.
 * @returns A typed projection containing the requested fields. 요청 필드를 담은 타입 투영입니다.
 */
export function projectRuntimeFields<T extends object, K extends keyof T>(
  base: T,
  values: JsonObject,
  keys: readonly K[],
): Pick<T, K> {
  let full = base;
  for (const key of keys) {
    const name = String(key);
    if (Object.hasOwn(values, name)) {
      full = withProperty(full, name, values[name]);
    }
  }
  return projectFields(full, keys);
}
