import { z } from "zod";
import {
  describeBoundaryError,
  nonEmptyErrorMessageObjectSchema,
} from "@risuai/protocol/boundaries/error.ts";
import type {
  BodyIntercepterCallback,
  GlobalFetchArgs,
} from "../../boundaries/network";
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
import { serializeStorageValue } from "./value";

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

export const streamPortControlSchema = z.strictObject({
  cancel: z.boolean().optional(),
  pull: z.boolean().optional(),
});

export type RemoteRef = z.infer<typeof remoteRefSchema>;
export type CallbackRef = z.infer<typeof callbackRefSchema>;
export type AbortSignalRef = z.infer<typeof abortSignalRefSchema>;
export type StreamPortRef = z.infer<typeof streamPortRefSchema>;

/**
 * Opaque nominal wrapper for untrusted or structured-cloneable values crossing the Plugin V3 sandbox boundary.
 * Plugin V3 샌드박스 경계를 통과하는 신뢰할 수 없거나 구조화 복제 가능한 값을 감싸는 불투명 래퍼.
 */
export class OpaqueRpcValue {
  readonly #raw: unknown;

  constructor(raw: unknown) {
    this.#raw = raw;
  }

  /** Extracts the wrapped boundary value for internal boundary helpers. 경계 내부 헬퍼용으로 감싼 값을 꺼냄. */
  static read(value: OpaqueRpcValue): unknown {
    return value.#raw;
  }
}

/**
 * Wraps an arbitrary boundary value into an {@link OpaqueRpcValue}.
 * 임의의 경계 값을 {@link OpaqueRpcValue}로 감쌈.
 *
 * @param value - Raw value at the RPC boundary. RPC 경계의 원시 값.
 * @returns Opaque handle. 불투명 핸들.
 */
export function wrapRpcValue(value: unknown): OpaqueRpcValue {
  return value instanceof OpaqueRpcValue ? value : new OpaqueRpcValue(value);
}

/**
 * Unwraps an {@link OpaqueRpcValue} back to its raw boundary value.
 * {@link OpaqueRpcValue}에서 원시 경계 값을 꺼냄.
 *
 * @param value - Opaque handle or plain value. 불투명 핸들 또는 일반 값.
 * @returns Raw underlying value. 내부 원시 값.
 */
export function unwrapRpcValue(value: unknown): unknown {
  return value instanceof OpaqueRpcValue ? OpaqueRpcValue.read(value) : value;
}

/** Union of every host class instance marked `REMOTE_REQUIRED`. */
export type RemoteInstance =
  | SafeElement
  | SafeDocument
  | SafeElementArray
  | SafeMutationRecordArray
  | SafeMutationRecord
  | SafeMutationObserver
  | SafeLocalPluginStorage;

/** Concrete non-recursive argument value passed from host to guest callbacks. 호스트에서 게스트 콜백으로 전달되는 비재귀 인자 값. */
export type RpcCallbackArg =
  | string
  | number
  | boolean
  | null
  | undefined
  | object
  | OpaqueRpcValue;

/** Callback function invoked by the host into the plugin guest. 호스트가 플러그인 게스트로 호출하는 콜백 함수. */
export type CallbackFunction = (
  ...args: RpcCallbackArg[]
) => Promise<OpaqueRpcValue | undefined>;

/** Value handled inside host RPC dispatch after ref deserialization. 참조 역직렬화 후 호스트 RPC 디스패치에서 다루는 값. */
export type DeserializedRpcValue =
  | OpaqueRpcValue
  | CallbackFunction
  | RemoteInstance
  | AbortSignal;

export interface StreamPortMessage {
  done?: boolean;
  error?: string;
  value?: unknown;
}

export interface CallRootMessage {
  type: "CALL_ROOT";
  reqId: string;
  method: string;
  args?: OpaqueRpcValue[];
}

export interface CallInstanceMessage {
  type: "CALL_INSTANCE";
  reqId: string;
  id: string;
  method: string;
  args?: OpaqueRpcValue[];
}

export type CallMessage = CallRootMessage | CallInstanceMessage;

