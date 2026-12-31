import {
  normalizeBytes,
  parseRealmFrameMessage,
  type RealmFrameMessage,
} from "src/ts/boundaries/realmFrame";

export { normalizeBytes, parseRealmFrameMessage, type RealmFrameMessage };

/**
 * Checks whether a Realm frame target represents a preset or module upload.
 * Realm 프레임 대상이 프리셋 또는 모듈 업로드인지 확인함.
 *
 * @param target - Realm frame store target string. Realm 프레임 저장소 대상 문자열.
 * @returns `true` for preset or module targets. 프리셋 또는 모듈 대상이면 `true`.
 */
export function isPresetOrModuleTarget(target: string): boolean {
  return target.startsWith("preset") || target.startsWith("module");
}

/**
 * Returns a shallow copy of a positioned record without its `position` field.
 * 위치 정보가 있는 레코드에서 `position` 필드를 제외한 얕은 복사본을 반환함.
 *
 * @param entry - Record carrying a numeric position. 숫자 위치를 가진 레코드.
 * @returns Record copy without the position property. position 속성이 제거된 레코드 복사본.
 */
export function omitPosition<T extends { position: number }>(
  entry: T,
): Omit<T, "position"> {
  const { position, ...rest } = entry;
  void position;
  return rest;
}

/**
 * Copies typed-array bytes into an `ArrayBuffer`.
 * 타입 배열 바이트를 `ArrayBuffer`로 복사함.
 *
 * @param bytes - Byte array to copy. 복사할 바이트 배열.
 * @returns Copied buffer. 복사된 버퍼.
 */
export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return new Uint8Array(bytes).buffer;
}
