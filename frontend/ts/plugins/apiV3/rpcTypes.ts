import type { SnapshotOperation } from "./databaseTransfer";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";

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

export type MsgType =
  | "CALL_ROOT"
  | "CALL_INSTANCE"
  | "INVOKE_CALLBACK"
  | "CALLBACK_RETURN"
  | "RESPONSE"
  | "DATABASE_PART"
  | "RELEASE_INSTANCE"
  | "ABORT_SIGNAL";

export interface RemoteRef {
  __type: "REMOTE_REF";
  id: string;
}

export interface CallbackRef {
  __type: "CALLBACK_REF";
  id: string;
}

export interface AbortSignalRef {
  __type: "ABORT_SIGNAL_REF";
  abortId: string;
  aborted: boolean;
}

export interface StreamPortRef {
  __type: "STREAM_PORT";
  portIndex: number;
}

export interface RpcMessage {
  type: MsgType;
  reqId?: string;
  id?: string;
  method?: string;
  args?: ApiArgument[];
  result?: unknown;
  error?: string;
  abortId?: string;
  databaseSnapshot?: boolean;
  databaseOps?: SnapshotOperation[];
}

export type MethodCallResult =
  | { found: true; value: unknown }
  | { found: false };

const MSG_TYPE_LOOKUP: { [key: string]: MsgType } = {
  CALL_ROOT: "CALL_ROOT",
  CALL_INSTANCE: "CALL_INSTANCE",
  INVOKE_CALLBACK: "INVOKE_CALLBACK",
  CALLBACK_RETURN: "CALLBACK_RETURN",
  RESPONSE: "RESPONSE",
  DATABASE_PART: "DATABASE_PART",
  RELEASE_INSTANCE: "RELEASE_INSTANCE",
  ABORT_SIGNAL: "ABORT_SIGNAL",
};

function copyOptionalMessageFields(message: RpcMessage, value: object): void {
  const reqId = optionalStringField(value, "reqId");
  if (reqId !== undefined) message.reqId = reqId;
  const id = optionalStringField(value, "id");
  if (id !== undefined) message.id = id;
  const method = optionalStringField(value, "method");
  if (method !== undefined) message.method = method;
  const error = optionalStringField(value, "error");
  if (error !== undefined) message.error = error;
  const abortId = optionalStringField(value, "abortId");
  if (abortId !== undefined) message.abortId = abortId;
  const databaseSnapshot = objectProperty(value, "databaseSnapshot");
  if (typeof databaseSnapshot === "boolean") {
    message.databaseSnapshot = databaseSnapshot;
  }
}

/**
 * Creates a random identifier with the given prefix.
 * 주어진 접두사로 무작위 식별자를 만듭니다.
 *
 * @param prefix - Prefix placed before the random suffix.
 * @returns Identifier string.
 * @param prefix - 무작위 접미사 앞에 붙일 접두사입니다.
 * @returns 식별자 문자열입니다.
 */
export function createRandomId(prefix: string): string {
  return prefix + Math.random().toString(36).substring(2);
}

/**
 * Describes a thrown value as a readable error message.
 * 던져진 값을 읽기 쉬운 오류 메시지로 설명합니다.
 *
 * @param error - Thrown value to describe.
 * @param fallback - Message used when the value has no message.
 * @returns Error message string.
 * @param error - 설명할 던져진 값입니다.
 * @param fallback - 메시지가 없을 때 사용할 메시지입니다.
 * @returns 오류 메시지 문자열입니다.
 */
export function describeError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  if (error && typeof error === "object") {
    const message = objectProperty(error, "message");
    if (typeof message === "string" && message) return message;
  }
  if (error) return String(error);
  return fallback;
}

/**
 * Reads an own property value, invoking getters safely.
 * 게터를 안전하게 호출하며 자체 속성의 값을 읽습니다.
 *
 * @param value - Object whose own property is read.
 * @param key - Own property key to read.
 * @returns Property value, or undefined when absent.
 * @param value - 자체 속성을 읽을 객체입니다.
 * @param key - 읽을 자체 속성 키입니다.
 * @returns 속성 값, 없으면 undefined입니다.
 */
function ownPropertyValue(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor) return undefined;
  if (descriptor.get) return Reflect.apply(descriptor.get, value, []);
  return descriptor.value;
}

