import { z } from "zod";

/**
 * Non-negative safe integer (`0 <= n <= Number.MAX_SAFE_INTEGER`).
 * 음이 아닌 안전한 정수(`0 <= n <= Number.MAX_SAFE_INTEGER`).
 */
export const nonNegativeSafeIntegerSchema = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER);

/**
 * Positive safe integer (`1 <= n <= Number.MAX_SAFE_INTEGER`).
 * 양의 안전한 정수(`1 <= n <= Number.MAX_SAFE_INTEGER`).
 */
export const positiveSafeIntegerSchema = z
  .number()
  .int()
  .min(1)
  .max(Number.MAX_SAFE_INTEGER);

/**
 * 64-character lowercase/uppercase SHA-256 hex digest.
 * 64자리 16진수 SHA-256 해시 문자열.
 */
export const sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/i);

/**
 * Bounded identifier used for storage-sync sessions and recovery tokens.
 * 스토리지 동기화 세션 및 복구 토큰에 사용하는 제한된 식별자.
 */
export const syncSessionIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

/**
 * Two-element string tuple (`[string, string]`).
 * 두 문자열 요소의 튜플(`[string, string]`).
 */
export const stringPairSchema = z.tuple([z.string(), z.string()]);

/**
 * String-to-string dictionary (`Record<string, string>`).
 * 문자열 키-값 사전(`Record<string, string>`).
 */
export const stringMapSchema = z.record(z.string(), z.string());

/**
 * Single value stored in an upstream save KV map.
 * 업스트림 저장 KV 맵의 단일 값.
 */
export const upstreamSaveKvValueSchema = z.union([z.string(), stringMapSchema]);

/**
 * Upstream save KV dictionary (`Record<string, string | Record<string, string>>`).
 * 업스트림 저장 KV 사전(`Record<string, string | Record<string, string>>`).
 */
export const upstreamSaveKvSchema = z.record(
  z.string(),
  upstreamSaveKvValueSchema,
);

/**
 * Primitive JSON scalar (`string | number | boolean | null`).
 * 원시 JSON 스칼라 값(`string | number | boolean | null`).
 */
export const scalarValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
]);

/**
 * TypeScript type inferred from {@link scalarValueSchema}.
 * {@link scalarValueSchema}에서 추론한 TypeScript 타입.
 */
export type ScalarValue = z.infer<typeof scalarValueSchema>;