export interface CallbackReturnMessage {
  type: "CALLBACK_RETURN";
  reqId: string;
  error?: string;
  result?: OpaqueRpcValue;
}

export interface ReleaseInstanceMessage {
  type: "RELEASE_INSTANCE";
  id: string;
}

export interface AbortSignalMessage {
  type: "ABORT_SIGNAL";
  abortId: string;
}

export type IncomingRpcMessage =
  | CallRootMessage
  | CallInstanceMessage
  | CallbackReturnMessage
  | ReleaseInstanceMessage
  | AbortSignalMessage;

export interface ExecResultMessage {
  type: "EXEC_RESULT";
  reqId: string;
  error?: string;
  result?: OpaqueRpcValue;
}

/** Reads an own property value from a plain object. 일반 객체에서 자체 속성 값을 읽음. */
function readOwnProp(source: object, key: string): unknown {
  if (!Object.hasOwn(source, key)) return undefined;
  for (const [entryKey, entryValue] of Object.entries(source)) {
    if (entryKey === key) return entryValue;
  }
  return undefined;
}

/** Returns `value` when it is a plain object literal with `Object.prototype`. `Object.prototype`을 가진 일반 객체 리터럴이면 `value`를 반환함. */
function toPlainLiteralObject(value: unknown): object | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return Object.getPrototypeOf(value) === Object.prototype ? value : null;
}

/** Checks that every key of `source` is in `allowed`. `source`의 모든 키가 `allowed`에 속하는지 확인함. */
function hasOnlyKeys(source: object, allowed: ReadonlySet<string>): boolean {
  for (const key of Object.keys(source)) {
    if (!allowed.has(key)) return false;
  }
  return true;
}

/** Wraps an optional array property into `OpaqueRpcValue[]`. 선택적 배열 속성을 `OpaqueRpcValue[]`로 감쌈. */
function parseOptionalOpaqueArgs(
  rawArgs: unknown,
): { ok: true; args: OpaqueRpcValue[] | undefined } | { ok: false } {
  if (rawArgs === undefined) return { ok: true, args: undefined };
  if (!Array.isArray(rawArgs)) return { ok: false };
  return { ok: true, args: rawArgs.map((item) => wrapRpcValue(item)) };
}

const CALL_ROOT_KEYS = new Set(["type", "reqId", "method", "args"]);
const CALL_INSTANCE_KEYS = new Set(["type", "reqId", "id", "method", "args"]);
const CALLBACK_RETURN_KEYS = new Set(["type", "reqId", "error", "result"]);
const EXEC_RESULT_KEYS = new Set(["type", "reqId", "error", "result"]);
const STREAM_PORT_MSG_KEYS = new Set(["done", "error", "value"]);

const releaseInstanceSchema = z.strictObject({
  type: z.literal("RELEASE_INSTANCE"),
  id: z.string(),
});

const abortSignalSchema = z.strictObject({
  type: z.literal("ABORT_SIGNAL"),
  abortId: z.string(),
});

const callRootMetaSchema = z.object({
  type: z.literal("CALL_ROOT"),
  reqId: z.string(),
  method: z.string(),
});

const callInstanceMetaSchema = z.object({
  type: z.literal("CALL_INSTANCE"),
  reqId: z.string(),
  id: z.string(),
  method: z.string(),
});

const callbackReturnMetaSchema = z.object({
  type: z.literal("CALLBACK_RETURN"),
  reqId: z.string(),
  error: z.string().optional(),
});

const execResultMetaSchema = z.object({
  type: z.literal("EXEC_RESULT"),
  reqId: z.string(),
  error: z.string().optional(),
});

const streamPortMsgMetaSchema = z.object({
  done: z.boolean().optional(),
  error: z.string().optional(),
});

/** Parses a `CALL_ROOT` envelope. `CALL_ROOT` 봉투를 파싱함. */
function parseCallRoot(raw: object): CallRootMessage | null {
  if (!hasOnlyKeys(raw, CALL_ROOT_KEYS)) return null;
  const meta = callRootMetaSchema.safeParse(raw);
  if (!meta.success) return null;
  const args = parseOptionalOpaqueArgs(readOwnProp(raw, "args"));
  if (!args.ok) return null;
  return args.args !== undefined ? { ...meta.data, args: args.args } : meta.data;
}

