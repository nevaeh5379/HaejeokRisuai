/** Reads an own property from a runtime object without a type assertion. */
export function objectProperty(value: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}