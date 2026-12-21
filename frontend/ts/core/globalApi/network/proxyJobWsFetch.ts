import {
  decodeProxyJobWsChunk,
  formatProxyStreamErrorMessage,
  parseProxyJobWsEvent,
} from "../../../network/proxyJobWs";
import { getNodeServerProxyAuth } from "../../../storage/files/nodeStorage";
import { pipeFetchLog } from "./fetchLog";
import { defaultProxyJobHeartbeatSec } from "./shared";
import { parseJsonObject } from "../../../../../shared/protocol/jsonValue.ts";

type ProxyJobWsArg = {
  body: Uint8Array;
  headers?: { [key: string]: string };
  method: "POST" | "GET" | "PUT" | "DELETE" | "PATCH";
  signal?: AbortSignal;
  requestTimeoutMs?: number;
  chatId?: string;
  fetchLogIndex?: number | null;
};

/**
 * Creates the `/proxy-stream-jobs` job and validates the returned job id.
 * `/proxy-stream-jobs` 작업을 생성하고 반환된 작업 id를 검증합니다.
 */
async function createProxyStreamJob(
  url: string,
  arg: ProxyJobWsArg,
  auth: string,
): Promise<string> {
  const createRes = await fetch("/proxy-stream-jobs", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "risu-auth": auth,
    },
    body: JSON.stringify({
      url,
      method: arg.method,
      headers: arg.headers ?? {},
      bodyBase64: Buffer.from(arg.body).toString("base64"),
      timeoutMs: arg.requestTimeoutMs,
      heartbeatSec: defaultProxyJobHeartbeatSec,
    }),
    signal: arg.signal,
  });

  if (!createRes.ok) {
    const errText = await createRes.text();
    throw new Error(
      `Proxy stream job creation failed: ${createRes.status} ${errText}`,
    );
  }

  const createdRaw: unknown = await createRes.json();
  const created = parseJsonObject(createdRaw);
  const jobId = created?.jobId;
  if (typeof jobId !== "string" || jobId === "") {
    throw new Error("Proxy stream job creation returned no jobId");
  }
  return jobId;
}

/**
 * Owns the proxy WebSocket stream lifecycle: response state, header wait,
 * readable stream, and all WebSocket event handlers.
 * 프록시 WebSocket 스트림 생명주기(응답 상태, 헤더 대기, 판독 가능
 * 스트림, 모든 WebSocket 이벤트 핸들러)를 관리합니다.
 */
class ProxyWsStream {
  status = 200;
  responseHeaders: HeadersInit = { "content-type": "text/event-stream" };
  headersReady = false;
  settled = false;
  controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  readonly ws: WebSocket;
  readonly readable: ReadableStream<Uint8Array>;
  readonly waitHeaders: Promise<void>;
  private resolveHeaders: () => void = () => {};
  private readonly encoder = new TextEncoder();

