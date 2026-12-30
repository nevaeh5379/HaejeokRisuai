import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { registerPlugin } from "@capacitor/core";
import { sleep } from "../../../util/util";
import { isCapacitor, isTauri, isNodeServer } from "../../platform";
import { bodyIntercepterStore } from "../../stores.svelte";
import { getSqlStorage } from "../../../storage/sql/sqlStorageFactory";
import { fetchProxy } from "../../../network/proxyFetch";
import {
  canUseBrowserLocalNetwork,
  isLocalNetworkUrl,
} from "../../../network/localNetwork";
import {
  DurableModelJobUnavailableError,
  fetchViaDurableModelJob,
  getDurableGenerationContext,
} from "../../../network/durableModelJobs";
import { getNodeServerProxyAuth } from "../../../storage/files/nodeStorage";
import {
  attachDeferredFetchLog,
  createFetchLogEntry,
  recordFetchLogEntry,
  type fetchLog,
} from "./fetchLog";
import { fetchViaProxyJobWs } from "./proxyJobWsFetch";
import {
  buildTimeoutSignal,
  nodeProxy2Url,
  webLocalNetworkBlockedMessage,
} from "./shared";
import {
  parseJsonObject,
} from "../../../../../shared/protocol/jsonValue.ts";
import type { JsonObject } from "../../../../../shared/protocol/json.ts";

let fetchIndex = 0;

/** Buffered streamed fetch chunks keyed by request ID. 요청 ID별 버퍼링된 스트리밍 페치 청크. */
const nativeFetchData = new Map<string, StreamedFetchChunk[]>();
const nativeFetchNotify = new Map<string, () => void>();

/** Streamed fetch chunk payload. 스트리밍 페치 청크 페이로드. */
interface StreamedFetchChunkData {
  type: "chunk";
  body: string;
  id: string;
}

/** Streamed fetch header payload. 스트리밍 페치 헤더 페이로드. */
interface StreamedFetchHeaderData {
  type: "headers";
  body: { [key: string]: string };
  id: string;
  status: number;
}

/** Streamed fetch end payload. 스트리밍 페치 종료 페이로드. */
interface StreamedFetchEndData {
  type: "end";
  id: string;
  success?: boolean;
  error?: string;
}

/** Union of streamed fetch chunk events. 스트리밍 페치 청크 이벤트 유니온. */
type StreamedFetchChunk =
  | StreamedFetchChunkData
  | StreamedFetchHeaderData
  | StreamedFetchEndData;

/** Native streamed fetch plugin interface. 네이티브 스트리밍 페치 플러그인 인터페이스. */
interface StreamedFetchPlugin {
  /**
   * Performs a streamed fetch operation.
   * 스트리밍 페치 작업을 수행함.
   *
   * @param options - Request ID, URL, body, headers, method, and optional timeout. 요청 ID, URL, 바디, 헤더, 메서드 및 선택적 타임아웃.
   * @returns Outcome containing error message and success flag. 오류 메시지와 성공 여부를 담은 결과.
   */
  streamedFetch(options: {
    id: string;
    url: string;
    body: string;
    headers: { [key: string]: string };
    method: string;
    timeoutMs?: number;
  }): Promise<{ error: string; success: boolean }>;
  cancelStreamedFetch(options: { id: string }): Promise<void>;

  /**
   * Adds a listener for the specified event.
   * 지정한 이벤트의 리스너를 등록함.
   *
   * @param eventName - Name of the event. 이벤트 이름.
   * @param listenerFunc - Callback invoked when the event fires. 이벤트 발생 시 호출할 콜백.
   */
  addListener(
    eventName: "streamed_fetch",
    listenerFunc: (data: StreamedFetchChunk) => void,
  ): Promise<{ remove: () => Promise<void> }>;
}

/** Whether streamed fetch listening is active. 스트리밍 페치 수신 활성화 여부. */
let streamedFetchListening = false;

/** Streamed fetch plugin instance. 스트리밍 페치 플러그인 인스턴스. */
let capStreamedFetch: StreamedFetchPlugin | undefined;

/**
 * Converts a parsed JSON object into a plain string-valued header record,
 * dropping entries whose values are not strings.
 * 파싱된 JSON 객체를 문자열 값 전용 헤더 레코드로 변환하고,
 * 문자열이 아닌 값 항목은 제외함.
 */
function toHeaderRecord(value: JsonObject): { [key: string]: string } {
  const result: { [key: string]: string } = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") result[key] = item;
  }
  return result;
}

/**
 * Parses the `headers` streamed chunk variant, returning null when the
 * header payload is not a JSON object.
 * `headers` 스트리밍 청크 변형을 파싱하고, 헤더 페이로드가 JSON 객체가
 * 아니면 null을 반환함.
 */
