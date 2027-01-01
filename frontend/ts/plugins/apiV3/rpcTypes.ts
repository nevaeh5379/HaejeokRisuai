export {
  abortSignalRefSchema,
  callbackRefSchema,
  describePluginError as describeError,
  OpaqueRpcValue,
  remoteRefSchema,
  streamPortControlSchema,
  streamPortRefSchema,
  type AbortSignalMessage,
  type AbortSignalRef,
  type CallbackFunction,
  type CallbackReturnMessage,
  type CallbackRef,
  type CallInstanceMessage,
  type CallMessage,
  type CallRootMessage,
  type DeserializedRpcValue,
  type ExecResultMessage,
  type IncomingRpcMessage,
  type RemoteRef,
  type RpcCallbackArg,
  type StreamPortRef,
} from "../boundaries/rpc";
export type {
  CallbackStreamsOther,
  CallbackStreamsResponse,
  CallbackStreamsWrapper,
} from "../boundaries/streamBridge";
import type { OpaqueRpcValue } from "../boundaries/rpc";

/** Pending host-to-guest request awaiting a callback return. */
export type PendingCallback = {
  resolve: (value: OpaqueRpcValue | undefined) => void;
  reject: (reason?: Error | string | OpaqueRpcValue) => void;
};

/**
 * Creates a random identifier with the given prefix.
 * 주어진 접두사로 무작위 식별자를 만듦.
 *
 * @param prefix - Prefix placed before the random suffix. 무작위 접미사 앞에 붙일 접두사.
 * @returns Identifier string. 식별자 문자열.
 */
export function createRandomId(prefix: string): string {
  return prefix + Math.random().toString(36).substring(2);
}
