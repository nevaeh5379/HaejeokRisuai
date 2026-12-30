import pick from "lodash/pick.js";

/**
 * Returns a copy of `target` with `key` set to `value`.
 * `target`의 `key`를 `value`로 설정한 복사본을 반환한다.
 */
export function withProperty<T extends object, K extends keyof T>(
  target: T,
  key: K,
  value: T[K],
): T {
  return { ...target, [key]: value };
}

/**
 * Projects only the requested keys from `full`.
 * `full`에서 요청한 키만 투영한다.
 */
export function projectFields<T extends object, K extends keyof T>(
  full: T,
  keys: readonly K[],
): Pick<T, K> {
  return pick(full, ...keys);
}

/**
 * Overlays requested runtime JSON values onto `base` and projects `keys`.
 * 요청한 런타임 JSON 값을 `base`에 덮어쓰고 `keys`를 투영한다.
 */
export function projectRuntimeFields<T extends object, K extends keyof T>(
  base: T,
  values: Partial<T>,
  keys: readonly K[],
): Pick<T, K> {
  return projectFields({ ...base, ...values }, keys);
}
