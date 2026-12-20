export const knownHostes = ["localhost", "127.0.0.1", "0.0.0.0"];
export const webLocalNetworkBlockedMessage =
  "웹에서는 사설망 직접 호출 불가. Tauri 또는 LAN Node self-host 사용";
export const defaultProxyJobHeartbeatSec = 15;
export const nodeProxy2Url = "/proxy2";

/**
 * Interface representing the arguments for the global fetch function.
 *
 * @interface GlobalFetchArgs
 * @property {boolean} [plainFetchForce] - Whether to force plain fetch.
 * @property {unknown} [body] - The body of the request.
 * @property {{ [key: string]: string }} [headers] - The headers of the request.
 * @property {boolean} [rawResponse] - Whether to return the raw response.
 * @property {'POST' | 'GET'} [method] - The HTTP method to use.
 * @property {AbortSignal} [abortSignal] - The abort signal to cancel the request.
 * @property {boolean} [useRisuToken] - Whether to use the Risu token.
 * @property {string} [chatId] - The chat ID associated with the request.
 */
export interface GlobalFetchArgs {
  plainFetchForce?: boolean;
  plainFetchDeforce?: boolean;
  body?: unknown;
  headers?: { [key: string]: string };
  rawResponse?: boolean;
  method?: "POST" | "GET";
  abortSignal?: AbortSignal;
  useRisuToken?: boolean;
  chatId?: string;
  interceptor?: string;
  requestTimeoutMs?: number;
  networkRoute?: "auto" | "local_network";
}

/**
 * Interface representing the result of the global fetch function.
 *
 * @interface GlobalFetchResult
 * @property {boolean} ok - Whether the request was successful.
 * @property {unknown} data - The data returned from the request.
 * @property {{ [key: string]: string }} headers - The headers returned from the request.
 */
export interface GlobalFetchResult {
  ok: boolean;
  data: unknown;
  headers: { [key: string]: string };
  status: number;
}

/**
 * Builds an AbortSignal that aborts when either the original signal aborts or the timeout elapses.
 * 원본 시그널이 중단되거나 타임아웃이 경과하면 중단되는 AbortSignal을 생성합니다.
 *
 * @param originalSignal - Optional caller-provided abort signal. / 호출자가 제공한 선택적 중단 시그널입니다.
 * @param timeoutMs - Optional timeout duration in milliseconds. / 밀리초 단위의 선택적 타임아웃 시간입니다.
 * @returns The combined signal and a cleanup callback. / 결합된 시그널과 정리 콜백을 반환합니다.
 */
export function buildTimeoutSignal(
  originalSignal?: AbortSignal,
  timeoutMs?: number,
) {
  if (!timeoutMs || timeoutMs <= 0) {
    return {
      signal: originalSignal,
      cleanup: () => {
        /* no-op */
      },
    };
  }

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (originalSignal) {
    if (originalSignal.aborted) controller.abort();
    else originalSignal.addEventListener("abort", onAbort, { once: true });
  }

  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timeoutId);
      originalSignal?.removeEventListener("abort", onAbort);
    },
  };
}

/**
 * Converts a ReadableStream of Uint8Array to a text string.
 *
 * @param {ReadableStream<Uint8Array>} stream - The readable stream to convert.
 * @returns {Promise<string>} A promise that resolves to the text content of the stream.
 */
export function textifyReadableStream(
  stream: ReadableStream<Uint8Array> | null,
) {
  return new Response(stream).text();
}
