import { z } from "zod";
import type { RemoteInstance } from "./remoteDispatch";

const errorMessageSchema = z.strictObject({
  message: z.string().min(1),
});

export const remoteRefSchema = z.strictObject({
  __type: z.literal("REMOTE_REF"),
  id: z.string(),
});

export const callbackRefSchema = z.strictObject({
  __type: z.literal("CALLBACK_REF"),
  id: z.string(),
});

export const abortSignalRefSchema = z.strictObject({
  __type: z.literal("ABORT_SIGNAL_REF"),
  abortId: z.string(),
  aborted: z.boolean(),
});

export const streamPortRefSchema = z.strictObject({
  __type: z.literal("STREAM_PORT"),
  portIndex: z.number().int().nonnegative(),
});

export type RemoteRef = z.infer<typeof remoteRefSchema>;
export type CallbackRef = z.infer<typeof callbackRefSchema>;
export type AbortSignalRef = z.infer<typeof abortSignalRefSchema>;
export type StreamPortRef = z.infer<typeof streamPortRefSchema>;

/** Primitive value crossing the Plugin V3 sandbox RPC boundary. */
export type RpcPrimitive = string | number | boolean | null | undefined;
/** Non-plain structured-cloneable or transferable object crossing RPC. */
export type RpcBinary =
  | Uint8Array
  | ArrayBuffer
  | Blob
  | Date
  | RegExp
  | ReadableStream<RpcPayload>
  | WritableStream<RpcPayload>
  | TransformStream<RpcPayload, RpcPayload>
  | MessagePort
  | ImageBitmap
  | OffscreenCanvas
  | Error;
/** Plain key/value record crossing the Plugin V3 sandbox RPC boundary. */
export type RpcRecord = { [key: string]: RpcPayload };
/** Structured-cloneable payload crossing the Plugin V3 sandbox RPC boundary. */
export type RpcPayload =
  | RpcPrimitive
  | RpcBinary
  | RemoteRef
  | CallbackRef
  | AbortSignalRef
  | StreamPortRef
  | RpcRecord
  | RpcPayload[]
  | Map<RpcPayload, RpcPayload>
  | Set<RpcPayload>;

/** Plain record after host-side deserialization of callback/remote/abort refs. */
export type DeserializedRpcRecord = { [key: string]: DeserializedRpcValue };
/** Callback function invoked by the host into the plugin guest. */
export type CallbackFunction = (
  ...args: DeserializedRpcValue[]
) => Promise<RpcPayload | undefined>;
/** Value handled inside host RPC dispatch after ref deserialization. */
export type DeserializedRpcValue =
  | RpcPrimitive
  | RpcBinary
  | RemoteRef
  | CallbackRef
  | AbortSignalRef
  | StreamPortRef
  | CallbackFunction
  | RemoteInstance
  | AbortSignal
  | Response
  | DeserializedRpcRecord
  | DeserializedRpcValue[]
  | Map<RpcPayload, RpcPayload>
  | Set<RpcPayload>;

/** Pending host-to-guest request awaiting a callback return. */
export type PendingCallback = {
  resolve: (value: RpcPayload | undefined) => void;
  reject: (reason?: Error | string | RpcPayload) => void;
};

const rpcPrimitiveSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.undefined(),
]);

/**
 * Checks whether a runtime constructor exists globally and matches `value`.
 * 전역 생성자가 존재하는지 확인하고 `value`가 인스턴스인지 검사함.
 */
function buildRpcBinarySchema(): z.ZodType<RpcBinary> {
  const base: [z.ZodType<RpcBinary>, z.ZodType<RpcBinary>, ...z.ZodType<RpcBinary>[]] = [
    z.instanceof(Uint8Array),
    z.instanceof(ArrayBuffer),
    z.instanceof(Blob),
    z.instanceof(Date),
    z.instanceof(RegExp),
    z.instanceof(Error),
  ];
  if (typeof ReadableStream !== "undefined") {
    base.push(z.instanceof(ReadableStream));
  }
  if (typeof WritableStream !== "undefined") {
    base.push(z.instanceof(WritableStream));
  }
  if (typeof TransformStream !== "undefined") {
    base.push(z.instanceof(TransformStream));
  }
  if (typeof MessagePort !== "undefined") {
    base.push(z.instanceof(MessagePort));
  }
  if (typeof ImageBitmap !== "undefined") {
    base.push(z.instanceof(ImageBitmap));
  }
  if (typeof OffscreenCanvas !== "undefined") {
    base.push(z.instanceof(OffscreenCanvas));
  }
  return z.union(base);
}

const rpcBinarySchema = buildRpcBinarySchema();

export const rpcPayloadSchema: z.ZodType<RpcPayload> = z.lazy(() =>
  z.union([
    rpcPrimitiveSchema,
    rpcBinarySchema,
    remoteRefSchema,
    callbackRefSchema,
    abortSignalRefSchema,
    streamPortRefSchema,
    z.array(rpcPayloadSchema),
    z.map(rpcPayloadSchema, rpcPayloadSchema),
    z.set(rpcPayloadSchema),
    z.record(z.string(), rpcPayloadSchema),
  ]),
);

