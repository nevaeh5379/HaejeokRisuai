import {
  describeError,
  parseStreamPortRef,
  plainObjectEntries,
  type DynamicValue,
  type StreamPortRef,
} from "./rpcTypes";

const BLOCKED_OBJECT_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

export interface StreamPortResult {
  result: unknown;
  ports: MessagePort[];
  cleanups: (() => void)[];
}

interface StreamPortMessage {
  done?: boolean;
  error?: string;
  value?: DynamicValue;
}

/**
 * Checks whether a value can be transferred over postMessage as-is.
 * 값이 postMessage로 그대로 전달 가능한지 확인함.
 *
 * @param obj - Value to inspect.
 * @returns True when the value is a transferable object.
 * @param obj - 검사할 값.
 * @returns 전달 가능한 객체이면 true.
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
  return typeof OffscreenCanvas !== "undefined" && obj instanceof OffscreenCanvas;
}

/**
 * Collects transferables from arrays and plain objects recursively.
 * 배열과 일반 객체에서 전달 가능한 값을 재귀적으로 수집함.
 *
 * @param obj - Container value to traverse.
 * @param transferables - Accumulator receiving transferables.
 * @param obj - 순회할 컨테이너 값.
 * @param transferables - 전달 가능한 값을 받는 누적기.
 */
function collectFromContainer(
  obj: object,
  transferables: Transferable[],
): void {
  if (Array.isArray(obj)) {
    for (const item of obj) collectTransferables(item, transferables);
    return;
  }
  const entries = plainObjectEntries(obj);
  if (entries) {
    for (const [, value] of entries) collectTransferables(value, transferables);
  }
}

/**
 * Collects transferable values from a value graph for postMessage.
 * postMessage를 위해 값 그래프에서 전달 가능한 값을 수집함.
 *
 * @param obj - Value graph to traverse.
 * @param transferables - Accumulator receiving transferables.
 * @returns The accumulator with transferables appended.
 * @param obj - 순회할 값 그래프.
 * @param transferables - 전달 가능한 값을 받는 누적기.
 * @returns 전달 가능한 값이 추가된 누적기.
 */
export function collectTransferables(
  obj: unknown,
  transferables: Transferable[] = [],
): Transferable[] {
  if (!obj || typeof obj !== "object") return transferables;
  if (isTransferable(obj)) {
    transferables.push(obj);
    return transferables;
  }
  if (ArrayBuffer.isView(obj) && obj.buffer instanceof ArrayBuffer) {
    transferables.push(obj.buffer);
    return transferables;
  }
  collectFromContainer(obj, transferables);
  return transferables;
}

/**
 * Reads a stream-port protocol message using own-property checks.
 * 자체 속성 검사를 사용해 스트림 포트 프로토콜 메시지를 읽음.
 *
 * @param data - Port message payload.
 * @returns Parsed stream message, or null when malformed.
 * @param data - 포트 메시지 페이로드.
 * @returns 파싱된 스트림 메시지, 잘못되면 null.
 */
function readStreamPortMessage(data: unknown): StreamPortMessage | null {
  if (!data || typeof data !== "object") return null;
  const parsed: StreamPortMessage = {};
  const descriptorDone = Object.getOwnPropertyDescriptor(data, "done");
  if (descriptorDone?.value === true) parsed.done = true;
  const descriptorError = Object.getOwnPropertyDescriptor(data, "error");
  if (typeof descriptorError?.value === "string") {
    parsed.error = descriptorError.value;
  }
  const descriptorValue = Object.getOwnPropertyDescriptor(data, "value");
  if (descriptorValue) parsed.value = descriptorValue.value;
  return parsed;
}

/**
 * Pumps a readable stream to a message port honouring pull credits.
 * pull 크레딧을 지키며 읽기 가능한 스트림을 메시지 포트로 펌핑함.
 *
 * @param state - Shared pump state for one bridged stream.
 * @returns Promise resolving when the pump drains or finishes.
 * @param state - 하나의 브리지된 스트림 공유 펌프 상태.
 * @returns 펌프가 비워지거나 끝나면 해결되는 Promise.
 */
async function pumpStream(state: {
  reader: ReadableStreamDefaultReader<DynamicValue>;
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
      const { done, value } = await state.reader.read();
      if (isFinished()) return;
      if (done) {
        state.port.postMessage({ done: true });
        state.finish();
        return;
      }
      state.port.postMessage({ done: false, value });
    }
  } catch (error) {
    try {
      state.port.postMessage({
        done: true,
        error: describeError(error, "Unknown error"),
      });
    } catch (ignored) {
      void ignored;
    }
    state.finish();
  } finally {
    state.reading = false;
  }
}

/**
 * Bridges one readable stream over a message channel.
 * 읽기 가능한 스트림 하나를 메시지 채널로 브리지함.
 *
 * @param value - Value that may be a readable stream.
 * @param ports - Accumulator receiving the far port.
 * @param cleanups - Accumulator receiving teardown callbacks.
 * @param activeCleanups - Global registry of active stream cleanups.
 * @returns Stream-port reference, or the original value.
 * @param value - 읽기 가능한 스트림일 수 있는 값.
 * @param ports - 반대쪽 포트를 받는 누적기.
 * @param cleanups - 정리 콜백을 받는 누적기.
 * @param activeCleanups - 활성 스트림 정리 콜백 전역 레지스트리.
 * @returns 스트림 포트 참조, 또는 원래 값.
 */