/**
 * Returns entries for plain objects, or null for other values.
 * 일반 객체의 항목을 반환하고, 그 외 값이면 null을 반환합니다.
 *
 * @param value - Value to inspect.
 * @returns Key/value entries for a plain object, otherwise null.
 * @param value - 검사할 값입니다.
 * @returns 일반 객체의 키/값 항목, 그 외이면 null입니다.
 */
export function plainObjectEntries(value: unknown): [string, DynamicValue][] | null {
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
 * 콜백 참조 마커를 파싱하고, 해당이 아니면 null을 반환합니다.
 *
 * @param value - Value to parse.
 * @returns Parsed callback reference, or null.
 * @param value - 파싱할 값입니다.
 * @returns 파싱된 콜백 참조, 해당이 아니면 null입니다.
 */
export function parseCallbackRef(value: unknown): CallbackRef | null {
  if (!value || typeof value !== "object") return null;
  if (objectProperty(value, "__type") !== "CALLBACK_REF") return null;
  const id = objectProperty(value, "id");
  return typeof id === "string" ? { __type: "CALLBACK_REF", id } : null;
}

/**
 * Parses a remote-instance reference marker, or returns null.
 * 원격 인스턴스 참조 마커를 파싱하고, 해당이 아니면 null을 반환합니다.
 *
 * @param value - Value to parse.
 * @returns Parsed remote reference, or null.
 * @param value - 파싱할 값입니다.
 * @returns 파싱된 원격 참조, 해당이 아니면 null입니다.
 */
export function parseRemoteRef(value: unknown): RemoteRef | null {
  if (!value || typeof value !== "object") return null;
  if (objectProperty(value, "__type") !== "REMOTE_REF") return null;
  const id = objectProperty(value, "id");
  return typeof id === "string" ? { __type: "REMOTE_REF", id } : null;
}

/**
 * Parses an abort-signal reference marker, or returns null.
 * AbortSignal 참조 마커를 파싱하고, 해당이 아니면 null을 반환합니다.
 *
 * @param value - Value to parse.
 * @returns Parsed abort-signal reference, or null.
 * @param value - 파싱할 값입니다.
 * @returns 파싱된 AbortSignal 참조, 해당이 아니면 null입니다.
 */
export function parseAbortSignalRef(value: unknown): AbortSignalRef | null {
  if (!value || typeof value !== "object") return null;
  if (objectProperty(value, "__type") !== "ABORT_SIGNAL_REF") return null;
  const abortId = objectProperty(value, "abortId");
  const aborted = objectProperty(value, "aborted");
  if (typeof abortId !== "string" || typeof aborted !== "boolean") return null;
  return { __type: "ABORT_SIGNAL_REF", abortId, aborted };
}

/**
 * Parses a stream-port reference marker, or returns null.
 * 스트림 포트 참조 마커를 파싱하고, 해당이 아니면 null을 반환합니다.
 *
 * @param value - Value to parse.
 * @returns Parsed stream-port reference, or null.
 * @param value - 파싱할 값입니다.
 * @returns 파싱된 스트림 포트 참조, 해당이 아니면 null입니다.
 */
export function parseStreamPortRef(value: unknown): StreamPortRef | null {
  if (!value || typeof value !== "object") return null;
  if (objectProperty(value, "__type") !== "STREAM_PORT") return null;
  const portIndex = objectProperty(value, "portIndex");
  if (typeof portIndex !== "number") return null;
  return { __type: "STREAM_PORT", portIndex };
}

/**
 * Checks whether a value is a host class instance requiring a remote ref.
 * 값이 원격 참조가 필요한 호스트 클래스 인스턴스인지 확인합니다.
 *
 * @param value - Value to inspect.
 * @returns True when the value is marked `REMOTE_REQUIRED`.
 * @param value - 검사할 값입니다.
 * @returns `REMOTE_REQUIRED` 표시가 있으면 true입니다.
 */
export function isRemoteRequired(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  return objectProperty(value, "__classType") === "REMOTE_REQUIRED";
}

/**
 * Invokes a named function property on a host object.
 * 호스트 객체의 이름 있는 함수 속성을 호출합니다.
 *
 * @param target - Object whose method is invoked.
 * @param name - Method name to invoke.
 * @param args - Arguments forwarded to the method.
 * @returns Found flag together with the return value, or not-found.
 * @param target - 메서드를 호출할 객체입니다.
 * @param name - 호출할 메서드 이름입니다.
 * @param args - 메서드로 전달할 인자입니다.
 * @returns 찾음 여부와 반환 값을 함께 반환하며, 없으면 찾지 못함입니다.
 */
export function invokeMethod(
  target: object,
  name: string,
  args: ApiArgument[],
): MethodCallResult {
  const candidate = objectProperty(target, name);
  if (typeof candidate !== "function") return { found: false };
  const value: unknown = Reflect.apply(candidate, target, args);
  return { found: true, value };
}

/**
 * Parses the `type` field of an RPC message, or returns null.
 * RPC 메시지의 `type` 필드를 파싱하고, 알 수 없으면 null을 반환합니다.
 *
 * @param value - Value to parse.
 * @returns Message type, or null.
 * @param value - 파싱할 값입니다.
 * @returns 메시지 유형, 알 수 없으면 null입니다.
 */
function parseMsgType(value: unknown): MsgType | null {
  if (typeof value !== "string") return null;
  if (!Object.hasOwn(MSG_TYPE_LOOKUP, value)) return null;
  return MSG_TYPE_LOOKUP[value];
}

/**
 * Parses an optional string field from a message object.
 * 메시지 객체에서 선택적 문자열 필드를 파싱합니다.
 *
 * @param value - Message object to read from.
 * @param key - Field name to read.
 * @returns String value, or undefined when absent or not a string.
 * @param value - 읽을 메시지 객체입니다.
 * @param key - 읽을 필드 이름입니다.
 * @returns 문자열 값, 없거나 문자열이 아니면 undefined입니다.
 */
function optionalStringField(value: object, key: string): string | undefined {
  const field = objectProperty(value, key);
  return typeof field === "string" ? field : undefined;
}

/**
 * Parses an incoming RPC message from untrusted postMessage data.
 * 신뢰할 수 없는 postMessage 데이터에서 들어오는 RPC 메시지를 파싱합니다.
 *
 * @param value - Untrusted message payload.
 * @returns Parsed RPC message, or null when malformed.
 * @param value - 신뢰할 수 없는 메시지 페이로드입니다.
 * @returns 파싱된 RPC 메시지, 잘못되면 null입니다.
 */
export function parseRpcMessage(value: unknown): RpcMessage | null {
  if (!value || typeof value !== "object") return null;
  const type = parseMsgType(objectProperty(value, "type"));
  if (!type) return null;
  const message: RpcMessage = { type };
  copyOptionalMessageFields(message, value);
  const args = objectProperty(value, "args");
  if (Array.isArray(args)) {
    message.args = args.map((arg: ApiArgument) => arg);
  }
  if (Object.hasOwn(value, "result")) {
    message.result = objectProperty(value, "result");
  }
  return message;
}

/**
 * Parses an iframe execution-result message, or returns null.
 * iframe 실행 결과 메시지를 파싱하고, 해당이 아니면 null을 반환합니다.
 *
 * @param value - Untrusted message payload.
 * @returns Parsed execution result, or null.
 * @param value - 신뢰할 수 없는 메시지 페이로드입니다.
 * @returns 파싱된 실행 결과, 해당이 아니면 null입니다.
 */
export function parseExecResult(value: unknown): {
  type: "EXEC_RESULT";
  reqId?: string;
  result?: unknown;
  error?: string;
} | null {
  if (!value || typeof value !== "object") return null;
  if (objectProperty(value, "type") !== "EXEC_RESULT") return null;
  const parsed: {
    type: "EXEC_RESULT";
    reqId?: string;
    result?: unknown;
    error?: string;
  } = { type: "EXEC_RESULT" };
  const reqId = optionalStringField(value, "reqId");
  if (reqId !== undefined) parsed.reqId = reqId;
  const error = optionalStringField(value, "error");
  if (error !== undefined) parsed.error = error;
  if (Object.prototype.hasOwnProperty.call(value, "result")) {
    parsed.result = objectProperty(value, "result");
  }
  return parsed;
}