function parseHeaderChunk(
  parsed: JsonObject,
): StreamedFetchHeaderData | null {
  if (parsed.type !== "headers" || typeof parsed.status !== "number") {
    return null;
  }
  const headers = parseJsonObject(parsed.body);
  if (headers === null) return null;
  return {
    type: "headers",
    body: toHeaderRecord(headers),
    id: typeof parsed.id === "string" ? parsed.id : "",
    status: parsed.status,
  };
}

/**
 * Validates an unknown streamed fetch payload into a concrete chunk object,
 * returning null when the payload does not match any known chunk shape.
 * 알려지지 않은 스트리밍 페치 페이로드를 구체적인 청크 객체로 검증하고,
 * 알려진 청크 형태와 일치하지 않으면 null을 반환함.
 */
function parseStreamedFetchChunk(value: unknown): StreamedFetchChunk | null {
  const parsed = parseJsonObject(value);
  if (!parsed || typeof parsed.id !== "string") return null;
  if (parsed.type === "chunk" && typeof parsed.body === "string") {
    return { type: "chunk", body: parsed.body, id: parsed.id };
  }
  if (parsed.type === "headers") {
    return parseHeaderChunk({ ...parsed, id: parsed.id });
  }
  if (parsed.type === "end") {
    const chunk: StreamedFetchEndData = { type: "end", id: parsed.id };
    if (typeof parsed.success === "boolean") chunk.success = parsed.success;
    if (typeof parsed.error === "string") chunk.error = parsed.error;
    return chunk;
  }
  return null;
}

if (isTauri) {
  void listen("streamed_fetch", (event) => {
    try {
      const raw: unknown = JSON.parse(String(event.payload));
      const chunk = parseStreamedFetchChunk(raw);
      if (!chunk) return;
      const queue = nativeFetchData.get(chunk.id);
      if (queue) queue.push(chunk);
      const notify = nativeFetchNotify.get(chunk.id);
      if (notify) notify();
    } catch (error) {
      console.error(error);
    }
  }).then(() => {
    streamedFetchListening = true;
  });
}

if (isCapacitor) {
  capStreamedFetch = registerPlugin<StreamedFetchPlugin>("StreamedFetch");
  capStreamedFetch
    .addListener("streamed_fetch", (event) => {
      const queue = nativeFetchData.get(event.id);
      if (queue) queue.push(event);
      const notify = nativeFetchNotify.get(event.id);
      if (notify) notify();
    })
    .then(() => {
      streamedFetchListening = true;
    })
    .catch((error) => {
      console.error("Failed to initialize Capacitor streamed fetch:", error);
    });
}

type FetchNativeArgs = {
  body?: string | Uint8Array | ArrayBuffer;
  headers?: { [key: string]: string };
  method?: "POST" | "GET" | "PUT" | "DELETE" | "PATCH";
  signal?: AbortSignal;
  useRisuTk?: boolean;
  chatId?: string;
  interceptor?: string;
  logFetch?: boolean;
  requestTimeoutMs?: number;
  networkRoute?: "auto" | "local_network";
};

type FetchNativeMethod = NonNullable<FetchNativeArgs["method"]>;

type FetchNativeContext = {
  url: string;
  arg: FetchNativeArgs;
  method: FetchNativeMethod;
  headers: { [key: string]: string };
  realBody: Uint8Array<ArrayBuffer> | undefined;
  throughProxy: boolean;
  useLocalNetworkRoute: boolean;
  requestLocation: string | undefined;
  shouldLogFetch: boolean;
  requestSignal: AbortSignal | undefined;
  timeoutCleanup: () => void;
  fetchLogEntry: fetchLog | null;
};

/**
 * Reads the node-server-only fetch settings used to decide between the plain
 * fetch path and the relayed proxy path.
 * 일반 페치 경로와 중계 프록시 경로 중 선택에 사용하는 노드 서버 전용
 * 페치 설정을 읽음.
 */
async function readNodeFetchSettings(): Promise<{
  usePlainFetch: boolean;
  requestLocation: string | undefined;
}> {
  if (!isNodeServer) {
    return { usePlainFetch: false, requestLocation: undefined };
  }
  const sql = await getSqlStorage();
  const nodeSettings = await sql.setting.getMany([
    "usePlainFetch",
    "requestLocation",
  ]);
  return {
    usePlainFetch: nodeSettings.usePlainFetch ?? false,
    requestLocation: nodeSettings.requestLocation,
  };
}

/**
 * Runs every registered body interceptor over a string request body,
 * replacing it with each truthy interceptor result in registration order.
 * 문자열 요청 바디에 등록된 모든 바디 인터셉터를 실행하고, 등록 순서대로
 * 각 참인 인터셉터 결과로 교체함.
 */
async function applyStreamBodyInterceptors(
  body: string,
  interceptorId: string,
): Promise<string> {
  let current = body;
  for (const interceptor of bodyIntercepterStore) {
    try {
      const next = await interceptor.callback(current, interceptorId);
      if (next) current = String(next);
    } catch (e) {
      console.error(e);
    }
  }
  return current;
}

