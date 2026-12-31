import { z } from "zod";
import { forageStorage } from "../core/globalApi/storage";

const WorkerReplySchema = z.strictObject({
  id: z.number(),
  type: z.string(),
  ok: z.boolean(),
  error: z.string().optional(),
  ret: z.number().optional(),
  logs: z.string().optional(),
  data: z.instanceof(ArrayBuffer).optional(),
});

/** Typed shape of an ffmpeg worker reply message. ffmpeg 워커 응답 메시지의 타입 형태. */
export type FfmpegWorkerReply = z.infer<typeof WorkerReplySchema>;

/**
 * Validates an untrusted ffmpeg worker `postMessage` payload into a `FfmpegWorkerReply`.
 * 신뢰할 수 없는 ffmpeg 워커 `postMessage` 페이로드를 `FfmpegWorkerReply`로 검증함.
 *
 * @param value - Raw `MessageEvent.data` payload. 원시 `MessageEvent.data` 페이로드.
 * @returns Validated worker reply, or `null` when malformed. 검증된 워커 응답, 형식 오류 시 `null`.
 */
export function parseFfmpegWorkerReply(
  value: unknown,
): FfmpegWorkerReply | null {
  const parsed = WorkerReplySchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Reads an item from `forageStorage` and returns a copied `Uint8Array` when it is binary data.
 * `forageStorage`에서 항목을 읽어 바이너리 데이터인 경우 복사된 `Uint8Array`를 반환함.
 *
 * @param key - Storage item key. 저장소 항목 키.
 * @param requireNonEmpty - When `true`, returns `null` for zero-length byte arrays. `true`이면 빈 바이트 배열에 `null`을 반환함.
 * @returns Byte array copy, or `null` when absent or non-binary. 바이트 배열 복사본, 없거나 비바이너리이면 `null`.
 */
export async function readForageBytes(
  key: string,
  requireNonEmpty = false,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const value: unknown = await forageStorage.getItem(key);
  if (!(value instanceof Uint8Array)) return null;
  if (requireNonEmpty && value.length === 0) return null;
  return new Uint8Array(value);
}

/**
 * Reads an item from `forageStorage` and returns it directly when it is a `Uint8Array`.
 * `forageStorage`에서 항목을 읽어 `Uint8Array`이면 그대로 반환함.
 *
 * @param key - Storage item key. 저장소 항목 키.
 * @returns Stored byte array, or `null` when absent or non-binary. 저장된 바이트 배열, 없거나 비바이너리이면 `null`.
 */
export async function readForageRawBytes(
  key: string,
): Promise<Uint8Array | null> {
  const value: unknown = await forageStorage.getItem(key);
  return value instanceof Uint8Array ? value : null;
}
