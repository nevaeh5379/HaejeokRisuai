import { z } from "zod";
import {
  describePluginError,
  OpaqueRpcValue,
  parseStreamPortMessage,
  streamPortControlSchema,
  streamPortRefSchema,
  unwrapRpcValue,
  wrapRpcValue,
  type StreamPortRef,
} from "./rpc";

const BLOCKED_OBJECT_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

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
  value: WritableStream | TransformStream;
};

export type CallbackStreamsWrapper =
  | CallbackStreamsResponse
  | CallbackStreamsOther;

export interface StreamPortResult {
  result: unknown;
  ports: MessagePort[];
  cleanups: (() => void)[];
}

/**
 * Adapts an unknown-chunk `ReadableStream` from plugin RPC into a `ReadableStream<string>`.
 * 플러그인 RPC에서 받은 미확인 청크 `ReadableStream`을 `ReadableStream<string>`으로 변환함.
 *
 * @param stream - Source readable stream from plugin callback. 플러그인 콜백의 원본 읽기 스트림.
 * @returns Readable stream emitting string chunks. 문자열 청크를 방출하는 읽기 스트림.
 */
export function toStringReadableStream(
  stream: ReadableStream<unknown>,
): ReadableStream<string> {
  const decoder = new TextDecoder();
  return stream.pipeThrough(
    new TransformStream<unknown, string>({
      transform(chunk, controller) {
        if (typeof chunk === "string") {
          controller.enqueue(chunk);
        } else if (chunk instanceof Uint8Array) {
          controller.enqueue(decoder.decode(chunk, { stream: true }));
        } else if (typeof chunk === "number" || typeof chunk === "boolean") {
          controller.enqueue(String(chunk));
        } else if (chunk !== null && chunk !== undefined) {
          controller.enqueue(JSON.stringify(chunk));
        }
      },
      flush(controller) {
        const tail = decoder.decode();
        if (tail) controller.enqueue(tail);
      },
    }),
  );
}

/** Checks whether a value is a plain object literal with `Object.prototype`. `Object.prototype`을 가진 일반 객체 리터럴인지 확인함. */
function isPlainLiteralObject(value: object): boolean {
  return (
    !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype
  );
}

/**
 * Checks whether a value can be transferred over postMessage as-is.
 * 값이 postMessage로 그대로 전달 가능한지 확인함.
 */
function isTransferable(obj: object): boolean {
  if (
    obj instanceof ArrayBuffer ||
    obj instanceof MessagePort ||
    obj instanceof ImageBitmap ||
    obj instanceof WritableStream ||
    obj instanceof TransformStream
  ) {
    return true;
  }
  return (
    typeof OffscreenCanvas !== "undefined" && obj instanceof OffscreenCanvas
  );
}

const callbackResponseInitSchema = z.strictObject({
  status: z.number(),
  statusText: z.string(),
  headers: z.array(z.tuple([z.string(), z.string()])),
});

/** Parses a `Response` callback-stream wrapper envelope. `Response` 콜백 스트림 래퍼 봉투를 파싱함. */
function parseResponseStreamsWrapper(
  value: { value: unknown; init?: unknown },
): CallbackStreamsResponse | null {
  const init = callbackResponseInitSchema.safeParse(value.init);
  if (!init.success) return null;
  const streamValue =
    value.value instanceof ReadableStream
      ? value.value
      : (streamPortRefSchema.safeParse(value.value).data ?? null);
  return {
    __type: "CALLBACK_STREAMS",
    __specialType: "Response",
    value: streamValue,
    init: init.data,
  };
}

const callbackStreamsTagSchema = z.object({
  __type: z.literal("CALLBACK_STREAMS"),
  __specialType: z.enum(["Response", "none"]),
});

/** Reads an own property value from a plain object. 일반 객체에서 자체 속성 값을 읽음. */
function readOwnProp(source: object, key: string): unknown {
  if (!Object.hasOwn(source, key)) return undefined;
  for (const [entryKey, entryValue] of Object.entries(source)) {
    if (entryKey === key) return entryValue;
  }
  return undefined;
}

