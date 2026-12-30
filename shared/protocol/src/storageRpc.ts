import { z } from "zod";
import type { ISqlStorage } from "../../storage/src/sqlStorageContracts.ts";

type RpcArgsOf<T> = T extends (...args: infer Args) => unknown
  ? Args
  : T extends object
    ? { [K in keyof T]: RpcArgsOf<T[K]> }[keyof T]
    : never;

/**
 * Union of every argument tuple accepted by an `ISqlStorage` RPC method.
 * `ISqlStorage` RPC 메서드가 허용하는 모든 인수 튜플의 유니언.
 */
export type StorageRpcArgs = RpcArgsOf<ISqlStorage>;

/** Union of every single RPC argument value accepted by `ISqlStorage`. */
export type StorageRpcArg = StorageRpcArgs[number];

/**
 * Wire sentinel used to represent an explicit `undefined` argument across JSON.
 * JSON을 거쳐 명시적 `undefined` 인수를 표현하는 와이어 센티넬.
 */
export const undefinedArgSentinelSchema = z.strictObject({
  __type: z.literal("undefined"),
});

/** Decoded `undefined` argument sentinel type. */
export type UndefinedArgSentinel = z.infer<typeof undefinedArgSentinelSchema>;

/**
 * One JSON-encoded RPC argument, including the `undefined` sentinel.
 * `undefined` 센티넬을 포함한 하나의 JSON 인코딩 RPC 인수.
 */
export type StorageRpcEncodedArg =
  | Exclude<StorageRpcArg, undefined>
  | UndefinedArgSentinel;

/** Arguments array serialized on the RPC wire. */
export type StorageRpcEncodedArgs = Array<StorageRpcEncodedArg>;

/**
 * Opaque transport result before the domain-specific Zod schema parses it.
 * 도메인별 Zod 스키마가 파싱하기 전의 불투명 전송 결과.
 */
export type StorageRpcResult = unknown;

/**
 * Base wire payload shape shared by single and batched storage RPC responses.
 * 단일 및 배치 저장소 RPC 응답이 공유하는 기본 와이어 페이로드 형식.
 */
export const storageRpcPayloadSchema = z.strictObject({
  result: z.unknown().optional(),
  __type: z.literal("undefined").optional(),
  error: z.string().optional(),
  code: z.string().optional(),
});

/**
 * One item inside a batched storage RPC response.
 * 배치 저장소 RPC 응답 내부의 단일 항목.
 */
export const storageRpcItemSchema = storageRpcPayloadSchema.extend({
  ok: z.boolean().optional(),
  status: z.number().optional(),
});
