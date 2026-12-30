import { z } from "zod";

const realmFrameMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("filedata"), success: z.boolean() }),
  z.strictObject({ type: z.literal("pong") }),
  z.strictObject({ type: z.literal("close") }),
  z.strictObject({ type: z.literal("success"), id: z.string() }),
]);

export type RealmFrameMessage = z.infer<typeof realmFrameMessageSchema>;

/**
 * Validates a raw message payload sent by the Realm upload iframe.
 * Realm 업로드 iframe이 보낸 원시 메시지 페이로드를 검증함.
 *
 * @param raw - Raw message payload received from the iframe. iframe에서 수신한 원시 메시지 페이로드.
 * @returns Parsed message, or `null` when the payload is invalid. 파싱된 메시지, 페이로드 오류 시 `null`.
 */
export function parseRealmFrameMessage(raw: unknown): RealmFrameMessage | null {
  const parsed = realmFrameMessageSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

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

/**
 * Validates and normalizes an unknown value into a byte array.
 * 알 수 없는 값을 검증하고 바이트 배열로 정규화함.
 *
 * @param value - Candidate byte array value. 바이트 배열 후보 값.
 * @returns Normalized byte array, or `null` when not a byte array. 정규화된 바이트 배열, 바이트 배열이 아니면 `null`.
 */
export function normalizeBytes(value: unknown): Uint8Array | null {
  if (!(value instanceof Uint8Array)) return null;
  return new Uint8Array(value);
}
