import { z } from "zod";
import { describeBoundaryError } from "@risuai/protocol/boundaries/error.ts";
import { DatabaseSnapshotTransfer } from "../apiV3/databaseSnapshot.svelte";
import {
  SafeDocument,
  SafeElement,
  SafeElementArray,
  SafeMutationObserver,
  SafeMutationRecord,
  SafeMutationRecordArray,
} from "../apiV3/safeDom";
import { SafeLocalPluginStorage } from "../pluginSafeClass";
import {
  rpcPayloadSchema,
  streamPortMessageSchema,
  type RpcPayload,
} from "../apiV3/rpcTypes";

const errorMessageSchema = z.strictObject({
  message: z.string().min(1),
});

/** Union of every host class instance marked `REMOTE_REQUIRED`. */
export type RemoteInstance =
  | SafeElement
  | SafeDocument
  | SafeElementArray
  | SafeMutationRecordArray
  | SafeMutationRecord
  | SafeMutationObserver
  | SafeLocalPluginStorage;

export interface StreamPortMessage {
  done?: boolean;
  error?: string;
  value?: RpcPayload;
}

/**
 * Checks whether a runtime value is one of the registered `REMOTE_REQUIRED`
 * host instances without relying on structural marker spoofing.
 * 런타임 값이 등록된 `REMOTE_REQUIRED` 호스트 인스턴스 중 하나인지 확인함.
 *
 * @param value - Host return value to inspect. 검사할 호스트 반환 값.
 * @returns Matching remote instance, or null for other values. 일치하는 원격 인스턴스, 아니면 null.
 */
export function extractRemoteInstance(value: unknown): RemoteInstance | null {
  if (
    value instanceof SafeDocument ||
    value instanceof SafeElement ||
    value instanceof SafeElementArray ||
    value instanceof SafeMutationRecordArray ||
    value instanceof SafeMutationRecord ||
    value instanceof SafeMutationObserver ||
    value instanceof SafeLocalPluginStorage
  ) {
    return value;
  }
  return null;
}

/**
 * Reads a stream-port protocol message using strict schema validation.
 * 엄격한 스키마 검증을 사용해 스트림 포트 프로토콜 메시지를 읽음.
 *
 * @param data - Port message payload. 포트 메시지 페이로드.
 * @returns Parsed stream message, or null when malformed. 파싱된 스트림 메시지, 잘못되면 null.
 */
export function parseStreamPortMessage(data: unknown): StreamPortMessage | null {
  const parsed = streamPortMessageSchema.safeParse(data);
  if (!parsed.success) return null;
  const result: StreamPortMessage = {};
  if (parsed.data.done === true) result.done = true;
  if (parsed.data.error !== undefined) result.error = parsed.data.error;
  if (parsed.data.value !== undefined) result.value = parsed.data.value;
  return result;
}

/**
 * Describes a thrown value as a readable error message for plugin RPC.
 * 플러그인 RPC를 위해 던져진 값을 읽기 쉬운 오류 메시지로 설명함.
 *
 * @param error - Thrown value to describe. 설명할 던져진 값.
 * @param fallback - Message used when the value has no message. 메시지가 없을 때 사용할 메시지.
 * @returns Error message string. 오류 메시지 문자열.
 */
export function describePluginError(error: unknown, fallback: string): string {
  const base = describeBoundaryError(error, "");
  if (base.length > 0) return base;
  const parsed = errorMessageSchema.safeParse(error);
  if (parsed.success) return parsed.data.message;
  if (typeof error === "string") return error;
  if (
    typeof error === "number" ||
    typeof error === "boolean" ||
    typeof error === "bigint" ||
    typeof error === "symbol"
  ) {
    return error.toString();
  }
  return fallback;
}

/**
 * Parses a host callback return value as a serializable {@link RpcPayload}.
 * 호스트 콜백 반환 값을 직렬화 가능한 {@link RpcPayload}로 파싱함.
 *
 * @param value - Unvalidated host return value. 검증되지 않은 호스트 반환 값.
 * @returns Parsed RPC payload. 파싱된 RPC 페이로드.
 */
export function parseRpcPayloadValue(value: unknown): RpcPayload {
  return rpcPayloadSchema.parse(value);
}

/**
 * Discriminated host method return value after awaiting promises at the RPC boundary.
 * RPC 경계에서 프로미스를 대기한 뒤 분류된 호스트 메서드 반환 값.
 */
export type ResolvedHostCall =
  | { kind: "snapshot"; transfer: DatabaseSnapshotTransfer }
  | { kind: "remote"; instance: RemoteInstance }
  | { kind: "response"; response: Response }
  | {
      kind: "stream";
      stream:
        | WritableStream<RpcPayload>
        | TransformStream<RpcPayload, RpcPayload>;
    }
  | { kind: "payload"; payload: RpcPayload };

/**
 * Result of dispatching a plugin RPC method call.
 * 플러그인 RPC 메서드 호출 디스패치 결과.
 */
export type HostCallOutcome =
  | { found: true; resolve: () => Promise<ResolvedHostCall> }
  | { found: false };

/**
 * Classifies a resolved host method value at the plugin RPC boundary.
 * 플러그인 RPC 경계에서 해결된 호스트 메서드 값을 분류함.
 *
 * @param value - Resolved host return value. 해결된 호스트 반환 값.
 * @returns Discriminated host call result. 분류된 호스트 호출 결과.
 */
function classifyHostValue(value: unknown): ResolvedHostCall {
  if (value instanceof DatabaseSnapshotTransfer) {
    return { kind: "snapshot", transfer: value };
  }
  const remoteInstance = extractRemoteInstance(value);
  if (remoteInstance) {
    return { kind: "remote", instance: remoteInstance };
  }
  if (value instanceof Response) {
    return { kind: "response", response: value };
  }
  if (value instanceof WritableStream || value instanceof TransformStream) {
    return { kind: "stream", stream: value };
  }
  return { kind: "payload", payload: rpcPayloadSchema.parse(value) };
}

/**
 * Wraps a host method return value (sync or async) in a boundary resolver.
 * 호스트 메서드 반환 값(동기 또는 비동기)을 경계 리졸버로 감쌈.
 *
 * @param value - Raw return value from a host API method. 호스트 API 메서드의 원시 반환 값.
 * @returns Matched {@link HostCallOutcome}. 일치하는 {@link HostCallOutcome}.
 */
export function foundHostResult(value: unknown): HostCallOutcome {
  return {
    found: true,
    resolve: async () => {
      const resolved: unknown = await value;
      return classifyHostValue(resolved);
    },
  };
}