/** Returns a callback-stream wrapper when `value` matches that protocol envelope. `value`가 콜백 스트림 래퍼 프로토콜 봉투이면 그대로 반환함. */
function readCallbackStreamsWrapper(
  value: unknown,
): CallbackStreamsWrapper | null {
  if (value === null || typeof value !== "object") return null;
  const tag = callbackStreamsTagSchema.safeParse(value);
  if (!tag.success) return null;
  const innerValue = readOwnProp(value, "value");
  if (tag.data.__specialType === "Response") {
    return parseResponseStreamsWrapper({
      value: innerValue,
      init: readOwnProp(value, "init"),
    });
  }
  if (
    innerValue instanceof WritableStream ||
    innerValue instanceof TransformStream
  ) {
    return {
      __type: "CALLBACK_STREAMS",
      __specialType: "none",
      value: innerValue,
    };
  }
  return null;
}

/** Collects transferables from arrays and plain objects recursively. 배열과 일반 객체에서 전달 가능한 값을 재귀적으로 수집함. */
function collectFromContainer(
  obj: unknown,
  transferables: Transferable[],
): void {
  if (Array.isArray(obj)) {
    for (const item of obj) collectTransferables(item, transferables);
    return;
  }
  if (obj === null || typeof obj !== "object") return;
  const wrapper = readCallbackStreamsWrapper(obj);
  if (wrapper) {
    if (wrapper.value) collectTransferables(wrapper.value, transferables);
    return;
  }
  if (isPlainLiteralObject(obj)) {
    for (const [, value] of Object.entries(obj)) {
      collectTransferables(value, transferables);
    }
  }
}

/**
 * Collects transferable values from a value graph for postMessage.
 * postMessage를 위해 값 그래프에서 전달 가능한 값을 수집함.
 *
 * @param obj - Value graph to traverse. 순회할 값 그래프.
 * @param transferables - Accumulator receiving transferables. 전달 가능한 값을 받는 누적기.
 * @returns The accumulator with transferables appended. 전달 가능한 값이 추가된 누적기.
 */
export function collectTransferables(
  obj: unknown,
  transferables: Transferable[] = [],
): Transferable[] {
  const raw = unwrapRpcValue(obj);
  if (!raw || typeof raw !== "object") return transferables;
  if (isTransferable(raw)) {
    transferables.push(raw);
    return transferables;
  }
  if (ArrayBuffer.isView(raw) && raw.buffer instanceof ArrayBuffer) {
    transferables.push(raw.buffer);
    return transferables;
  }
  collectFromContainer(raw, transferables);
  return transferables;
}

/** Pumps a readable stream to a message port honouring pull credits. pull 크레딧을 지키며 읽기 가능한 스트림을 메시지 포트로 펌핑함. */
async function pumpStream(state: {
  reader: ReadableStreamDefaultReader;
  port: MessagePort;
  credits: number;
  reading: boolean;
  finished: boolean;
  finish: () => void;
}): Promise<void> {
  const isFinished = (): boolean => state.finished;
  if (state.reading || isFinished()) return;
  state.reading = true;
  try {
    while (state.credits > 0 && !isFinished()) {
      state.credits -= 1;
      const chunk: ReadableStreamReadResult<unknown> = await state.reader.read();
      if (isFinished()) return;
      if (chunk.done) {
        state.port.postMessage({ done: true });
        state.finish();
        return;
      }
      state.port.postMessage({ done: false, value: chunk.value });
    }
  } catch (error) {
    try {
      state.port.postMessage({
        done: true,
        error: describePluginError(error, "Unknown error"),
      });
    } catch (ignored) {
      void ignored;
    }
    state.finish();
  } finally {
    state.reading = false;
  }
}

/** Bridges one readable stream over a message channel. 읽기 가능한 스트림 하나를 메시지 채널로 브리지함. */
function bridgeReadableStream(
  value: unknown,
  ports: MessagePort[],
  cleanups: (() => void)[],
  activeCleanups: Set<() => void>,
): unknown {
  if (!(value instanceof ReadableStream)) return value;
  const channel = new MessageChannel();
  ports.push(channel.port2);
  const reader = value.getReader();
  const state = {
    reader,
    port: channel.port1,
    credits: 0,
    reading: false,
    finished: false,
    finish: () => {
      state.finished = true;
      channel.port1.onmessage = null;
      channel.port1.close();
      activeCleanups.delete(cleanup);
    },
  };
  function cleanup(): void {
    void reader.cancel().catch(() => {
      return;
    });
    state.finish();
  }
  activeCleanups.add(cleanup);
  cleanups.push(cleanup);
  channel.port1.onmessage = (event: MessageEvent) => {
    const parsed = streamPortControlSchema.safeParse(event.data);
    if (!parsed.success) return;
    if (parsed.data.cancel === true) {
      void reader.cancel().catch(() => {
        return;
      });
      state.finish();
      return;
    }
    if (parsed.data.pull === true) {
      state.credits += 1;
      void pumpStream(state);
    }
  };
  return { __type: "STREAM_PORT" as const, portIndex: ports.length - 1 };
}

