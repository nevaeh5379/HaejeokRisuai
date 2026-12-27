import {
  CAPTURED_FETCH_STACK_MARKER,
  createLazyCallerStackCapture,
  hasStackFrames,
} from "./stackTrace";

const MAX_FALLBACK_URL_LENGTH = 120;

let originalGlobalFetch: typeof globalThis.fetch | null = null;
let installedWrappedFetch: typeof globalThis.fetch | null = null;

/**
 * Extracts the raw URL string from a `fetch()` input argument.
 * `fetch()` 입력 인자에서 원본 URL 문자열을 추출함.
 *
 * @param input - First argument passed to `fetch()`. `fetch()`에 전달된 첫 번째 인자.
 * @returns Raw URL string. 원본 URL 문자열.
 */
function extractRawFetchUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

/**
 * Strips credentials, query parameters, and hash fragments from a fetch URL
 * so diagnostic stack headers never leak API keys or tokens.
 * 진단 스택 헤더에 API 키나 토큰이 노출되지 않도록 페치 URL에서
 * 자격증명, 쿼리 매개변수, 해시 조각을 제거함.
 *
 * @param input - First argument passed to `fetch()`. `fetch()`에 전달된 첫 번째 인자.
 * @returns Sanitized URL summary (`origin + pathname` for HTTP(S), scheme only for non-HTTP(S)). 정제된 URL 요약(HTTP(S)는 `origin + pathname`, 그 외에는 스킴만).
 */
export function sanitizeFetchUrl(input: RequestInfo | URL): string {
  const raw = extractRawFetchUrl(input).trim();
  if (!raw) return "";

  try {
    const base =
      typeof globalThis.location !== "undefined" &&
      typeof globalThis.location.href === "string"
        ? globalThis.location.href
        : undefined;
    const parsed = new URL(raw, base);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return `${parsed.origin}${parsed.pathname}`;
    }
    return parsed.protocol;
  } catch {
    const stripped = raw.split(/[?#]/, 1)[0] ?? "";
    return stripped.slice(0, MAX_FALLBACK_URL_LENGTH);
  }
}

/**
 * Resolves the uppercase HTTP method for a `fetch()` invocation.
 * `fetch()` 호출의 대문자 HTTP 메서드를 결정함.
 *
 * @param input - First argument passed to `fetch()`. `fetch()`에 전달된 첫 번째 인자.
 * @param init - Optional `RequestInit` options. 선택적 `RequestInit` 옵션.
 * @returns Uppercase HTTP method (defaults to `"GET"`). 대문자 HTTP 메서드(기본값 `"GET"`).
 */
export function resolveFetchMethod(
  input: RequestInfo | URL,
  init?: RequestInit,
): string {
  const initMethod = init?.method?.trim();
  if (initMethod) return initMethod.toUpperCase();
  if (typeof Request !== "undefined" && input instanceof Request) {
    const reqMethod = input.method.trim();
    if (reqMethod) return reqMethod.toUpperCase();
  }
  return "GET";
}

/**
 * Attaches the sanitized request summary (and captured `fetch()` call-site stack
 * when the runtime omitted frames, such as Chromium/WebView `TypeError: Failed to fetch`)
 * to a rejected error instance.
 * 거부된 오류 인스턴스에 정제된 요청 요약을 덧붙이며, 런타임이 프레임을 생략한 경우
 * (예: Chromium/WebView의 `TypeError: Failed to fetch`) 수집된 `fetch()` 호출 지점 스택도 함께 붙임.
 *
 * @param error - Rejected or thrown value from `fetch()`. `fetch()`에서 거부되거나 던져진 값.
 * @param method - Uppercase HTTP method. 대문자 HTTP 메서드.
 * @param sanitizedUrl - Sanitized request URL. 정제된 요청 URL.
 * @param readCallerFrames - Lazy reader for caller stack frames. 호출자 스택 프레임 지연 리더.
 */
function attachFetchDiagnostics(
  error: unknown,
  method: string,
  sanitizedUrl: string,
  readCallerFrames: () => string[],
): void {
  if (!(error instanceof Error)) return;

  const rawStack = error.stack?.trim() || `${error.name}: ${error.message}`;
  if (rawStack.includes(CAPTURED_FETCH_STACK_MARKER)) return;

  const header = sanitizedUrl
    ? `${CAPTURED_FETCH_STACK_MARKER} ${method} ${sanitizedUrl}`
    : `${CAPTURED_FETCH_STACK_MARKER} ${method}`;

  let nextStack: string;
  if (error.stack && hasStackFrames(error.stack)) {
    nextStack = `${rawStack}\n${header}`;
  } else {
    const callerFrames = readCallerFrames();
    nextStack =
      callerFrames.length > 0
        ? `${rawStack}\n${header}\n${callerFrames.join("\n")}`
        : `${rawStack}\n${header}`;
  }

  try {
    error.stack = nextStack;
  } catch {
    // Ignore read-only `stack` properties so the original rejection is preserved.
  }
}

/**
 * Wraps a `fetch` implementation so frameless network errors preserve the
 * original `fetch()` call-site stack frames and sanitized request target.
 * 프레임 없는 네트워크 오류가 원래 `fetch()` 호출 지점 스택 프레임과
 * 정제된 요청 대상을 보존하도록 `fetch` 구현을 감쌈.
 *
 * @param baseFetch - Underlying fetch function to wrap. 감쌀 기본 fetch 함수.
 * @returns Instrumented fetch function. 계측된 fetch 함수.
 */
export function createInstrumentedFetch(
  baseFetch: typeof globalThis.fetch,
): typeof globalThis.fetch {
  const wrappedFetch: typeof globalThis.fetch = (input, init) => {
    const readCallerFrames = createLazyCallerStackCapture(wrappedFetch, 2);
    const enrich = (error: unknown): never => {
      attachFetchDiagnostics(
        error,
        resolveFetchMethod(input, init),
        sanitizeFetchUrl(input),
        readCallerFrames,
      );
      throw error;
    };

    try {
      return baseFetch(input, init).catch(enrich);
    } catch (error) {
      return enrich(error);
    }
  };
  return wrappedFetch;
}

/**
 * Installs the `fetch()` call-site stack capture wrapper on `globalThis.fetch`
 * once per runtime so unhandled frameless `TypeError: Failed to fetch` errors
 * retain their real call site instead of only showing the global rejection handler.
 * 처리되지 않은 프레임 없는 `TypeError: Failed to fetch` 오류가 전역 거부 핸들러만
 * 표시하는 대신 실제 호출 지점을 보존하도록 `globalThis.fetch`에 스택 캡처 래퍼를 설치함.
 */
export function installFetchErrorStackCapture(): void {
  if (typeof globalThis.fetch !== "function") return;
  if (globalThis.fetch === installedWrappedFetch) return;

  originalGlobalFetch = globalThis.fetch;
  const boundFetch = originalGlobalFetch.bind(globalThis);
  installedWrappedFetch = createInstrumentedFetch(boundFetch);
  globalThis.fetch = installedWrappedFetch;
}

/**
 * Restores the original `globalThis.fetch` if it is currently wrapped by
 * `installFetchErrorStackCapture()`. Intended for tests.
 * `installFetchErrorStackCapture()`로 감싸진 상태라면 원래 `globalThis.fetch`를
 * 복원함. 테스트용.
 */
export function uninstallFetchErrorStackCapture(): void {
  if (originalGlobalFetch && globalThis.fetch === installedWrappedFetch) {
    globalThis.fetch = originalGlobalFetch;
  }
  originalGlobalFetch = null;
  installedWrappedFetch = null;
}