/**
 * Normalizes the caller-provided request body into bytes, applying body
 * interceptors for string payloads and dropping bodies for GET/DELETE.
 * 호출자가 제공한 요청 바디를 바이트로 정규화하고, 문자열 페이로드에는
 * 바디 인터셉터를 적용하며 GET/DELETE에서는 바디를 제거함.
 */
async function resolveRequestBody(
  arg: FetchNativeArgs,
  method: FetchNativeMethod,
): Promise<Uint8Array<ArrayBuffer> | undefined> {
  if (method === "GET" || method === "DELETE") return undefined;
  if (typeof arg.body === "string") {
    const body = arg.interceptor
      ? await applyStreamBodyInterceptors(arg.body, arg.interceptor)
      : arg.body;
    return new TextEncoder().encode(body);
  }
  if (arg.body instanceof Uint8Array) return new Uint8Array(arg.body);
  if (arg.body instanceof ArrayBuffer) return new Uint8Array(arg.body);
  throw new Error("Invalid body type");
}

/**
 * Attempts the durable model job transport for eligible node-server POST
 * requests, returning null when the transport is unavailable so the caller
 * can fall back to the legacy request path.
 * 자격이 있는 노드 서버 POST 요청에 대해 내구성 모델 작업 전송을 시도하고,
 * 전송을 사용할 수 없을 때 레거시 요청 경로로 대체할 수 있도록 null을 반환함.
 */
async function tryDurableFetchNative(
  ctx: FetchNativeContext,
): Promise<Response | null> {
  const { arg } = ctx;
  if (
    !(
      isNodeServer &&
      ctx.method === "POST" &&
      arg.chatId &&
      getDurableGenerationContext(arg.chatId)
    )
  ) {
    return null;
  }
  try {
    const durableResponse = await fetchViaDurableModelJob(ctx.url, {
      body: ctx.realBody ? new TextDecoder().decode(ctx.realBody) : "",
      headers: ctx.headers,
      method: ctx.method,
      signal: arg.signal,
      requestTimeoutMs: arg.requestTimeoutMs,
      generationId: arg.chatId,
      interceptor: arg.interceptor,
    });
    return attachDeferredFetchLog(ctx.fetchLogEntry, durableResponse);
  } catch (error) {
    if (!(error instanceof DurableModelJobUnavailableError)) throw error;
    console.warn(
      "[ModelJob] durable transport unavailable; using the existing request path",
      error,
    );
    return null;
  }
}

/**
 * Owns the mutable per-request state of a native streamed fetch: queue
 * cursor, resolution flags, controller handles, and lifecycle callbacks.
 * 네이티브 스트리밍 페치의 요청별 가변 상태(큐 커서, 해석 플래그,
 * 컨트롤러 핸들, 생명주기 콜백)를 관리함.
 */
class NativeStreamSession {
  readonly ctx: FetchNativeContext;
  readonly fetchId: string;
  head = 0;
  resolved = false;
  error = "";
  aborted = false;
  abortReason: unknown;
  streamClosed = false;
  dispatched = false;
  streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
  nativeResult: Promise<void> | undefined;
  notifyWaiters: (() => void) | null = null;
  resHeaders: { [key: string]: string } | null = null;
  status = 400;

  constructor(ctx: FetchNativeContext, fetchId: string) {
    this.ctx = ctx;
    this.fetchId = fetchId;
  }

  notify = (): void => {
    this.notifyWaiters?.();
    this.notifyWaiters = null;
  };

  cleanup = (): void => {
    // A suspended reader may still hold this array while awaiting the
    // native result. Clear its chunks before removing the request entry.
    const queue = nativeFetchData.get(this.fetchId);
    if (queue) queue.length = 0;
    nativeFetchData.delete(this.fetchId);
    nativeFetchNotify.delete(this.fetchId);
    this.ctx.requestSignal?.removeEventListener("abort", this.onAbort);
    if (isCapacitor) this.ctx.timeoutCleanup();
    this.notify();
  };

  cancelNative = (): void => {
    if (isCapacitor && this.dispatched && capStreamedFetch) {
      void capStreamedFetch
        .cancelStreamedFetch({ id: this.fetchId })
        .catch((cause) =>
          console.error("Native fetch cancellation failed:", cause),
        );
    }
  };

  onAbort = (): void => {
    this.aborted = true;
    this.abortReason =
      this.ctx.requestSignal?.reason ??
      new DOMException("Request aborted", "AbortError");
    this.resolved = true;
    this.streamClosed = true;
    this.streamController?.error(this.abortReason);
    this.cancelNative();
    this.cleanup();
  };