/** Replaces a Response callback-stream wrapper's readable body with a stream-port ref. Response 콜백 스트림 래퍼의 읽기 스트림 본문을 스트림 포트 참조로 바꿈. */
function replaceCallbackStreamsWrapper(
  wrapper: CallbackStreamsWrapper,
  ports: MessagePort[],
  cleanups: (() => void)[],
  activeCleanups: Set<() => void>,
): CallbackStreamsWrapper {
  if (
    wrapper.__specialType !== "Response" ||
    !(wrapper.value instanceof ReadableStream)
  ) {
    return wrapper;
  }
  const bridged = bridgeReadableStream(
    wrapper.value,
    ports,
    cleanups,
    activeCleanups,
  );
  const portRef = streamPortRefSchema.safeParse(bridged);
  return {
    ...wrapper,
    value: portRef.success ? portRef.data : wrapper.value,
  };
}

/**
 * Replaces readable streams in a result with stream-port references.
 * 결과 안의 읽기 가능한 스트림을 스트림 포트 참조로 바꿈.
 *
 * @param obj - Result value to transform. 변환할 결과 값.
 * @param activeCleanups - Global registry of active stream cleanups. 활성 스트림 정리 콜백 전역 레지스트리.
 * @returns Transformed result together with ports and cleanups. 변환된 결과와 포트, 정리 콜백.
 */
export function replaceStreamsWithPorts(
  obj: unknown,
  activeCleanups: Set<() => void>,
): StreamPortResult {
  const raw = unwrapRpcValue(obj);
  const ports: MessagePort[] = [];
  const cleanups: (() => void)[] = [];
  if (!raw || typeof raw !== "object") return { result: raw, ports, cleanups };
  const wrapper = readCallbackStreamsWrapper(raw);
  if (wrapper) {
    return {
      result: replaceCallbackStreamsWrapper(
        wrapper,
        ports,
        cleanups,
        activeCleanups,
      ),
      ports,
      cleanups,
    };
  }
  if (raw instanceof ReadableStream) {
    return {
      result: bridgeReadableStream(raw, ports, cleanups, activeCleanups),
      ports,
      cleanups,
    };
  }
  if (!isPlainLiteralObject(raw)) return { result: raw, ports, cleanups };
  let out: object = {};
  for (const [key, value] of Object.entries(raw)) {
    if (BLOCKED_OBJECT_KEYS.has(key)) continue;
    out = { ...out, [key]: bridgeReadableStream(value, ports, cleanups, activeCleanups) };
  }
  return { result: out, ports, cleanups };
}

/** Safely resolves a transferred MessagePort by validated integer index. 검증된 정수 인덱스로 전달된 MessagePort를 안전하게 조회함. */
function resolveStreamPort(
  ref: StreamPortRef,
  ports: readonly MessagePort[],
): MessagePort {
  if (
    !Number.isInteger(ref.portIndex) ||
    ref.portIndex < 0 ||
    ref.portIndex >= ports.length
  ) {
    throw new Error(`Stream port at index ${ref.portIndex} not received`);
  }
  const port = ports.at(ref.portIndex);
  if (!(port instanceof MessagePort)) {
    throw new Error(
      `Stream port at index ${ref.portIndex} is not a MessagePort`,
    );
  }
  return port;
}

