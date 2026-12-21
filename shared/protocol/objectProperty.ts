const BLOCKED_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/**
 * Reads a property from an object or its prototype chain while blocking `Object.prototype` keys.
 * `Object.prototype` 키를 차단하며 객체 또는 프로토타입 체인에서 속성을 읽는다.
 */
export function objectProperty(value: object, key: string): unknown {
  if (BLOCKED_KEYS.has(key)) return undefined;
  let current: object | null = value;
  while (current !== null && current !== Object.prototype) {
    const desc = Object.getOwnPropertyDescriptor(current, key);
    if (desc) {
      return desc.get ? Reflect.apply(desc.get, value, []) : desc.value;
    }
    current = Reflect.getPrototypeOf(current);
  }
  return undefined;
}