  /**
   * Dispatches the request to the Tauri command or the Capacitor plugin and
   * records any transport-level failure into the session error state.
   * 요청을 Tauri 명령 또는 Capacitor 플러그인에 디스패치하고 전송 수준
   * 실패를 세션 오류 상태에 기록함.
   */
  dispatch = (): void => {
    const { ctx } = this;
    const base64Body = ctx.realBody
      ? Buffer.from(ctx.realBody).toString("base64")
      : "";
    if (isTauri) {
      void invoke("streamed_fetch", {
        id: this.fetchId,
        url: ctx.url,
        headers: JSON.stringify(ctx.headers),
        body: base64Body,
        method: ctx.method,
        timeout_secs: ctx.arg.requestTimeoutMs
          ? Math.max(1, Math.ceil(ctx.arg.requestTimeoutMs / 1000))
          : undefined,
      }).then((res) => {
        this.handleTauriResult(res);
      });
    } else if (capStreamedFetch) {
      this.dispatched = true;
      this.nativeResult = capStreamedFetch
        .streamedFetch({
          id: this.fetchId,
          url: ctx.url,
          headers: ctx.headers,
          body: base64Body,
          method: ctx.method,
          timeoutMs: ctx.arg.requestTimeoutMs,
        })
        .then((res) => {
          if (!res.success) {
            this.error = res.error || "Native fetch failed";
            this.resolved = true;
          }
          this.notify();
        })
        .catch((cause) => {
          this.error =
            (cause instanceof Error ? cause.message : String(cause)) ||
            "Native fetch failed";
          this.resolved = true;
          this.notify();
        });
    }
  };

  /**
   * Parses the Tauri `streamed_fetch` invoke result and marks the session
   * resolved when the native side reports failure.
   * Tauri `streamed_fetch` invoke 결과를 파싱하고, 네이티브 측에서 실패를
   * 보고하면 세션을 해석됨 상태로 표시함.
   */
  private handleTauriResult(res: unknown): void {
    try {
      const parsed = parseJsonObject(res);
      if (parsed && parsed.success !== true) {
        this.error = typeof parsed.body === "string" ? parsed.body : "";
        this.resolved = true;
      }
    } catch (e) {
      // Error properties (message/name/stack) are non-enumerable, so
      // JSON.stringify(e) returns "{}" and discards the real cause.
      this.error =
        e instanceof Error
          ? e.message || e.name || "streamed_fetch parse failed"
          : String(e);
      this.resolved = true;
    }
  }

  /**
   * Handles a single non-end chunk by enqueueing bytes or storing response
   * headers and status from the native event payload.
   * 종료가 아닌 단일 청크를 처리해 바이트를 큐에 추가하거나 네이티브
   * 이벤트 페이로드에서 응답 헤더와 상태를 저장함.
   */
  private handleChunkData(
    data: StreamedFetchChunk,
    controller: ReadableStreamDefaultController<Uint8Array>,
  ): void {
    if (data.type === "chunk") {
      controller.enqueue(Buffer.from(data.body, "base64"));
    }
    if (data.type === "headers") {
      this.resHeaders = data.body;
      this.status = data.status;
    }
  }

  /**
   * Handles the end-of-stream event, surfacing native failures and awaiting
   * the Capacitor plugin result before marking the session resolved.
   * 스트림 종료 이벤트를 처리해 네이티브 실패를 전달하고, 세션을
   * 해석됨으로 표시하기 전에 Capacitor 플러그인 결과를 기다림.
   */
  private async handleEnd(data: StreamedFetchEndData): Promise<void> {
    if (data.success === false) {
      throw new Error(data.error || "Native fetch failed");
    }

    // Older native plugins emit a bare end event before their
    // result arrives. EOF is successful only after that result.
    if (isCapacitor) await this.nativeResult;
    if (this.error) throw new Error(this.error);
    this.resolved = true;
  }

  /**
   * Throws the stored abort reason or transport error, if any, so callers
   * observe failures consistently.
   * 저장된 중단 사유 또는 전송 오류가 있으면 던져 호출자가 실패를
   * 일관되게 관측할 수 있게 함.
   */
  throwIfFailed(): void {
    if (this.aborted) throw this.abortReason;
    if (this.error) throw new Error(this.error);
  }

  /**
   * Returns the current queued chunk count for this session, treating a
   * missing queue as empty.
   * 이 세션에 대해 현재 큐에 대기 중인 청크 수를 반환하고, 큐가 없으면
   * 비어 있는 것으로 처리함.
   */
  private queueLength(): number {
    return nativeFetchData.get(this.fetchId)?.length ?? 0;
  }