  constructor(
    wsUrl: string,
    private readonly jobId: string,
    private readonly auth: string,
  ) {
    this.ws = new WebSocket(wsUrl);
    this.waitHeaders = new Promise<void>((resolve) => {
      this.resolveHeaders = resolve;
    });
    this.readable = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.controller = controller;
      },
      cancel: () => {
        try {
          this.ws.close();
        } catch {
          // no-op
        }
      },
    });
    this.ws.onmessage = (event) => this.handleMessage(event);
    this.ws.onerror = () => this.handleError();
    this.ws.onclose = () => this.handleClose();
  }

  /**
   * Marks the header wait as satisfied and releases waiters exactly once.
   * 헤더 대기를 만족 표시하고 대기 중이던 해석기를 정확히 한 번 해제합니다.
   */
  private resolveHeadersOnce(): void {
    if (this.headersReady) return;
    this.headersReady = true;
    this.resolveHeaders();
  }

  /**
   * Switches the stream to an error response with the given status.
   * 주어진 상태로 스트림을 오류 응답으로 전환합니다.
   */
  private failStream(status: number): void {
    this.status = status;
    this.responseHeaders = { "content-type": "text/plain; charset=utf-8" };
  }

  /**
   * Closes the stream controller and the WebSocket once, guarding against
   * repeated settlement.
   * 스트림 컨트롤러와 WebSocket을 한 번만 닫고 중복 종료를 방지합니다.
   */
  private closeAndEnd(): void {
    if (this.settled) return;

    this.settled = true;
    if (this.controller) {
      try {
        this.controller.close();
      } catch {
        // no-op
      }
    }

    try {
      this.ws.close();
    } catch {
      // no-op
    }
  }

  /**
   * Reports a proxy job error event as a plain-text error body and ends the
   * stream.
   * 프록시 작업 오류 이벤트를 평문 오류 본문으로 보고하고 스트림을
   * 종료합니다.
   */
  private reportStreamError(
    status: number | undefined,
    message: string | undefined,
  ): void {
    this.failStream(status ?? 502);
    this.resolveHeadersOnce();
    const msg = formatProxyStreamErrorMessage(status, message ?? "");
    if (this.controller) {
      this.controller.enqueue(this.encoder.encode(msg));
    }
    this.closeAndEnd();
  }

  /**
   * Routes a parsed proxy job event into the readable stream, closing it on
   * `done` and surfacing `error` payloads as a plain-text error body.
   * 파싱된 프록시 작업 이벤트를 판독 가능 스트림으로 전달하고, `done`에서
   * 스트림을 닫으며 `error` 페이로드를 평문 오류 본문으로 표시합니다.
   */
  private handleMessage(event: MessageEvent): void {
    const parsed = parseProxyJobWsEvent(
      typeof event.data === "string" ? event.data : "",
    );
    if (!parsed || !this.controller) return;

    switch (parsed.type) {
      case "job_accepted":
      case "ping":
        return;
      case "upstream_headers":
        this.status = parsed.status;
        this.responseHeaders = parsed.headers;
        this.resolveHeadersOnce();
        return;
      case "chunk":
        this.resolveHeadersOnce();
        this.controller.enqueue(decodeProxyJobWsChunk(parsed.dataBase64));
        return;
      case "error":
        this.reportStreamError(parsed.status, parsed.message);
        return;
      case "done":
        this.resolveHeadersOnce();
        this.closeAndEnd();
        return;
    }
  }

  /**
   * Reports a WebSocket transport failure as a 502 plain-text body.
   * WebSocket 전송 실패를 502 평문 본문으로 보고합니다.
   */
  private handleError(): void {
    if (!this.controller) return;

    this.failStream(502);
    this.resolveHeadersOnce();
    this.controller.enqueue(this.encoder.encode("Proxy WebSocket stream error"));
    this.closeAndEnd();
  }

  /**
   * Ends the stream on socket close, defaulting to a 502 when headers never
   * arrived.
   * 소켓 종료 시 스트림을 종료하고, 헤더가 오지 않았으면 기본적으로
   * 502로 처리합니다.
   */
  private handleClose(): void {
    if (!this.headersReady) {
      this.failStream(502);
      this.resolveHeadersOnce();
    }
    this.closeAndEnd();
  }

  /**
   * Handles client aborts: reports 499, enqueues the abort marker, deletes
   * the remote job, and ends the stream.
   * 클라이언트 중단 처리: 499를 보고하고 중단 마커를 큐에 추가한 뒤
   * 원격 작업을 삭제하고 스트림을 종료합니다.
   */
  abortHandler = (): void => {
    this.failStream(499);
    this.resolveHeadersOnce();
    if (this.controller && !this.settled) {
      this.controller.enqueue(this.encoder.encode("Aborted"));
    }

    void fetch(`/proxy-stream-jobs/${encodeURIComponent(this.jobId)}`, {
      method: "DELETE",
      headers: {
        "risu-auth": this.auth,
      },
    }).catch(() => {});
    this.closeAndEnd();
  };

  /**
   * Wires the abort handler to the request signal, running it immediately
   * when the signal is already aborted.
   * 중단 핸들러를 요청 시그널에 연결하고, 시그널이 이미 중단된 경우
   * 즉시 실행합니다.
   */
  attachAbort(signal: AbortSignal | undefined): void {
    if (signal?.aborted) this.abortHandler();
    else signal?.addEventListener("abort", this.abortHandler, { once: true });
  }
}

/**
 * Streams a proxied HTTP request over the Node server's WebSocket proxy job endpoint.
 * Node 서버의 WebSocket 프록시 작업 엔드포인트를 통해 프록시 HTTP 요청을 스트리밍합니다.
 *
 * @param url - Target upstream URL. / 대상 업스트림 URL입니다.
 * @param arg - Request payload, headers, method, timeout, and optional fetch log index. / 요청 페이로드, 헤더, 메서드, 타임아웃 및 선택적 페치 로그 인덱스입니다.
 * @returns A streaming Response backed by the proxy WebSocket. / 프록시 WebSocket 기반의 스트리밍 Response를 반환합니다.
 */
export async function fetchViaProxyJobWs(
  url: string,
  arg: ProxyJobWsArg,
): Promise<Response> {
  const auth = await getNodeServerProxyAuth();

  const jobId = await createProxyStreamJob(url, arg, auth);

  const wsProtocol = location.protocol === "https:" ? "wss:" : "ws:";
  const wsUrl = `${wsProtocol}//${location.host}/proxy-stream-jobs/${encodeURIComponent(jobId)}/ws?risu-auth=${encodeURIComponent(auth)}`;

  const stream = new ProxyWsStream(wsUrl, jobId, auth);
  const pipedReadable =
    arg.fetchLogIndex != null
      ? pipeFetchLog(arg.fetchLogIndex, stream.readable)
      : stream.readable;

  stream.attachAbort(arg.signal);

  await stream.waitHeaders;
  arg.signal?.removeEventListener("abort", stream.abortHandler);
  return new Response(pipedReadable, {
    status: stream.status,
    headers: new Headers(stream.responseHeaders),
  });
}
