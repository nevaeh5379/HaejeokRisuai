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
 * Resolves the raw URL string of a fetch input, accepting strings, `URL`
 * instances, and `Request` objects.
 * fetch 입력의 원시 URL 문자열을 해석하며 문자열, `URL` 인스턴스,
 * `Request` 객체를 허용함.
 *
 * @param input - Fetch input. fetch 입력.
 * @returns Raw URL string. 원시 URL 문자열.
 */
function resolveRawUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

/**
 * Resolves a raw URL against the normalized base origin, keeping absolute
 * `http(s)` URLs untouched.
 * 정규화된 베이스 출처에 대해 원시 URL을 해석하며, 절대 `http(s)` URL은
 * 그대로 유지함.
 *
 * @param rawUrl - Raw URL string. 원시 URL 문자열.
 * @param normalizedBase - Normalized base origin. 정규화된 베이스 출처.
 * @returns Target URL string. 대상 URL 문자열.
 */
function resolveTargetUrl(rawUrl: string, normalizedBase: string): string {
  if (rawUrl.startsWith("http://") || rawUrl.startsWith("https://")) {
    return rawUrl;
  }
  const path = rawUrl.startsWith("/") ? rawUrl : `/${rawUrl}`;
  return `${normalizedBase}${path}`;
}

/**
 * Builds request headers from the init (or inherited `Request` headers) and
 * attaches the bearer token when none is present.
 * init(또는 상속된 `Request` 헤더)에서 요청 헤더를 만들고, 인증 헤더가
 * 없을 때 베어러 토큰을 첨부함.
 *
 * @param input - Fetch input. fetch 입력.
 * @param init - Fetch init options. fetch init 옵션.
 * @param authToken - Optional bearer token. 선택적 베어러 토큰.
 * @returns Combined headers. 결합된 헤더.
 */
function buildHeaders(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  authToken: string | undefined,
): Headers {
  const inherited = input instanceof Request ? input.headers : undefined;
  const headers = new Headers(init?.headers ?? inherited);
  if (authToken && !headers.has("authorization")) {
    headers.set("authorization", `Bearer ${authToken}`);
  }
  return headers;
}

/**
 * Creates an HTTP transport backed by `globalThis.fetch` for communicating
 * with an external Node server (or a loopback Tauri HTTP server).
 * 외부 Node 서버(또는 루프백 Tauri HTTP 서버)와 통신하기 위해
 * `globalThis.fetch`에 기반한 HTTP 전송 계층을 생성함.
 *
 * @param baseUrl - Base origin URL (e.g. `""` for same-origin or `"http://127.0.0.1:3000"`).
 *   베이스 출처 URL(동일 출처는 `""`, 예: `"http://127.0.0.1:3000"`).
 * @param authToken - Optional bearer token attached to every request.
 *   모든 요청에 첨부되는 선택적 베어러 토큰.
 * @returns Fetch-compatible transport function. fetch 호환 전송 함수.
 */
export function createHttpFetchTransport(
  baseUrl = "",
  authToken?: string,
): FetchTransport {
  let normalizedBase = baseUrl;
  while (normalizedBase.endsWith("/")) {
    normalizedBase = normalizedBase.slice(0, -1);
  }
  return async (input, init) => {
    const targetUrl = resolveTargetUrl(resolveRawUrl(input), normalizedBase);
    const headers = buildHeaders(input, init, authToken);
    return globalThis.fetch(targetUrl, {
      ...init,
      headers,
    });
  };
}

/**
 * Creates a zero-copy `MessageChannel`-backed transport that forwards HTTP
 * `Request` objects to a Dedicated Web Worker running `attachWorkerApiServer`.
 * `attachWorkerApiServer`를 실행하는 전용 Web Worker에 HTTP `Request` 객체를
 * 전달하는 제로 카피 `MessageChannel` 기반 전송 계층을 생성함.
 *
 * @param worker - Dedicated Web Worker instance hosting the local backend API router.
 *   로컬 백엔드 API 라우터를 호스팅하는 전용 Web Worker 인스턴스.
 * @returns Fetch-compatible transport function. fetch 호환 전송 함수.
 */
export function createWorkerFetchTransport(worker: Worker): FetchTransport {
  return async (input, init) => {
    const req = new Request(input, init);
    // Do not gate on `req.body`: Firefox returns `null` for `Request.prototype.body`
    // even when a body was supplied via `init.body`.
    // `req.body`로 분기하지 않음. Firefox는 `init.body`로 본문을 넘겨도
    // `Request.prototype.body`가 `null`을 반환하기 때문임.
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
