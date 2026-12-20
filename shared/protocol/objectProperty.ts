const BLOCKED_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/**
 * Reads a property from a runtime object or its class prototype chain without
 * exposing `Object.prototype` members or using type assertions.
 * `Object.prototype` 멤버를 노출하거나 타입 단언을 쓰지 않고 런타임 객체나
 * 클래스 프로토타입 체인에서 속성을 읽습니다.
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