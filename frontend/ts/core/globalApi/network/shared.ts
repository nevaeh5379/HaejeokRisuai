export const knownHostes = ["localhost", "127.0.0.1", "0.0.0.0"];
export const webLocalNetworkBlockedMessage =
  "웹에서는 사설망 직접 호출 불가. Tauri 또는 LAN Node self-host 사용";
export const defaultProxyJobHeartbeatSec = 15;
export const nodeProxy2Url = "/proxy2";

/**
 * Arguments for the global fetch function.
 * 전역 페치 함수 인자.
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
 * Result of the global fetch function.
 * 전역 페치 함수 결과.
 */
export interface GlobalFetchResult {
  ok: boolean;
  data: unknown;
  headers: { [key: string]: string };
  status: number;
}

/**
 * Builds an AbortSignal that aborts when either the original signal aborts or the timeout elapses.
 * 원본 시그널이 중단되거나 타임아웃이 경과하면 중단되는 AbortSignal을 생성함.
 *
 * @param originalSignal - Optional caller-provided abort signal. 호출자가 제공한 선택적 중단 시그널.
 * @param timeoutMs - Optional timeout duration in milliseconds. 밀리초 단위의 선택적 타임아웃 시간.
 * @returns Combined signal and cleanup callback. 결합된 시그널과 정리 콜백.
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
 * Uint8Array ReadableStream을 문자열로 변환함.
 *
 * @param stream - Readable stream to convert. 변환할 읽기 스트림.
 * @returns Text content of the stream. 스트림의 텍스트 내용.
 */
export function textifyReadableStream(
  stream: ReadableStream<Uint8Array> | null,
) {
  return new Response(stream).text();
}