  /**
   * Waits for the next chunk-arrival notification with a slow safety tick.
   * 느린 안전 틱과 함께 다음 청크 도착 알림을 기다림.
   */
  private waitForNotification(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.notifyWaiters = resolve;
      // Safety tick in case a notification is missed.
      setTimeout(resolve, 100);
    });
  }

  /**
   * Consumes the next queued chunk, dispatching end/header/chunk events and
   * compacting the queue cursor occasionally for long streams.
   * 다음 대기 청크를 소비하고 이벤트에 따라 전달하며, 긴 스트림에서는
   * 간헐적으로 큐 커서를 압축함.
   */
  private async consumeChunk(
    queue: StreamedFetchChunk[],
    controller: ReadableStreamDefaultController<Uint8Array>,
  ): Promise<void> {
    const data = queue[this.head++];
    if (data.type === "end") await this.handleEnd(data);
    else this.handleChunkData(data, controller);

    // Array.shift() moves every remaining chunk on each read. Keep
    // a cursor instead and compact only occasionally so long native
    // streams remain amortized O(n) without retaining old chunks.
    if (this.head >= 256 && this.head * 2 >= queue.length) {
      queue.splice(0, this.head);
      this.head = 0;
    }
  }

  /**
   * Pumps queued native chunks into the readable stream until resolution,
   * closing the stream on success and propagating errors to the controller.
   * 해석될 때까지 큐에 대기 중인 네이티브 청크를 판독 가능한 스트림으로
   * 펌프하고, 성공 시 스트림을 닫으며 오류는 컨트롤러로 전파함.
   */
  private async pump(
    controller: ReadableStreamDefaultController<Uint8Array>,
  ): Promise<void> {
    while (
      !this.streamClosed &&
      (!this.resolved || this.head < this.queueLength())
    ) {
      if (this.error) throw new Error(this.error);
      const queue = nativeFetchData.get(this.fetchId);
      if (queue && this.head < queue.length) {
        await this.consumeChunk(queue, controller);
        continue;
      }
      if (this.resolved) break;
      await this.waitForNotification();
    }
    if (this.error) throw new Error(this.error);
    if (!this.streamClosed) {
      this.streamClosed = true;
      controller.close();
    }
  }

  /**
   * Builds the readable stream that consumers read from, wiring the pump
   * lifecycle and Capacitor-only cancellation handling.
   * 소비자가 읽을 판독 가능 스트림을 생성하고 펌프 생명주기와
   * Capacitor 전용 취소 처리를 연결함.
   */
  createStream(): ReadableStream<Uint8Array> {
    return new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.streamController = controller;
        void this.pump(controller)
          .catch((cause) => {
            if (!this.streamClosed) {
              this.streamClosed = true;
              controller.error(cause);
            }
            this.error = cause instanceof Error ? cause.message : String(cause);
            this.resolved = true;
          })
          .finally(() => {
            // Completed request queues previously stayed in this process-wide
            // object forever, leaking one array per native fetch.
            this.cleanup();
          });
      },
      cancel: isCapacitor
        ? () => {
            this.streamClosed = true;
            this.resolved = true;
            this.cancelNative();
            this.cleanup();
          }
        : undefined,
    });
  }

  /**
   * Waits until the response headers event arrives or the request resolves,
   * yielding to queued chunks between notifications, and returns the
   * normalized header record.
   * 응답 헤더 이벤트가 도착하거나 요청이 해석될 때까지 대기하고,
   * 알림 사이에 큐에 대기 중인 청크에 양보한 뒤 정규화된 헤더 레코드를
   * 반환함.
   */
  async waitHeaders(): Promise<{ [key: string]: string }> {
    while (this.resHeaders === null && !this.resolved) {
      const queue = nativeFetchData.get(this.fetchId);
      if (queue && this.head < queue.length) {
        // The stream consumer processes queued data; yield to it instead
        // of spinning synchronously.
        await sleep(1);
        continue;
      }
      await this.waitForNotification();
    }

    if (this.resHeaders === null) this.resHeaders = {};

    return this.resHeaders;
  }

  /**
   * Drains pending notifications until the native side resolves, used for
   * bodyless statuses so per-request buffers are released.
   * 네이티브 측이 해석될 때까지 대기 중인 알림을 소진해, 본문이 없는
   * 상태에서도 요청별 버퍼가 해제되도록 함.
   */
  async drainUntilResolved(): Promise<void> {
    while (!this.resolved) {
      await this.waitForNotification();
    }
  }
}

/**
 * Waits until the native streamed-fetch listener becomes active, rethrowing
 * an abort as soon as it is observed.
 * 네이티브 스트리밍 페치 리스너가 활성화될 때까지 기다리고, 중단을
 * 감지하는 즉시 다시 던짐.
 */
async function waitForNativeListening(session: NativeStreamSession): Promise<void> {
  while (!streamedFetchListening) {
    if (session.aborted) throw session.abortReason;
    await sleep(100);
  }
  if (session.aborted) throw session.abortReason;
}

/**
 * Assembles the final Response for a native streamed fetch, honoring
 * aborts, transport errors, and bodyless statuses.
 * 중단, 전송 오류, 본문이 없는 상태를 반영해 네이티브 스트리밍 페치의
 * 최종 Response를 조립함.
 */
