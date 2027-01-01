/**
 * Returns enumerable own keys of the object as typed keys.
 * 객체의 열거 가능한 고유 키를 타입 지정 키 배열로 반환한다.
 *
 * @param obj - Object whose own enumerable keys are read. 열거 가능한 고유 키를 읽을 객체.
 * @returns Typed own enumerable keys. 타입 지정 고유 열거 가능 키 배열.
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
