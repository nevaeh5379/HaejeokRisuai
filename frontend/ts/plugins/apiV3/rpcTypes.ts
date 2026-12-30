import { z } from "zod";

const errorMessageSchema = z.strictObject({
  message: z.string().min(1),
});

const remoteRequiredSchema = z.strictObject({
  __classType: z.literal("REMOTE_REQUIRED"),
});

const BLOCKED_METHOD_NAMES: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/** Untyped value crossing the sandbox boundary. */
export type ApiArgument = unknown;
/** Untyped value stored in a dynamically-keyed object. */
export type DynamicValue = unknown;
/** Host API method invoked by name from the guest. */
export type ApiMethod = (...args: ApiArgument[]) => unknown;
/** Callback function invoked by the guest through the host. */
export type CallbackFunction = (...args: ApiArgument[]) => Promise<unknown>;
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

export type RemoteRef = z.infer<typeof remoteRefSchema>;
export type CallbackRef = z.infer<typeof callbackRefSchema>;
export type AbortSignalRef = z.infer<typeof abortSignalRefSchema>;
export type StreamPortRef = z.infer<typeof streamPortRefSchema>;

export const callRootMessageSchema = z.strictObject({
  type: z.literal("CALL_ROOT"),
  reqId: z.string(),
  method: z.string(),
  args: z.array(z.unknown()).default([]),
});

export const callInstanceMessageSchema = z.strictObject({
  type: z.literal("CALL_INSTANCE"),
  reqId: z.string(),
  id: z.string(),
  method: z.string(),
  args: z.array(z.unknown()).default([]),
});

export const callbackReturnMessageSchema = z.strictObject({
  type: z.literal("CALLBACK_RETURN"),
  reqId: z.string(),
  result: z.unknown().optional(),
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
  args: ApiArgument[];
}

export interface ResponseMessage {
  type: "RESPONSE";
  reqId: string;
  result?: unknown;
  error?: string;
  databaseSnapshot?: boolean;
}

export const execResultSchema = z.strictObject({
  type: z.literal("EXEC_RESULT"),
  reqId: z.string(),
  result: z.unknown().optional(),
  error: z.string().optional(),
});

export type ExecResultMessage = z.infer<typeof execResultSchema>;

export type MethodCallResult =
  | { found: true; value: unknown }
  | { found: false };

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
): [string, DynamicValue][] | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (Object.getPrototypeOf(value) !== Object.prototype) return null;
  const entries: [string, DynamicValue][] = [];
  for (const key of Object.keys(value)) {
    entries.push([key, ownPropertyValue(value, key)]);
  }
  return entries;
}

/**
 * Parses a callback reference marker, or returns null.
 * 콜백 참조 마커를 파싱하고, 해당이 아니면 null을 반환함.
 *
 * @param value - Value to parse. 파싱할 값.
 * @returns Parsed callback reference, or null. 파싱된 콜백 참조, 해당이 아니면 null.
 */
export function parseCallbackRef(value: unknown): CallbackRef | null {
  const parsed = callbackRefSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Parses a remote-instance reference marker, or returns null.
 * 원격 인스턴스 참조 마커를 파싱하고, 해당이 아니면 null을 반환함.
 *
 * @param value - Value to parse. 파싱할 값.
 * @returns Parsed remote reference, or null. 파싱된 원격 참조, 해당이 아니면 null.
 */
export function parseRemoteRef(value: unknown): RemoteRef | null {
  const parsed = remoteRefSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Parses an abort-signal reference marker, or returns null.
 * AbortSignal 참조 마커를 파싱하고, 해당이 아니면 null을 반환함.
 *
 * @param value - Value to parse. 파싱할 값.
 * @returns Parsed abort-signal reference, or null. 파싱된 AbortSignal 참조, 해당이 아니면 null.
 */
export function parseAbortSignalRef(value: unknown): AbortSignalRef | null {
  const parsed = abortSignalRefSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Parses a stream-port reference marker, or returns null.
 * 스트림 포트 참조 마커를 파싱하고, 해당이 아니면 null을 반환함.
 *
 * @param value - Value to parse. 파싱할 값.
 * @returns Parsed stream-port reference, or null. 파싱된 스트림 포트 참조, 해당이 아니면 null.
 */
export function parseStreamPortRef(value: unknown): StreamPortRef | null {
  const parsed = streamPortRefSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Checks whether a value is a host class instance requiring a remote ref.
 * 값이 원격 참조가 필요한 호스트 클래스 인스턴스인지 확인함.
 *
 * @param value - Value to inspect. 검사할 값.
 * @returns True when the value is marked `REMOTE_REQUIRED`. `REMOTE_REQUIRED` 표시가 있으면 true.
 */
export function isRemoteRequired(value: unknown): boolean {
  return remoteRequiredSchema.safeParse(value).success;
}

/**
 * Reads a method property from a host object without traversing onto `Object.prototype`.
 * `Object.prototype`으로 올라가지 않고 호스트 객체에서 메서드 속성을 읽는다.
 */
function readOwnOrInheritedMethod(target: object, name: string): unknown {
  let current: object | null = target;
  while (current !== null && current !== Object.prototype) {
    const desc = Object.getOwnPropertyDescriptor(current, name);
    if (desc) return desc.value;
    const proto: unknown = Object.getPrototypeOf(current);
    current = proto !== null && typeof proto === "object" ? proto : null;
  }
  return undefined;
}

/**
 * Invokes a named function property on a host object.
 * 호스트 객체의 이름 있는 함수 속성을 호출함.
 *
 * @param target - Object whose method is invoked. 메서드를 호출할 객체.
 * @param name - Method name to invoke. 호출할 메서드 이름.
 * @param args - Arguments forwarded to the method. 메서드로 전달할 인자.
 * @returns Found flag together with the return value, or not-found. 찾음 여부와 반환 값을 함께 반환하며, 없으면 찾지 못함.
 */
export function invokeMethod(
  target: object,
  name: string,
  args: ApiArgument[],
): MethodCallResult {
  if (BLOCKED_METHOD_NAMES.has(name)) return { found: false };
  const parsed = z.function().safeParse(readOwnOrInheritedMethod(target, name));
  if (!parsed.success) return { found: false };
  const value: unknown = Reflect.apply(parsed.data, target, args);
  return { found: true, value };
}

/**
 * Parses an incoming RPC message from untrusted postMessage data using a strict
 * discriminated union schema.
 * 엄격한 판별 유니언 스키마를 사용해 신뢰할 수 없는 postMessage 데이터에서
 * 들어오는 RPC 메시지를 파싱함.
 *
 * @param value - Untrusted message payload. 신뢰할 수 없는 메시지 페이로드.
 * @returns Parsed incoming RPC message, or null when malformed. 파싱된 수신 RPC 메시지, 잘못되면 null.
 */
export function parseRpcMessage(value: unknown): IncomingRpcMessage | null {
  const parsed = incomingRpcMessageSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Parses an iframe execution-result message, or returns null.
 * iframe 실행 결과 메시지를 파싱하고, 해당이 아니면 null을 반환함.
 *
 * @param value - Untrusted message payload. 신뢰할 수 없는 메시지 페이로드.
 * @returns Parsed execution result, or null. 파싱된 실행 결과, 해당이 아니면 null.
 */
export function parseExecResult(value: unknown): ExecResultMessage | null {
  const parsed = execResultSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