function bridgeReadableStream(
  value: unknown,
  ports: MessagePort[],
  cleanups: (() => void)[],
  activeCleanups: Set<() => void>,
  onStreamFinished?: () => void,
): unknown {
  if (!(value instanceof ReadableStream)) return value;
  const channel = new MessageChannel();
  ports.push(channel.port2);
  const reader = value.getReader();
  const state: {
    reader: ReadableStreamDefaultReader<DynamicValue>;
    port: MessagePort;
    credits: number;
    reading: boolean;
    finished: boolean;
    finish: () => void;
  } = {
    reader,
    port: channel.port1,
    credits: 0,
    reading: false,
    finished: false,
    finish: () => {
      if (state.finished) return;
      state.finished = true;
      channel.port1.onmessage = null;
      channel.port1.close();
      activeCleanups.delete(cleanup);
      onStreamFinished?.();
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
    const payload: DynamicValue = event.data;
    if (!payload || typeof payload !== "object") return;
    if (Object.getOwnPropertyDescriptor(payload, "cancel")?.value === true) {
      void reader.cancel().catch(() => {
        return;
      });
      state.finish();
      return;
    }
    if (Object.getOwnPropertyDescriptor(payload, "pull")?.value === true) {
      state.credits += 1;
      void pumpStream(state);
    }
  };
  return { __type: "STREAM_PORT" as const, portIndex: ports.length - 1 };
}

/**
 * Replaces readable streams in a result with stream-port references.
 * 결과 안의 읽기 가능한 스트림을 스트림 포트 참조로 바꿈.
 *
 * @param obj - Result value to transform.
 * @param activeCleanups - Global registry of active stream cleanups.
 * @returns Transformed result together with ports and cleanups.
 * @param obj - 변환할 결과 값.
 * @param activeCleanups - 활성 스트림 정리 콜백 전역 레지스트리.
 * @returns 변환된 결과와 포트, 정리 콜백.
 */
export function replaceStreamsWithPorts(
  obj: unknown,
  activeCleanups: Set<() => void>,
  onAllStreamsFinished?: () => void,
): StreamPortResult {
  const ports: MessagePort[] = [];
  const cleanups: (() => void)[] = [];
  if (!obj || typeof obj !== "object") return { result: obj, ports, cleanups };
  let activeStreams = 0;
  const handleStreamFinished = () => {
    activeStreams -= 1;
    if (activeStreams === 0) {
      onAllStreamsFinished?.();
    }
  };
  const replace = (val: unknown): unknown => {
    if (val instanceof ReadableStream) {
      activeStreams += 1;
    }
    return bridgeReadableStream(
      val,
      ports,
      cleanups,
      activeCleanups,
      handleStreamFinished,
    );
  };
  if (obj instanceof ReadableStream) {
    return { result: replace(obj), ports, cleanups };
  }
  const entries = plainObjectEntries(obj);
  if (entries) {
    const out: { [key: string]: DynamicValue } = {};
    for (const [key, value] of entries) {
      if (BLOCKED_OBJECT_KEYS.has(key)) continue;
      out[key] = replace(value);
    }
    return { result: out, ports, cleanups };
  }
  return { result: obj, ports, cleanups };
}

/**
 * Safely resolves a transferred MessagePort by validated integer index.
 * 검증된 정수 인덱스로 전달된 MessagePort를 안전하게 조회함.
 */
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
    throw new Error(`Stream port at index ${ref.portIndex} is not a MessagePort`);
  }
  return port;
}

/**
 * Recreates one readable stream from a received message port.
 * 받은 메시지 포트에서 읽기 가능한 스트림 하나를 다시 만듦.
 *
 * @param value - Value that may be a stream-port reference.
 * @param ports - Received ports by index.
 * @param activeCleanups - Global registry of active stream cleanups.
 * @returns Reconstructed stream, or the original value.
 * @param value - 스트림 포트 참조일 수 있는 값.
 * @param ports - 인덱스별 받은 포트.
 * @param activeCleanups - 활성 스트림 정리 콜백 전역 레지스트리.
 * @returns 다시 만든 스트림, 또는 원래 값.
 */
function reconstructStreamValue(
  value: unknown,
  ports: readonly MessagePort[],
  activeCleanups: Set<() => void>,
): unknown {
  const ref = parseStreamPortRef(value);
  if (!ref) return value;
  const port = resolveStreamPort(ref, ports);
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
        const data = readStreamPortMessage(event.data);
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
 * @param obj - Value containing stream-port references.
 * @param ports - Received ports by index.
 * @param activeCleanups - Global registry of active stream cleanups.
 * @returns Value with streams reconstructed.
 * @param obj - 스트림 포트 참조를 담은 값.
 * @param ports - 인덱스별 받은 포트.
 * @param activeCleanups - 활성 스트림 정리 콜백 전역 레지스트리.
 * @returns 스트림이 다시 만들어진 값.
 */
export function reconstructStreamsFromPorts(
  obj: unknown,
  ports: readonly MessagePort[],
  activeCleanups: Set<() => void>,
): unknown {
  if (!obj || typeof obj !== "object") return obj;
  if (parseStreamPortRef(obj)) {
    return reconstructStreamValue(obj, ports, activeCleanups);
  }
  const entries = plainObjectEntries(obj);
  if (!entries) return obj;
  const out: { [key: string]: DynamicValue } = {};
  for (const [key, value] of entries) {
    if (BLOCKED_OBJECT_KEYS.has(key)) continue;
    out[key] = reconstructStreamValue(value, ports, activeCleanups);
  }
  return out;
}
