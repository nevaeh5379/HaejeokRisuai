/**
 * Returns the enumerable own keys of the given object as typed keys.
 * 주어진 객체의 열거 가능한 고유 키를 타입이 지정된 키로 반환합니다.
 */
export function typedKeys<T extends object>(obj: T): (keyof T)[] {
  const result: (keyof T)[] = [];
  for (const key in obj) {
    if (Object.hasOwn(obj, key)) {
      result.push(key);
    }
  }
  return result;
}