export const streamPortControlSchema = z.strictObject({
  cancel: z.boolean().optional(),
  pull: z.boolean().optional(),
});

export const streamPortMessageSchema = z.strictObject({
  done: z.boolean().optional(),
  error: z.string().optional(),
  value: rpcPayloadSchema.optional(),
});

export const callRootMessageSchema = z.strictObject({
  type: z.literal("CALL_ROOT"),
  reqId: z.string(),
  method: z.string(),
  args: z.array(rpcPayloadSchema).optional(),
});

export const callInstanceMessageSchema = z.strictObject({
  type: z.literal("CALL_INSTANCE"),
  reqId: z.string(),
  id: z.string(),
  method: z.string(),
  args: z.array(rpcPayloadSchema).optional(),
});

export const callbackReturnMessageSchema = z.strictObject({
  type: z.literal("CALLBACK_RETURN"),
  reqId: z.string(),
  error: z.string().optional(),
  result: rpcPayloadSchema.optional(),
});

export const releaseInstanceMessageSchema = z.strictObject({
  type: z.literal("RELEASE_INSTANCE"),
  id: z.string(),
});

export const abortSignalMessageSchema = z.strictObject({
  type: z.literal("ABORT_SIGNAL"),
  abortId: z.string(),
});

export const incomingRpcMessageSchema = z.discriminatedUnion("type", [
  callRootMessageSchema,
  callInstanceMessageSchema,
  callbackReturnMessageSchema,
  releaseInstanceMessageSchema,
  abortSignalMessageSchema,
]);

export type CallRootMessage = z.infer<typeof callRootMessageSchema>;
export type CallInstanceMessage = z.infer<typeof callInstanceMessageSchema>;
export type CallMessage = CallRootMessage | CallInstanceMessage;
export type CallbackReturnMessage = z.infer<typeof callbackReturnMessageSchema>;
export type ReleaseInstanceMessage = z.infer<
  typeof releaseInstanceMessageSchema
>;
export type AbortSignalMessage = z.infer<typeof abortSignalMessageSchema>;
export type IncomingRpcMessage = z.infer<typeof incomingRpcMessageSchema>;

export interface InvokeCallbackMessage {
  type: "INVOKE_CALLBACK";
  id: string;
  reqId: string;
  args: RpcPayload[];
}

export type CallbackStreamsResponse = {
  __type: "CALLBACK_STREAMS";
  __specialType: "Response";
  value: ReadableStream<Uint8Array> | StreamPortRef | null;
  init: {
    status: number;
    statusText: string;
    headers: [string, string][];
  };
};

export type CallbackStreamsOther = {
  __type: "CALLBACK_STREAMS";
  __specialType: "none";
  value: WritableStream<RpcPayload> | TransformStream<RpcPayload, RpcPayload>;
};

export type CallbackStreamsWrapper =
  | CallbackStreamsResponse
  | CallbackStreamsOther;

export interface ResponseMessage {
  type: "RESPONSE";
  reqId: string;
  result?: RpcPayload | CallbackStreamsWrapper;
  error?: string;
  databaseSnapshot?: boolean;
}

export const execResultSchema = z.strictObject({
  type: z.literal("EXEC_RESULT"),
  reqId: z.string(),
  error: z.string().optional(),
  result: rpcPayloadSchema.optional(),
});

export type ExecResultMessage = z.infer<typeof execResultSchema>;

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

/**
 * Describes a thrown value as a readable error message.
 * 던져진 값을 읽기 쉬운 오류 메시지로 설명함.
 *
 * @param error - Thrown value to describe. 설명할 던져진 값.
 * @param fallback - Message used when the value has no message. 메시지가 없을 때 사용할 메시지.
 * @returns Error message string. 오류 메시지 문자열.
 */
export function describeError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  const parsed = errorMessageSchema.safeParse(error);
  if (parsed.success) return parsed.data.message;
  if (error) return String(error);
  return fallback;
}

/**
 * Returns whether a value is a plain object literal with `Object.prototype`.
 * 값이 `Object.prototype`을 가진 일반 객체 리터럴인지 확인함.
 *
 * @param value - Value to inspect. 검사할 값.
 * @returns True when `value` is a plain object. 일반 객체이면 true.
 */
export function isPlainObjectValue(value: object): boolean {
  return (
    !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype
  );
}

/**
 * Returns own enumerable entries when a `RpcPayload` is a plain record.
 * `RpcPayload`가 일반 레코드일 때 자체 열거 가능 항목을 반환함.
 *
 * @param value - RPC payload to inspect. 검사할 RPC 페이로드.
 * @returns Key/value entries for a plain record, otherwise null. 일반 레코드의 키/값 항목, 아니면 null.
 */
export function readRpcRecordEntries(
  value: RpcPayload,
): [string, RpcPayload][] | null {
  if (
    value === null ||
    typeof value !== "object" ||
    !isPlainObjectValue(value)
  ) {
    return null;
  }
  return Object.entries(value);
}