async function buildNativeResponse(
  session: NativeStreamSession,
  readableStream: ReadableStream<Uint8Array>,
  resHeaders: { [key: string]: string },
): Promise<Response> {
  session.throwIfFailed();

  // Fetch responses with these statuses must not have a body. Drain the
  // native event queue first so a conditional module request (304) also
  // releases its per-request buffers.
  if ([101, 204, 205, 304].includes(session.status)) {
    await session.drainUntilResolved();

    session.throwIfFailed();
    nativeFetchData.delete(session.fetchId);
    nativeFetchNotify.delete(session.fetchId);
    return new Response(null, {
      headers: new Headers(resHeaders),
      status: session.status,
    });
  }

  return new Response(readableStream, {
    headers: new Headers(resHeaders),
    status: session.status,
  });
}

/**
 * Registers the abort listener for a Capacitor native session and disables
 * the caller-side timeout cleanup, which Capacitor handles itself.
 * Capacitor 네이티브 세션에 중단 리스너를 등록하고 호출 측 타임아웃
 * 정리를 비활성화함(Capacitor가 자체 처리함).
 */
function registerNativeAbort(
  ctx: FetchNativeContext,
  session: NativeStreamSession,
  cleanupGuard: { cleanupTimeoutOnReturn: boolean },
): void {
  if (!isCapacitor) return;

  cleanupGuard.cleanupTimeoutOnReturn = false;
  ctx.requestSignal?.addEventListener("abort", session.onAbort, {
    once: true,
  });
  if (ctx.requestSignal?.aborted) session.onAbort();
}

/**
 * Runs a streamed fetch through the native (Tauri/Capacitor) transport and
 * assembles the Response from the collected headers and status.
 * 네이티브(Tauri/Capacitor) 전송을 통해 스트리밍 페치를 실행하고 수집된
 * 헤더와 상태로부터 Response를 조립함.
 */
async function runNativeStreamFetch(
  ctx: FetchNativeContext,
  cleanupGuard: { cleanupTimeoutOnReturn: boolean },
): Promise<Response> {
  fetchIndex++;
  if (ctx.requestSignal?.aborted) throw new Error("aborted");

  if (fetchIndex >= 100000) fetchIndex = 0;

  const fetchId = fetchIndex.toString().padStart(5, "0");
  nativeFetchData.set(fetchId, []);
  // Chunk arrival notification: the stream consumer used to poll with a
  // 10ms sleep on every loop iteration, adding up to 10ms of added
  // latency per SSE token. Waiters are now woken directly by the
  // plugin event listener (and a slow 100ms safety tick).
  const session = new NativeStreamSession(ctx, fetchId);
  nativeFetchNotify.set(fetchId, session.notify);

  if (isCapacitor && !capStreamedFetch) {
    throw new Error("Capacitor streamed fetch plugin is unavailable");
  }

  registerNativeAbort(ctx, session, cleanupGuard);
  await waitForNativeListening(session);
  session.dispatch();

  const stream = session.createStream();
  const resHeaders = await session.waitHeaders();
  const response = await buildNativeResponse(session, stream, resHeaders);

  return ctx.shouldLogFetch
    ? attachDeferredFetchLog(ctx.fetchLogEntry, response)
    : response;
}

/**
 * Builds the `/proxy2` relay headers for a native proxy-routed request,
 * optionally adding the Risu token, timeout, auth, and location headers.
 * 네이티브 프록시 라우팅 요청을 위한 `/proxy2` 중계 헤더를 생성하고,
 * 선택적으로 Risu 토큰, 타임아웃, 인증, 위치 헤더를 추가함.
 */
function buildProxyRouteHeaders(
  ctx: FetchNativeContext,
  nodeProxyAuth: string | null,
): { [key: string]: string } {
  return {
    "risu-header": encodeURIComponent(JSON.stringify(ctx.headers)),
    "risu-url": encodeURIComponent(ctx.url),
    "Content-Type": "application/octet-stream",
    ...(ctx.arg.useRisuTk && { "x-risu-tk": "use" }),
    ...(ctx.arg.requestTimeoutMs && {
      "risu-timeout-ms": Math.max(
        1,
        Math.floor(ctx.arg.requestTimeoutMs),
      ).toString(),
    }),
    ...(nodeProxyAuth ? { "risu-auth": nodeProxyAuth } : {}),
    ...(ctx.requestLocation && {
      "risu-location": ctx.requestLocation,
    }),
  };
}

/**
 * Sends the request through the node server proxy, preferring the proxy
 * job WebSocket transport for eligible streaming requests with a fallback
 * to the `/proxy2` relay on failure.
 * 요청을 노드 서버 프록시로 전송하며, 자격이 있는 스트리밍 요청에는
 * 프록시 작업 WebSocket 전송을 우선 사용하고 실패 시 `/proxy2` 중계로
 * 대체함.
 */