/** Recreates one readable stream from a received message port. 받은 메시지 포트에서 읽기 가능한 스트림 하나를 다시 만듦. */
function reconstructStreamValue(
  value: unknown,
  ports: readonly MessagePort[],
  activeCleanups: Set<() => void>,
): unknown {
  const ref = streamPortRefSchema.safeParse(value);
  if (!ref.success) return value;
  const port = resolveStreamPort(ref.data, ports);
  let cleanup: (() => void) | null = null;
  const unregister = (): void => {
    if (cleanup) {
      activeCleanups.delete(cleanup);
      cleanup = null;
    }
  };
  return new ReadableStream({
    start(controller) {
      port.onmessage = (event: MessageEvent) => {
        const data = parseStreamPortMessage(event.data);
        if (!data) return;
        if (data.done) {
          if (data.error) controller.error(new Error(data.error));
          else controller.close();
          port.onmessage = null;
          port.close();
          unregister();
        } else {
          controller.enqueue(data.value);
        }
      };
      cleanup = () => {
        controller.error(new Error("Sandbox terminated"));
        port.onmessage = null;
        port.close();
      };
      activeCleanups.add(cleanup);
    },
    pull() {
      port.postMessage({ pull: true });
    },
    cancel() {
      port.postMessage({ cancel: true });
      port.onmessage = null;
      port.close();
      unregister();
    },
  });
}

/**
 * Reconstructs readable streams from stream-port references.
 * 스트림 포트 참조에서 읽기 가능한 스트림을 다시 만듦.
 *
 * @param obj - Value containing stream-port references. 스트림 포트 참조를 담은 값.
 * @param ports - Received ports by index. 인덱스별 받은 포트.
 * @param activeCleanups - Global registry of active stream cleanups. 활성 스트림 정리 콜백 전역 레지스트리.
 * @returns Value with streams reconstructed. 스트림이 다시 만들어진 값.
 */
export function reconstructStreamsFromPorts(
  obj: OpaqueRpcValue | undefined,
  ports: readonly MessagePort[],
  activeCleanups: Set<() => void>,
): OpaqueRpcValue | undefined {
  if (obj === undefined) return undefined;
  const raw = unwrapRpcValue(obj);
  if (!raw || typeof raw !== "object") return obj;
  if (streamPortRefSchema.safeParse(raw).success) {
    return wrapRpcValue(reconstructStreamValue(raw, ports, activeCleanups));
  }
  if (!isPlainLiteralObject(raw)) return obj;
  let out: object = {};
  for (const [key, value] of Object.entries(raw)) {
    if (BLOCKED_OBJECT_KEYS.has(key)) continue;
    out = { ...out, [key]: reconstructStreamValue(value, ports, activeCleanups) };
  }
  return wrapRpcValue(out);
}

/**
 * Sends a structured message to a sandboxed `srcdoc` plugin iframe.
 * Sandboxed `srcdoc` iframes always have an opaque `null` origin, so `"*"` is the
 * only valid `targetOrigin` per the HTML messaging specification.
 * 샌드박스된 `srcdoc` 플러그인 iframe으로 구조화 메시지를 전송함.
 * 샌드박스 `srcdoc` iframe은 항상 불투명한 `null` 출처를 가지므로 HTML 메시징 규격상 `"*"`만 유효함.
 */
function postToSandboxedIframe(
  target: Window | null | undefined,
  message: object,
  transferables: Transferable[],
): void {
  target?.postMessage(message, "*", transferables); // NOSONAR
}

/**
 * Posts a callback invocation message to the plugin iframe with transferable buffers.
 * 전달 가능한 버퍼와 함께 플러그인 iframe으로 콜백 호출 메시지를 전송함.
 */
export function postInvokeCallbackMessage(
  target: Window | null | undefined,
  payload: { id: string; reqId: string; args: readonly OpaqueRpcValue[] },
): void {
  const wireArgs = payload.args.map((arg) => unwrapRpcValue(arg));
  const transferables = collectTransferables(wireArgs);
  postToSandboxedIframe(
    target,
    {
      type: "INVOKE_CALLBACK" as const,
      id: payload.id,
      reqId: payload.reqId,
      args: wireArgs,
    },
    transferables,
  );
}

/**
 * Posts a host RPC call response message to the plugin iframe.
 * 플러그인 iframe으로 호스트 RPC 호출 응답 메시지를 전송함.
 */
export function postRpcCallResponse(
  target: Window | null | undefined,
  response: {
    type: "RESPONSE";
    reqId: string;
    result?: unknown;
    error?: string;
    databaseSnapshot?: boolean;
  },
  transferables: Transferable[],
): void {
  postToSandboxedIframe(target, response, transferables);
}
