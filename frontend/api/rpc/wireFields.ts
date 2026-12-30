import type { StorageRpcResult } from "../../../shared/protocol/src/storageRpc.ts";

/**
 * Narrows a decoded wire value to a non-null, non-array object.
 * 디코딩된 와이어 값을 null이 아니고 배열이 아닌 객체로 좁힙니다.
 *
 * @param value - Decoded wire value to narrow. 좁힐 디코딩된 와이어 값.
 * @returns The object when the value is a plain object, otherwise null. 일반 객체면 해당 객체, 아니면 null.
 */
export function asObject(value: StorageRpcResult): object | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value;
}
