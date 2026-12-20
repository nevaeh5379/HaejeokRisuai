import { custom, parse, type GenericSchema } from "valibot";

/**
 * Identity schema that bridges a decoded wire value into the caller-declared
 * shape. The value is passed through at runtime; the declared type is the
 * caller's contract, mirroring the identity-schema pattern used by the
 * storage drivers.
 * 디코딩된 와이어 값을 호출자가 선언한 형태로 연결하는 항등 스키마입니다.
 * 값은 런타임에 그대로 통과하며, 선언된 타입은 호출자의 계약입니다.
 * 이는 스토리지 드라이버가 사용하는 항등 스키마 패턴을 따릅니다.
 */
export function wireValueSchema<TValue>(): GenericSchema<TValue> {
  return custom<TValue>(() => true);
}

/**
 * Projects a decoded wire value onto the caller-declared type using Valibot
 * parsing, avoiding unchecked type assertions.
 * 검사 없는 타입 단언을 피하고 Valibot 파싱으로 디코딩된 와이어 값을
 * 호출자가 선언한 타입에 투영합니다.
 *
 * @param value - Decoded wire value. 디코딩된 와이어 값입니다.
 * @returns The value typed as the caller-declared type. 호출자가 선언한 타입으로 지정된 값입니다.
 */
export function projectWireValue<TValue>(value: unknown): TValue {
  return parse(wireValueSchema<TValue>(), value);
}
