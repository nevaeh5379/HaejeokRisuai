import { z } from "zod";

const realmFrameMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("filedata"), success: z.boolean() }),
  z.object({ type: z.literal("pong") }),
  z.object({ type: z.literal("close") }),
  z.object({ type: z.literal("success"), id: z.string() }),
]);

export type RealmFrameMessage = z.infer<typeof realmFrameMessageSchema>;

/**
 * Validates a raw message payload sent by the Realm upload iframe.
 * Realm 업로드 iframe이 보낸 원시 메시지 페이로드를 검증합니다.
 *
 * @param raw - Raw message payload received from the iframe. iframe에서 수신한 원시 메시지 페이로드입니다.
 * @returns Parsed message, or `null` when the payload is invalid. 파싱된 메시지이며, 페이로드가 잘못되면 `null`입니다.
 */
export function parseRealmFrameMessage(raw: unknown): RealmFrameMessage | null {
  const parsed = realmFrameMessageSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * Checks whether a Realm frame target represents a preset or module upload.
 * Realm 프레임 대상이 프리셋 또는 모듈 업로드인지 확인합니다.
 *
 * @param target - Realm frame store target string. Realm 프레임 저장소 대상 문자열입니다.
 * @returns `true` for preset or module targets. 프리셋 또는 모듈 대상이면 `true`입니다.
 */
export function isPresetOrModuleTarget(target: string): boolean {
  return target.startsWith("preset") || target.startsWith("module");
}

/**
 * Returns a shallow copy of a positioned record without its `position` field.
 * 위치 정보가 있는 레코드에서 `position` 필드를 제외한 얕은 복사본을 반환합니다.
 *
 * @param entry - Record carrying a numeric position. 숫자 위치를 가진 레코드입니다.
 * @returns Record copy without the position property. position 속성이 제거된 레코드 복사본입니다.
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
 * 타입 배열 바이트를 `ArrayBuffer`로 복사합니다.
 *
 * @param bytes - Byte array to copy. 복사할 바이트 배열입니다.
 * @returns Copied buffer. 복사된 버퍼입니다.
 */
export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return new Uint8Array(bytes).buffer;
}

/**
 * Validates and normalizes an unknown value into a byte array.
 * 알 수 없는 값을 검증하고 바이트 배열로 정규화합니다.
 *
 * @param value - Candidate byte array value. 바이트 배열 후보 값입니다.
 * @returns Normalized byte array, or `null` when not a byte array. 바이트 배열이 아니면 `null`입니다.
 */
export function normalizeBytes(value: unknown): Uint8Array | null {
  if (!(value instanceof Uint8Array)) return null;
  return new Uint8Array(value);
}
