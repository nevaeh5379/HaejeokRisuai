import { z } from "zod";

const errorMessageSchema = z.strictObject({
  message: z.string().min(1),
});

/** Opaque value crossing the Plugin V3 sandbox RPC boundary. */
export type RpcArg = unknown;
/** Callback function invoked by the host into the plugin guest. */
export type CallbackFunction = (...args: RpcArg[]) => Promise<unknown>;
/** Pending host-to-guest request awaiting a callback return. */
export type PendingCallback = {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
};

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

export const streamPortControlSchema = z.looseObject({
  cancel: z.boolean().optional(),
  pull: z.boolean().optional(),
});

export const streamPortMessageSchema = z.looseObject({
  done: z.boolean().optional(),
  error: z.string().optional(),
});

export type RemoteRef = z.infer<typeof remoteRefSchema>;
export type CallbackRef = z.infer<typeof callbackRefSchema>;
export type AbortSignalRef = z.infer<typeof abortSignalRefSchema>;
export type StreamPortRef = z.infer<typeof streamPortRefSchema>;

export const callRootMessageSchema = z.looseObject({
  type: z.literal("CALL_ROOT"),
  reqId: z.string(),
  method: z.string(),
});

export const callInstanceMessageSchema = z.looseObject({
  type: z.literal("CALL_INSTANCE"),
  reqId: z.string(),
  id: z.string(),
  method: z.string(),
});

export const callbackReturnMessageSchema = z.looseObject({
  type: z.literal("CALLBACK_RETURN"),
  reqId: z.string(),
  error: z.string().optional(),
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
  args: RpcArg[];
}

export interface ResponseMessage {
  type: "RESPONSE";
  reqId: string;
  result?: unknown;
  error?: string;
  databaseSnapshot?: boolean;
}

export const execResultSchema = z.looseObject({
  type: z.literal("EXEC_RESULT"),
  reqId: z.string(),
  error: z.string().optional(),
});

export type ExecResultMessage = z.infer<typeof execResultSchema>;

/**
 * Extracts the `args` array from a validated `CALL_ROOT` or `CALL_INSTANCE` envelope.
 * 검증된 `CALL_ROOT` 또는 `CALL_INSTANCE` 메시지에서 `args` 배열을 추출함.
 *
 * @param message - Parsed RPC call message. 파싱된 RPC 호출 메시지.
 * @returns Call argument array, or an empty array when omitted. 호출 인자 배열, 생략된 경우 빈 배열.
 */
export function readCallArgs(message: CallMessage): RpcArg[] {
  const raw = message.args;
  if (!Array.isArray(raw)) return [];
  const args: RpcArg[] = [];
  for (const item of raw) args.push(item);
  return args;
}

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
 * Reads an own property value, invoking getters while guarding thrown errors.
 * 게터를 안전하게 호출하며 자체 속성의 값을 읽음.
 *
 * @param value - Object whose own property is read. 자체 속성을 읽을 객체.
 * @param key - Own property key to read. 읽을 자체 속성 키.
 * @returns Property value, or undefined when absent. 속성 값, 없으면 undefined.
 */
function ownPropertyValue(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor) return undefined;
  if (descriptor.get) return Reflect.apply(descriptor.get, value, []);
  return descriptor.value;
}

/**
 * Returns entries for plain objects, or null for other values.
 * 일반 객체의 항목을 반환하고, 그 외 값이면 null을 반환함.
 *
 * @param value - Value to inspect. 검사할 값.
 * @returns Key/value entries for a plain object, otherwise null. 일반 객체의 키/값 항목, 그 외이면 null.
 */
export function plainObjectEntries(
  value: unknown,
): [string, RpcArg][] | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (Object.getPrototypeOf(value) !== Object.prototype) return null;
  const entries: [string, RpcArg][] = [];
  for (const key of Object.keys(value)) {
    entries.push([key, ownPropertyValue(value, key)]);
  }
  return entries;
}
