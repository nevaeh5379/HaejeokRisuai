/**
 * Assigns a default value when the runtime property is null or undefined.
 * 런타임 속성이 null 또는 undefined일 때 기본값을 할당함.
 */
export function assignDefaultIfMissing<T extends object, K extends keyof T>(
  target: T,
  key: K,
  value: T[K],
): void {
  if (target[key] == null) {
    target[key] = value;
  }
}