async function fetchViaProxyRoute(ctx: FetchNativeContext): Promise<Response> {
  const useProxyJobWs =
    isNodeServer &&
    ctx.arg.interceptor === "openai_streaming" &&
    ctx.method === "POST" &&
    ctx.useLocalNetworkRoute;
  const nodeProxyAuth = isNodeServer ? await getNodeServerProxyAuth() : null;

  if (useProxyJobWs && ctx.realBody) {
    try {
      return await fetchViaProxyJobWs(ctx.url, {
        body: ctx.realBody,
        headers: ctx.headers,
        method: ctx.method,
        signal: ctx.requestSignal,
        requestTimeoutMs: ctx.arg.requestTimeoutMs,
        chatId: ctx.arg.chatId,
        fetchLogIndex: null,
      });
    } catch (wsErr) {
      console.warn("[ProxyJobWS] fallback to /proxy2 due to error:", wsErr);
    }
  }

  const r = await fetchProxy(nodeProxy2Url, {
    body: ctx.realBody,
    headers: buildProxyRouteHeaders(ctx, nodeProxyAuth),
    method: ctx.method,
    signal: ctx.requestSignal,
  });

  return new Response(r.body, {
    headers: r.headers,
    status: r.status,
  });
}

/**
 * Throws when a local-network route is requested from a web-only context
 * where private-network calls are blocked by the browser.
 * 사설망 호출이 브라우저에 의해 차단되는 웹 전용 컨텍스트에서 로컬
 * 네트워크 라우트가 요청되면 예외를 던짐.
 */
function assertLocalNetworkAllowed(
  url: string,
  useLocalNetworkRoute: boolean,
): void {
  if (
    useLocalNetworkRoute &&
    !isTauri &&
    !isCapacitor &&
    !isNodeServer &&
    !canUseBrowserLocalNetwork(url, window.location.href)
  ) {
    throw new Error(webLocalNetworkBlockedMessage);
  }
}

/**
 * Decides whether the request must be relayed through the node server
 * proxy based on the runtime and persisted plain-fetch setting.
 * 런타임과 저장된 일반 페치 설정에 따라 요청을 노드 서버 프록시로
 * 중계해야 하는지 판단함.
 */
function computeThroughProxy(
  useLocalNetworkRoute: boolean,
  usePlainFetch: boolean,
): boolean {
  return (
    isNodeServer &&
    (useLocalNetworkRoute || (!usePlainFetch && !window.userScriptFetch))
  );
}

/**
 * Validates that a request body is present for methods that require one.
 * 바디가 필요한 메서드에 대해 요청 바디 존재를 검증함.
 */
function assertNativeBodyPresent(arg: FetchNativeArgs): void {
  if (
    arg.body === undefined &&
    (arg.method === "POST" || arg.method === "PUT")
  ) {
    throw new Error("Body is required for POST and PUT requests");
  }
}

/**
 * Creates a pending fetch log entry when logging is enabled, without pushing it
 * to the request log until the response stream finishes.
 * 로깅이 활성화된 경우 응답 스트림이 끝날 때까지 요청 로그에 추가하지 않고
 * 대기 중인 페치 로그 항목을 생성함.
 */
function logNativeFetch(
  url: string,
  arg: FetchNativeArgs,
  realBody: Uint8Array<ArrayBuffer> | undefined,
): fetchLog | null {
  if (!(arg.logFetch ?? true)) return null;
  return createFetchLogEntry({
    body: realBody ? new TextDecoder().decode(realBody) : "",
    headers: arg.headers,
    response: "",
    success: true,
    url: url,
    resType: "stream",
    chatId: arg.chatId,
  });
}

type PreparedNativeRequest = {
  method: FetchNativeMethod;
  headers: { [key: string]: string };
  realBody: Uint8Array<ArrayBuffer> | undefined;
  throughProxy: boolean;
  useLocalNetworkRoute: boolean;
  requestLocation: string | undefined;
  timeoutSignal: { signal: AbortSignal | undefined; cleanup: () => void };
};

/**
 * Assembles the shared fetch context consumed by every native transport
 * branch.
 * 모든 네이티브 전송 분기가 사용하는 공용 페치 컨텍스트를 조립함.
 */
function buildFetchNativeContext(
  url: string,
  arg: FetchNativeArgs,
  prepared: PreparedNativeRequest,
): FetchNativeContext {
  return {
    url,
    arg,
    method: prepared.method,
    headers: prepared.headers,
    realBody: prepared.realBody,
    throughProxy: prepared.throughProxy,
    useLocalNetworkRoute: prepared.useLocalNetworkRoute,
    requestLocation: prepared.requestLocation,
    shouldLogFetch: arg.logFetch ?? true,
    requestSignal: prepared.timeoutSignal.signal,
    timeoutCleanup: prepared.timeoutSignal.cleanup,
    fetchLogEntry: logNativeFetch(url, arg, prepared.realBody),
  };
}

