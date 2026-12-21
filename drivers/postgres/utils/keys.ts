/**
 * Returns enumerable own keys of the object as typed keys.
 * 객체의 열거 가능한 고유 키를 반환한다.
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