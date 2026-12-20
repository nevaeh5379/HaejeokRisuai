import {
  decodeProxyJobWsChunk,
  formatProxyStreamErrorMessage,
  parseProxyJobWsEvent,
} from "../../../network/proxyJobWs";
import { getNodeServerProxyAuth } from "../../../storage/files/nodeStorage";
import { pipeFetchLog } from "./fetchLog";
import { defaultProxyJobHeartbeatSec } from "./shared";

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
  arg: {
    body: Uint8Array;
    headers?: { [key: string]: string };
    method: "POST" | "GET" | "PUT" | "DELETE" | "PATCH";
    signal?: AbortSignal;
    requestTimeoutMs?: number;
    chatId?: string;
    fetchLogIndex?: number | null;
  },
): Promise<Response> {
  const auth = await getNodeServerProxyAuth();

  const requestSignal = arg.signal;
  let jobId = "";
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
    signal: requestSignal,
  });

  if (!createRes.ok) {
    const errText = await createRes.text();
    throw new Error(
      `Proxy stream job creation failed: ${createRes.status} ${errText}`,
    );
  }

  const created = (await createRes.json()) as { jobId?: string };
  if (!created.jobId) {
    throw new Error("Proxy stream job creation returned no jobId");
  }

  jobId = created.jobId;

  const wsProtocol = location.protocol === "https:" ? "wss:" : "ws:";
  const wsUrl = `${wsProtocol}//${location.host}/proxy-stream-jobs/${encodeURIComponent(jobId)}/ws?risu-auth=${encodeURIComponent(auth)}`;

  let headersReady = false;
  let status = 200;
  let responseHeaders: HeadersInit = { "content-type": "text/event-stream" };
  let settled = false;
  let resolveHeaders: () => void = () => {};
  const waitHeaders = new Promise<void>((resolve) => {
    resolveHeaders = resolve;
  });
  let streamController: ReadableStreamDefaultController<Uint8Array> | null =
    null;
  const encoder = new TextEncoder();

  const ws = new WebSocket(wsUrl);
  const readable = new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller;
    },
    cancel() {
      try {
        ws.close();
      } catch {
        // no-op
      }
    },
  });
  const pipedReadable =
    arg.fetchLogIndex != null
      ? pipeFetchLog(arg.fetchLogIndex, readable)
      : readable;

  const ensureHeadersReady = () => {
    if (!headersReady) {
      headersReady = true;
      resolveHeaders();
    }
  };

  const closeAndEnd = () => {
    if (settled) return;

    settled = true;
    if (streamController) {
      try {
        streamController.close();
      } catch {
        // no-op
      }
    }

    try {
      ws.close();
    } catch {
      // no-op
    }
  };

  ws.onmessage = (event) => {
    const parsed = parseProxyJobWsEvent(
      typeof event.data === "string" ? event.data : "",
    );
    if (!parsed || !streamController) return;

    switch (parsed.type) {
      case "job_accepted":
      case "ping":
        return;
      case "upstream_headers":
        status = parsed.status;
        responseHeaders = parsed.headers ?? {};
        ensureHeadersReady();
        return;
      case "chunk":
        ensureHeadersReady();
        streamController.enqueue(decodeProxyJobWsChunk(parsed.dataBase64));
        return;
      case "error": {
        status = parsed.status ?? 502;
        responseHeaders = { "content-type": "text/plain; charset=utf-8" };
        ensureHeadersReady();
        const msg = formatProxyStreamErrorMessage(
          parsed.status,
          parsed.message,
        );
        streamController.enqueue(encoder.encode(msg));
        closeAndEnd();
        return;
      }
      case "done":
        ensureHeadersReady();
        closeAndEnd();
        return;
    }
  };

  ws.onerror = () => {
    if (!streamController) return;

    status = 502;
    responseHeaders = { "content-type": "text/plain; charset=utf-8" };
    ensureHeadersReady();
    streamController.enqueue(encoder.encode("Proxy WebSocket stream error"));
    closeAndEnd();
  };

  ws.onclose = () => {
    if (!headersReady) {
      status = 502;
      responseHeaders = { "content-type": "text/plain; charset=utf-8" };
      ensureHeadersReady();
    }
    closeAndEnd();
  };

  const abortHandler = () => {
    status = 499;
    responseHeaders = { "content-type": "text/plain; charset=utf-8" };
    ensureHeadersReady();
    if (streamController && !settled) {
      streamController.enqueue(encoder.encode("Aborted"));
    }

    void fetch(`/proxy-stream-jobs/${encodeURIComponent(jobId)}`, {
      method: "DELETE",
      headers: {
        "risu-auth": auth,
      },
    }).catch(() => {});
    closeAndEnd();
  };
  if (requestSignal?.aborted) abortHandler();
  else requestSignal?.addEventListener("abort", abortHandler, { once: true });

  await waitHeaders;
  requestSignal?.removeEventListener("abort", abortHandler);
  return new Response(pipedReadable, {
    status,
    headers: new Headers(responseHeaders),
  });
}