/** Parses a `CALL_INSTANCE` envelope. `CALL_INSTANCE` 봉투를 파싱함. */
function parseCallInstance(raw: object): CallInstanceMessage | null {
  if (!hasOnlyKeys(raw, CALL_INSTANCE_KEYS)) return null;
  const meta = callInstanceMetaSchema.safeParse(raw);
  if (!meta.success) return null;
  const args = parseOptionalOpaqueArgs(readOwnProp(raw, "args"));
  if (!args.ok) return null;
  return args.args !== undefined ? { ...meta.data, args: args.args } : meta.data;
}

/** Parses a `CALLBACK_RETURN` envelope. `CALLBACK_RETURN` 봉투를 파싱함. */
function parseCallbackReturn(raw: object): CallbackReturnMessage | null {
  if (!hasOnlyKeys(raw, CALLBACK_RETURN_KEYS)) return null;
  const meta = callbackReturnMetaSchema.safeParse(raw);
  if (!meta.success) return null;
  const hasResult = Object.hasOwn(raw, "result");
  const rawResult = hasResult ? readOwnProp(raw, "result") : undefined;
  return rawResult !== undefined
    ? { ...meta.data, result: wrapRpcValue(rawResult) }
    : meta.data;
}

/**
 * Parses an incoming iframe `MessageEvent.data` payload into a typed {@link IncomingRpcMessage}.
 * 들어오는 iframe `MessageEvent.data` 페이로드를 타입 지정된 {@link IncomingRpcMessage}로 파싱함.
 *
 * @param data - Untrusted postMessage payload. 신뢰할 수 없는 postMessage 페이로드.
 * @returns Parsed RPC message, or `null` when unrecognized/invalid. 파싱된 RPC 메시지 또는 `null`.
 */
export function parseIncomingRpcMessage(
  data: unknown,
): IncomingRpcMessage | null {
  const raw = toPlainLiteralObject(data);
  if (!raw) return null;
  const type = readOwnProp(raw, "type");
  if (type === "CALL_ROOT") return parseCallRoot(raw);
  if (type === "CALL_INSTANCE") return parseCallInstance(raw);
  if (type === "CALLBACK_RETURN") return parseCallbackReturn(raw);
  if (type === "RELEASE_INSTANCE") {
    const parsed = releaseInstanceSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  }
  if (type === "ABORT_SIGNAL") {
    const parsed = abortSignalSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  }
  return null;
}

/**
 * Parses an `EXEC_RESULT` iframe reply payload.
 * `EXEC_RESULT` iframe 응답 페이로드를 파싱함.
 *
 * @param data - Untrusted postMessage payload. 신뢰할 수 없는 postMessage 페이로드.
 * @returns Parsed exec result message, or `null` when invalid. 파싱된 실행 결과 메시지 또는 `null`.
 */