/**
 * Runs the userscript-provided fetch when available and allowed, returning
 * null otherwise so the caller can pick another transport.
 * 가능하고 허용되는 경우 사용자 스크립트 제공 페치를 실행하고, 그렇지
 * 않으면 다른 전송을 선택할 수 있도록 null을 반환함.
 */
async function fetchViaUserScript(
  url: string,
  ctx: FetchNativeContext,
  realBody: Uint8Array<ArrayBuffer> | undefined,
  throughProxy: boolean,
): Promise<Response | null> {
  if (!window.userScriptFetch || throughProxy) return null;
  return await window.userScriptFetch(url, {
    body: realBody,
    headers: ctx.headers,
    method: ctx.method,
    signal: ctx.requestSignal,
  });
}

/**
 * Records a transport failure onto a pending fetch log entry before rethrowing.
 * 예외를 다시 던지기 전에 대기 중인 페치 로그 항목에 전송 실패를 기록함.
 *
 * @param entry - Pending fetch log entry, or null when logging is disabled. 대기 중인 페치 로그 항목, 로깅 비활성 시 null.
 * @param error - Thrown transport error. 발생한 전송 오류.
 */
function recordNativeFetchFailure(entry: fetchLog | null, error: unknown): void {
  if (!entry) return;
  entry.success = false;
  entry.response = error instanceof Error ? error.message : `${error}`;
  recordFetchLogEntry(entry);
}

/**
 * Dispatches the request across the selected transport branch and attaches
 * deferred fetch logging to the resulting Response.
 * 선택된 전송 분기로 요청을 실행하고 결과 Response에 지연 페치 로깅을 연결함.
 */
async function dispatchNativeFetch(
  ctx: FetchNativeContext,
  cleanupGuard: { cleanupTimeoutOnReturn: boolean },
): Promise<Response> {
  const userScriptResponse = await fetchViaUserScript(
    ctx.url,
    ctx,
    ctx.realBody,
    ctx.throughProxy,
  );
  if (userScriptResponse) {
    return attachDeferredFetchLog(ctx.fetchLogEntry, userScriptResponse);
  }
  if (isTauri || isCapacitor) {
    return await runNativeStreamFetch(ctx, cleanupGuard);
  }
  if (ctx.throughProxy) {
    return attachDeferredFetchLog(
      ctx.fetchLogEntry,
      await fetchViaProxyRoute(ctx),
    );
  }
  const directResponse = await fetch(ctx.url, {
    body: ctx.realBody,
    headers: ctx.headers,
    method: ctx.method,
    signal: ctx.requestSignal,
  });
  return attachDeferredFetchLog(ctx.fetchLogEntry, directResponse);
}

/**
 * Fetches data from a given URL using native fetch or through a proxy.
 * 네이티브 fetch 또는 프록시를 통해 지정된 URL에서 데이터를 가져옴.
 *
 * @param url - URL to fetch data from. 데이터를 가져올 URL.
 * @param arg - Fetch request arguments (body, headers, method, signal, useRisuTk, chatId, etc.). 페치 요청 인자(body, headers, method, signal, useRisuTk, chatId 등).
 * @returns Response containing body stream, headers, and status code. 바디 스트림, 헤더, 상태 코드를 담은 Response.
 * @throws Error if the request is aborted or the transport reports an error. 요청이 중단되거나 전송 오류가 발생한 경우 예외 발생.
 */
export async function fetchNative(
  url: string,
  arg: FetchNativeArgs,
): Promise<Response> {
  console.log(arg.body, "body");
  assertNativeBodyPresent(arg);

  const method = arg.method ?? "POST";
  const settings = await readNodeFetchSettings();
  const realBody = await resolveRequestBody(arg, method);

  const useLocalNetworkRoute =
    arg.networkRoute === "local_network" && isLocalNetworkUrl(url);
  assertLocalNetworkAllowed(url, useLocalNetworkRoute);

  const throughProxy = computeThroughProxy(
    useLocalNetworkRoute,
    settings.usePlainFetch,
  );
  const timeoutSignal = buildTimeoutSignal(arg.signal, arg.requestTimeoutMs);
  const ctx = buildFetchNativeContext(url, arg, {
    method,
    headers: arg.headers ?? {},
    realBody,
    throughProxy,
    useLocalNetworkRoute,
    requestLocation: settings.requestLocation,
    timeoutSignal,
  });

  const durableResponse = await tryDurableFetchNative(ctx);
  if (durableResponse) return durableResponse;

  const cleanupGuard = { cleanupTimeoutOnReturn: true };
  try {
    return await dispatchNativeFetch(ctx, cleanupGuard);
  } catch (error) {
    recordNativeFetchFailure(ctx.fetchLogEntry, error);
    throw error;
  } finally {
    if (cleanupGuard.cleanupTimeoutOnReturn) timeoutSignal.cleanup();
  }
}
