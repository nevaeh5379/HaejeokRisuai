import pick from "lodash/pick.js";
import type { JsonObject } from "../../shared/protocol/json.ts";

/**
 * Returns a copy of `target` with `key` set to `value`.
 * `target`의 `key`를 `value`로 설정한 복사본을 반환한다.
 */
export function withProperty<T extends object>(
  target: T,
  key: string,
  value: unknown,
): T {
  return { ...target, [key]: value };
}

/**
 * Deletes every own property from `base` and returns it.
 * `base`의 모든 자체 속성을 제거하고 반환한다.
 */
export function emptyTypedObject<T extends object>(base: T): T {
  for (const key of Object.keys(base)) {
    Reflect.deleteProperty(base, key);
  }
  return base;
}

/**
 * Projects only the requested keys from `full`.
 * `full`에서 요청한 키만 투영한다.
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
 * Overlays requested runtime JSON values onto `base` and projects `keys`.
 * 요청한 런타임 JSON 값을 `base`에 덮어쓰고 `keys`를 투영한다.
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
