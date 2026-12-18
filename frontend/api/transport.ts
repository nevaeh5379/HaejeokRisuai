//TODO Files requiring code review
import type {
  WorkerFetchRequestMessage,
  WorkerFetchResponseMessage,
} from "../../backend/runtimes/worker/workerServer.ts";

/** Standard Fetch-compatible transport function shared across all environments. */
export type FetchTransport = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

/**
 * Creates an HTTP transport backed by `globalThis.fetch` for communicating
 * with an external Node server (or a loopback Tauri HTTP server).
 *
 * @param baseUrl - Base origin URL (e.g. `""` for same-origin or `"http://127.0.0.1:3000"`).
 * @param authToken - Optional bearer token attached to every request.
 * @returns Fetch-compatible transport function.
 */
export function createHttpFetchTransport(
  baseUrl = "",
  authToken?: string,
): FetchTransport {
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  return async (input, init) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const targetUrl =
      rawUrl.startsWith("http://") || rawUrl.startsWith("https://")
        ? rawUrl
        : `${normalizedBase}${rawUrl.startsWith("/") ? rawUrl : `/${rawUrl}`}`;

    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    if (authToken && !headers.has("authorization")) {
      headers.set("authorization", `Bearer ${authToken}`);
    }

    return globalThis.fetch(targetUrl, {
      ...init,
      headers,
    });
  };
}

/**
 * Creates a zero-copy `MessageChannel`-backed transport that forwards HTTP
 * `Request` objects to a Dedicated Web Worker running `attachWorkerApiServer`.
 *
 * @param worker - Dedicated Web Worker instance hosting the local backend API router.
 * @returns Fetch-compatible transport function.
 */
export function createWorkerFetchTransport(worker: Worker): FetchTransport {
  return async (input, init) => {
    const req = new Request(input, init);
    // Do not gate on `req.body`: Firefox returns `null` for `Request.prototype.body`
    // even when a body was supplied via `init.body`.
    // `req.body`로 분기하지 않습니다. Firefox는 `init.body`로 본문을 넘겨도
    // `Request.prototype.body`가 `null`을 반환하기 때문입니다.
    const method = req.method.toUpperCase();
    let body: ArrayBuffer | null = null;
    if (method !== "GET" && method !== "HEAD") {
      const buf = await req.arrayBuffer();
      body = buf.byteLength > 0 ? buf : null;
    }
    const { port1, port2 } = new MessageChannel();

    return new Promise<Response>((resolve, reject) => {
      port1.onmessage = (event: MessageEvent<WorkerFetchResponseMessage>) => {
        port1.close();
        const data = event.data;
        resolve(
          new Response(data.body, {
            status: data.status,
            headers: data.headers,
          }),
        );
      };
      port1.onmessageerror = () => {
        port1.close();
        reject(new Error("Worker transport failed to deserialize response"));
      };

      const payload: WorkerFetchRequestMessage = {
        url: req.url,
        method: req.method,
        headers: Array.from(req.headers.entries()),
        body,
      };
      const transfer: Transferable[] = [port2];
      if (body) transfer.push(body);

      worker.postMessage(payload, transfer);
    });
  };
}