export function parseExecResultMessage(
  data: unknown,
): ExecResultMessage | null {
  const raw = toPlainLiteralObject(data);
  if (!raw || !hasOnlyKeys(raw, EXEC_RESULT_KEYS)) return null;
  const meta = execResultMetaSchema.safeParse(raw);
  if (!meta.success) return null;
  const rawResult = readOwnProp(raw, "result");
  return rawResult !== undefined
    ? { ...meta.data, result: wrapRpcValue(rawResult) }
    : meta.data;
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
 * Reads a stream-port protocol message using strict envelope validation.
 * 엄격한 봉투 검증을 사용해 스트림 포트 프로토콜 메시지를 읽음.
 *
 * @param data - Port message payload. 포트 메시지 페이로드.
 * @returns Parsed stream message, or null when malformed. 파싱된 스트림 메시지, 잘못되면 null.
 */
export function parseStreamPortMessage(
  data: unknown,
): StreamPortMessage | null {
  const raw = toPlainLiteralObject(data);
  if (!raw || !hasOnlyKeys(raw, STREAM_PORT_MSG_KEYS)) return null;
  const meta = streamPortMsgMetaSchema.safeParse(raw);
  if (!meta.success) return null;
  const result: StreamPortMessage = {};
  if (meta.data.done === true) result.done = true;
  if (meta.data.error !== undefined) result.error = meta.data.error;
  if (Object.hasOwn(raw, "value")) result.value = readOwnProp(raw, "value");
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
  const parsed = nonEmptyErrorMessageObjectSchema.safeParse(error);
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
 * Validates one deserialized RPC argument or callback return value with a concrete Zod schema.
 * 역직렬화된 RPC 인자 또는 콜백 반환 값 하나를 구체 Zod 스키마로 검증함.
 *
 * @param arg - Deserialized RPC value (opaque or concrete). 역직렬화된 RPC 값.
 * @param schema - Concrete Zod schema. 구체 Zod 스키마.
 * @returns Validated domain value. 검증된 도메인 값.
 */
export function parseRpcArg<T>(
  arg: DeserializedRpcValue | undefined,
  schema: z.ZodType<T>,
): T {
  return schema.parse(unwrapRpcValue(arg));
}

/**
 * Safely parses one RPC value with a concrete Zod schema.
 * RPC 값 하나를 구체 Zod 스키마로 안전하게 파싱함.
 *
 * @param arg - Opaque or deserialized RPC value. 불투명 또는 역직렬화된 RPC 값.
 * @param schema - Concrete Zod schema. 구체 Zod 스키마.
 * @returns Zod safeParse result. Zod safeParse 결과.
 */
export function safeParseRpcArg<T>(
  arg: DeserializedRpcValue | undefined,
  schema: z.ZodType<T>,
): z.ZodSafeParseResult<T> {
  return schema.safeParse(unwrapRpcValue(arg));
}

/**
 * Decodes an optional serialized JSON string into an {@link OpaqueRpcValue} for plugin callbacks.
 * 플러그인 콜백용으로 선택적 직렬화 JSON 문자열을 {@link OpaqueRpcValue}로 디코딩함.
 *
 * @param jsonText - Serialized JSON string, or `undefined`. 직렬화된 JSON 문자열 또는 `undefined`.
 * @returns Wrapped RPC value, or `undefined`. 감싼 RPC 값 또는 `undefined`.
 */
export function parseJsonToRpcPayload(
  jsonText: string | undefined,
): OpaqueRpcValue | undefined {
  if (jsonText === undefined) return undefined;
  const raw: unknown = JSON.parse(jsonText);
  return wrapRpcValue(raw);
}

const registeredCallbackWrappers = new WeakMap<object, CallbackFunction>();

/**
 * Registers a host-created guest callback wrapper so it can be retrieved safely from nested options objects.
 * 중첩 옵션 객체에서 안전하게 조회할 수 있도록 호스트가 만든 게스트 콜백 래퍼를 등록함.
 *
 * @param wrapper - Guest callback wrapper created by `SandboxHost`. `SandboxHost`가 생성한 게스트 콜백 래퍼.
 * @returns The same callback wrapper. 동일한 콜백 래퍼.
 */
export function registerCallbackWrapper(
  wrapper: CallbackFunction,
): CallbackFunction {
  registeredCallbackWrappers.set(wrapper, wrapper);
  return wrapper;
}

/**
 * Extracts an optional `tokenizerFunc` callback property from a provider options RPC argument.
 * 제공자 옵션 RPC 인자에서 선택적 `tokenizerFunc` 콜백 속성을 추출함.
 *
 * @param arg - Deserialized options argument. 역직렬화된 옵션 인자.
 * @returns Callback function, or `undefined`. 콜백 함수 또는 `undefined`.
 */
export function readTokenizerCallback(
  arg: DeserializedRpcValue | undefined,
): CallbackFunction | undefined {
  const raw = unwrapRpcValue(arg);
  if (raw === null || typeof raw !== "object") return undefined;
  const fn = readOwnProp(raw, "tokenizerFunc");
  if (typeof fn !== "function") return undefined;
  return registeredCallbackWrappers.get(fn);
}

/**
 * Parses `risuFetch` arguments, validating known metadata with `metaSchema` and preserving opaque `body`.
 * `risuFetch` 인자를 파싱하여 알려진 메타데이터는 `metaSchema`로 검증하고 불투명 `body`를 보존함.
 *
 * @param arg - Deserialized RPC argument. 역직렬화된 RPC 인자.
 * @param metaSchema - Concrete metadata schema (without `body`). `body`를 제외한 구체 메타데이터 스키마.
 * @returns Validated `GlobalFetchArgs` or `undefined`. 검증된 `GlobalFetchArgs` 또는 `undefined`.
 */
export function parseGlobalFetchArgs(
  arg: DeserializedRpcValue | undefined,
  metaSchema: z.ZodType<Omit<GlobalFetchArgs, "body"> | undefined>,
): GlobalFetchArgs | undefined {
  const raw = unwrapRpcValue(arg);
  const parsed = metaSchema.parse(raw);
  if (!parsed) return undefined;
  if (raw !== null && typeof raw === "object" && Object.hasOwn(raw, "body")) {
    return { ...parsed, body: readOwnProp(raw, "body") };
  }
  return parsed;
}

/**
 * Parses a plugin `setDatabase` / `setDatabaseLite` payload, validating known fields and plain-object `pluginCustomStorage`.
 * 플러그인 `setDatabase`/`setDatabaseLite` 페이로드를 파싱하여 알려진 필드와 일반 객체 `pluginCustomStorage`를 검증함.
 *
 * @param arg - Deserialized RPC argument. 역직렬화된 RPC 인자.
 * @param schema - Concrete plugin database schema. 구체 플러그인 데이터베이스 스키마.
 * @returns Validated database patch. 검증된 데이터베이스 패치.
 */
export function parsePluginDatabaseArg<
  T extends { pluginCustomStorage?: object },
>(arg: DeserializedRpcValue | undefined, schema: z.ZodType<T>): T {
  const raw = unwrapRpcValue(arg);
  const parsed = schema.parse(raw);
  if (
    raw !== null &&
    typeof raw === "object" &&
    Object.hasOwn(raw, "pluginCustomStorage")
  ) {
    const rawStorage = readOwnProp(raw, "pluginCustomStorage");
    if (rawStorage !== undefined) {
      const plain = toPlainLiteralObject(rawStorage);
      if (!plain) {
        throw new TypeError("pluginCustomStorage must be a plain object");
      }
      return { ...parsed, pluginCustomStorage: plain };
    }
  }
  return parsed;
}

/**
 * Wraps a plugin body interceptor callback for registration in `bodyIntercepterStore`.
 * `bodyIntercepterStore` 등록을 위해 플러그인 본문 인터셉터 콜백을 래핑함.
 *
 * @param callback - Plugin body interceptor callback receiving an opaque body handle. 불투명 본문 핸들을 받는 플러그인 본문 인터셉터 콜백.
 * @returns Network-layer `BodyIntercepterCallback`. 네트워크 계층 `BodyIntercepterCallback`.
 */
export function createBodyInterceptorBridge(
  callback: (
    body: OpaqueRpcValue,
    type: string,
  ) =>
    | OpaqueRpcValue
    | undefined
    | void
    | Promise<OpaqueRpcValue | undefined | void>,
): BodyIntercepterCallback {
  return async (body, type) => {
    const result = await callback(wrapRpcValue(body), type);
    return unwrapRpcValue(result);
  };
}

/**
 * Serializes an opaque plugin storage value into a string (or `undefined` to delete).
 * 불투명 플러그인 저장소 값을 문자열(삭제 시 `undefined`)로 직렬화함.
 *
 * @param value - Opaque value from plugin RPC. 플러그인 RPC의 불투명 값.
 * @returns Serialized string, or `undefined`. 직렬화된 문자열 또는 `undefined`.
 */
export function serializeOpaqueStorageValue(
  value: OpaqueRpcValue | undefined,
): string | undefined {
  return serializeStorageValue(unwrapRpcValue(value));
}

/**
 * Writes an opaque RPC value into a `localforage`-compatible plugin storage instance.
 * 불투명 RPC 값을 `localforage` 호환 플러그인 저장소 인스턴스에 기록함.
 *
 * @param storage - Backing storage instance. 백업 저장소 인스턴스.
 * @param key - Prefixed storage key. 접두사가 붙은 저장소 키.
 * @param value - Deserialized RPC value to persist. 저장할 역직렬화된 RPC 값.
 */
export async function writeOpaqueLocalPluginStorage(
  storage: { setItem(key: string, value: unknown): Promise<unknown> },
  key: string,
  value: DeserializedRpcValue | undefined,
): Promise<void> {
  await storage.setItem(key, unwrapRpcValue(value));
}

/**
 * Coerces a deserialized RPC argument to an {@link OpaqueRpcValue} for passthrough storage/channel APIs.
 * 패스스루 저장소/채널 API를 위해 역직렬화된 RPC 인자를 {@link OpaqueRpcValue}로 정규화함.
 *
 * @param arg - Deserialized RPC value. 역직렬화된 RPC 값.
 * @returns Opaque handle, or `undefined` when absent. 불투명 핸들, 없으면 `undefined`.
 */
export function toOpaqueRpcValue(
  arg: DeserializedRpcValue | undefined,
): OpaqueRpcValue | undefined {
  if (arg === undefined) return undefined;
  return arg instanceof OpaqueRpcValue ? arg : wrapRpcValue(arg);
}

/**
 * Replaces top-level `ABORT_SIGNAL_REF` values in a plain-object RPC argument with live `AbortSignal`s.
 * 일반 객체 RPC 인자의 최상위 `ABORT_SIGNAL_REF` 값을 실제 `AbortSignal`로 치환함.
 *
 * @param arg - Opaque RPC argument. 불투명 RPC 인자.
 * @param resolveAbort - Factory turning one `AbortSignalRef` into an `AbortSignal`. `AbortSignalRef`를 `AbortSignal`로 바꾸는 팩토리.
 * @returns Original or cloned argument wrapped as {@link OpaqueRpcValue}. 원본 또는 복제된 인자를 감싼 {@link OpaqueRpcValue}.
 */
export function hydrateAbortRefsInRpcArg(
  arg: OpaqueRpcValue,
  resolveAbort: (ref: AbortSignalRef) => AbortSignal,
): DeserializedRpcValue {
  const raw = unwrapRpcValue(arg);
  const direct = abortSignalRefSchema.safeParse(raw);
  if (direct.success) return resolveAbort(direct.data);

  const plain = toPlainLiteralObject(raw);
  if (!plain) return arg;
  let replaced: object | null = null;
  for (const [key, entryValue] of Object.entries(plain)) {
    const parsed = abortSignalRefSchema.safeParse(entryValue);
    if (!parsed.success) continue;
    replaced ??= { ...plain };
    replaced = { ...replaced, [key]: resolveAbort(parsed.data) };
  }
  return replaced ? wrapRpcValue(replaced) : arg;
}

/**
 * Converts one host callback argument into its structured-cloneable postMessage wire form.
 * 호스트 콜백 인자 하나를 구조화 복제 가능한 postMessage 전송 형태로 변환함.
 *
 * @param arg - Callback argument from host code. 호스트 코드의 콜백 인자.
 * @param registerAbort - Registers an `AbortSignal` and returns its wire ref. `AbortSignal`을 등록하고 와이어 참조를 반환함.
 * @param registerRemote - Registers a `RemoteInstance` and returns its wire ref. `RemoteInstance`를 등록하고 와이어 참조를 반환함.
 * @returns Structured-cloneable wire value. 구조화 복제 가능한 와이어 값.
 */
export function prepareCallbackArgForWire(
  arg: RpcCallbackArg,
  registerAbort: (signal: AbortSignal) => AbortSignalRef,
  registerRemote: (instance: RemoteInstance) => RemoteRef,
): OpaqueRpcValue {
  const raw = unwrapRpcValue(arg);
  if (raw instanceof AbortSignal) return wrapRpcValue(registerAbort(raw));
  const remote = extractRemoteInstance(raw);
  if (remote) return wrapRpcValue(registerRemote(remote));
  return wrapRpcValue(raw);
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
      stream: WritableStream | TransformStream;
    }
  | { kind: "payload"; payload: OpaqueRpcValue };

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
  return { kind: "payload", payload: wrapRpcValue(unwrapRpcValue(value)) };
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
