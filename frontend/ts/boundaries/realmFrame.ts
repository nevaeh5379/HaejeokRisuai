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
