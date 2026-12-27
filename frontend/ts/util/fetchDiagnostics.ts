import {
  CAPTURED_FETCH_STACK_MARKER,
  createLazyCallerStackCapture,
  hasStackFrames,
} from "./stackTrace";

let originalGlobalFetch: typeof globalThis.fetch | null = null;
let installedWrappedFetch: typeof globalThis.fetch | null = null;

const EMBEDDED_URL_PATTERN = /https?:\/\/[^\s"<>]+/gi;

/**
 * Extracts the raw URL string from a `fetch()` input argument safely.
 * `fetch()` 입력 인자에서 원본 URL 문자열을 안전하게 추출함.
 *
 * @param input - First argument passed to `fetch()`. `fetch()`에 전달된 첫 번째 인자.
 * @returns Raw URL string, or empty string if unreadable. 원본 URL 문자열, 읽을 수 없으면 빈 문자열.
 */
function extractRawFetchUrl(input: unknown): string {
  try {
    if (typeof input === "string") return input;
    if (input instanceof URL) {
      return typeof input.href === "string" ? input.href : "";
    }
    if (typeof Request !== "undefined" && input instanceof Request) {
      return typeof input.url === "string" ? input.url : "";
    }
  } catch {
    // Ignore hostile or invalid input objects so the underlying fetch reports the real error.
    // 잘못되거나 예외를 던지는 입력 객체는 무시하여 기본 fetch가 원래 오류를 보고하게 함.
  }
  return "";
}

/**
 * Redacts a URL down to its HTTP(S) origin (or scheme only for non-HTTP(S))
 * so diagnostic traces never expose credentials, path tokens, query strings,
 * or hash fragments. Returns an empty string when parsing fails.
 * 진단 트레이스에 자격증명, 경로 토큰, 쿼리 문자열, 해시 조각이 노출되지 않도록
 * URL을 HTTP(S) 오리진(비-HTTP(S)는 스킴만)으로 축소함. 파싱 실패 시 빈 문자열을 반환함.
 *
 * @param input - First argument passed to `fetch()`. `fetch()`에 전달된 첫 번째 인자.
 * @returns Sanitized origin/scheme summary, or empty string on parse failure. 정제된 오리진/스킴 요약, 파싱 실패 시 빈 문자열.
 */
export function sanitizeFetchUrl(input: RequestInfo | URL): string {
  try {
    const raw = extractRawFetchUrl(input).trim();
    if (!raw) return "";

    const base =
      typeof globalThis.location !== "undefined" &&
      typeof globalThis.location.href === "string"
        ? globalThis.location.href
        : undefined;
    const parsed = new URL(raw, base);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.origin;
    }
    return parsed.protocol;
  } catch {
    return "";
  }
}

/**
 * Splits unmatched trailing closing parentheses from a URL candidate so
 * parenthesized URLs keep surrounding punctuation while URLs with balanced
 * parentheses (such as `/a(b)?key=SECRET`) are redacted as a single URL.
 * 괄호로 감싼 URL의 바깥 닫는 괄호는 보존하되, 균형 잡힌 괄호가 포함된
 * URL(`/a(b)?key=SECRET`)은 하나의 URL로 정제되도록 끝부분 짝 없는 `)`를 분리함.
 *
 * @param candidate - Raw URL token matched from text. 텍스트에서 매칭된 원본 URL 토큰.
 * @returns Core URL and trailing unmatched suffix. 핵심 URL과 끝부분 짝 없는 접미사.
 */
function splitUnmatchedTrailingDelimiters(
  candidate: string,
  precededBySingleQuote: boolean,
): {
  core: string;
  suffix: string;
} {
  let core = candidate;
  let suffix = "";
  if (precededBySingleQuote && core.endsWith("'")) {
    core = core.slice(0, -1);
    suffix = "'";
  }
  let openCount = 0;
  let closeCount = 0;
  for (const ch of core) {
    if (ch === "(") openCount += 1;
    else if (ch === ")") closeCount += 1;
  }
  while (core.endsWith(")") && closeCount > openCount) {
    core = core.slice(0, -1);
    suffix = ")" + suffix;
    closeCount -= 1;
  }
  return { core, suffix };
}

/**
 * Redacts credentials, path tokens, query strings, and hash fragments from
 * HTTP(S) URLs embedded inside a non-frame error message line.
 * 스택 프레임이 아닌 오류 메시지 줄에 포함된 HTTP(S) URL에서
 * 자격증명, 경로 토큰, 쿼리 문자열, 해시 조각을 제거함.
 *
 * @param line - Non-frame error text line. 스택 프레임이 아닌 오류 텍스트 줄.
 * @returns Redacted line with embedded HTTP(S) URLs reduced to origin or `<redacted-url>`. 포함된 HTTP(S) URL을 오리진 또는 `<redacted-url>`로 축소한 줄.
 */
export function redactUrlsInErrorMessageLine(line: string): string {
  return line.replace(
    EMBEDDED_URL_PATTERN,
    (candidate, offset: number, fullLine: string) => {
      const precededBySingleQuote =
        offset > 0 && fullLine.charAt(offset - 1) === "'";
      const { core, suffix } = splitUnmatchedTrailingDelimiters(
        candidate,
        precededBySingleQuote,
      );
      try {
        const parsed = new URL(core);
        return `${parsed.origin}${suffix}`;
      } catch {
        return `<redacted-url>${suffix}`;
      }
    },
  );
}

/**
 * Resolves the uppercase HTTP method for a `fetch()` invocation safely.
 * `fetch()` 호출의 대문자 HTTP 메서드를 안전하게 결정함.
 *
 * @param input - First argument passed to `fetch()`. `fetch()`에 전달된 첫 번째 인자.
 * @param init - Optional `RequestInit` options. 선택적 `RequestInit` 옵션.
 * @returns Uppercase HTTP method (defaults to `"GET"`). 대문자 HTTP 메서드(기본값 `"GET"`).
 */
export function resolveFetchMethod(
  input: RequestInfo | URL,
  init?: RequestInit,
): string {
  try {
    const initMethod =
      init && typeof init.method === "string" ? init.method.trim() : "";
    if (initMethod) return initMethod.toUpperCase();
    if (
      typeof Request !== "undefined" &&
      input instanceof Request &&
      typeof input.method === "string"
    ) {
      const reqMethod = input.method.trim();
      if (reqMethod) return reqMethod.toUpperCase();
    }
  } catch {
    // Fall back to GET if inspecting method throws on invalid inputs.
    // 잘못된 입력에서 메서드 조회가 예외를 던지면 GET으로 폴백함.
  }
  return "GET";
}

/**
 * Safely reads the raw stack string of an Error without throwing on hostile getters.
 * 예외를 던지는 getter에서도 안전하게 Error의 원본 스택 문자열을 읽음.
 *
 * @param error - Error instance to inspect. 검사할 Error 인스턴스.
 * @returns Raw stack string, or `undefined` if unavailable. 원본 스택 문자열, 사용할 수 없으면 `undefined`.
 */
function safeReadErrorStack(error: Error): string | undefined {
  try {
    const raw = error.stack;
    return typeof raw === "string" ? raw : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Redacts embedded URLs in the non-frame message header lines of a stack string.
 * 스택 문자열에서 프레임이 아닌 메시지 헤더 줄에 포함된 URL을 정제함.
 *
 * @param rawStack - Raw stack trace string. 원본 스택 트레이스 문자열.
 * @returns Stack string with message lines redacted and frame lines preserved. 메시지 줄은 정제되고 프레임 줄은 보존된 스택 문자열.
 */
export function redactNonFrameLines(rawStack: string): string {
  return rawStack
    .split("\n")
    .map((line) => (hasStackFrames(line) ? line : redactUrlsInErrorMessageLine(line)))
    .join("\n");
}

/**
 * Attaches the sanitized request summary (and captured `fetch()` call-site stack
 * when the runtime omitted frames, such as Chromium/WebView `TypeError: Failed to fetch`)
 * to a rejected error instance. Never throws so the original rejection is preserved.
 * 거부된 오류 인스턴스에 정제된 요청 요약을 덧붙이며, 런타임이 프레임을 생략한 경우
 * (예: Chromium/WebView의 `TypeError: Failed to fetch`) 수집된 `fetch()` 호출 지점 스택도 함께 붙임.
 * 원래 거부가 보존되도록 절대 예외를 던지지 않음.
 *
 * @param error - Rejected or thrown value from `fetch()`. `fetch()`에서 거부되거나 던져진 값.
 * @param method - Uppercase HTTP method. 대문자 HTTP 메서드.
 * @param sanitizedUrl - Sanitized request origin/scheme. 정제된 요청 오리진/스킴.
 * @param readCallerFrames - Lazy reader for caller stack frames. 호출자 스택 프레임 지연 리더.
 */
function attachFetchDiagnostics(
  error: unknown,
  method: string,
  sanitizedUrl: string,
  readCallerFrames: () => string[],
): void {
  try {
    if (!(error instanceof Error)) return;

    const existingStack = safeReadErrorStack(error);
    const rawStack =
      existingStack?.trim() || `${error.name}: ${error.message}`;
    if (rawStack.includes(CAPTURED_FETCH_STACK_MARKER)) return;

    const safeBaseStack = redactNonFrameLines(rawStack);
    const header = sanitizedUrl
      ? `${CAPTURED_FETCH_STACK_MARKER} ${method} ${sanitizedUrl}`
      : `${CAPTURED_FETCH_STACK_MARKER} ${method}`;

    let nextStack: string;
    if (existingStack && hasStackFrames(existingStack)) {
      nextStack = `${safeBaseStack}\n${header}`;
    } else {
      const callerFrames = readCallerFrames();
      nextStack =
        callerFrames.length > 0
          ? `${safeBaseStack}\n${header}\n${callerFrames.join("\n")}`
          : `${safeBaseStack}\n${header}`;
    }

    error.stack = nextStack;
  } catch {
    // Ignore diagnostic or read-only `stack` failures so the original rejection is preserved.
    // 진단 실패나 읽기 전용 `stack` 속성 오류는 무시하여 원래 거부를 그대로 보존함.
  }
}

/**
 * Wraps a `fetch` implementation so frameless network errors preserve the
 * original `fetch()` call-site stack frames and sanitized request origin.
 * 프레임 없는 네트워크 오류가 원래 `fetch()` 호출 지점 스택 프레임과
 * 정제된 요청 오리진을 보존하도록 `fetch` 구현을 감쌈.
 *
 * @param baseFetch - Underlying fetch function to wrap. 감쌀 기본 fetch 함수.
 * @returns Instrumented fetch function. 계측된 fetch 함수.
 */
export function createInstrumentedFetch(
  baseFetch: typeof globalThis.fetch,
): typeof globalThis.fetch {
  const wrappedFetch: typeof globalThis.fetch = (input, init) => {
    // Extract primitive metadata eagerly so the rejection closure never retains
    // `input` or large `init.body` buffers across the lifetime of an in-flight request.
    // 진행 중인 요청 수명 동안 거부 클로저가 `input`이나 대용량 `init.body` 버퍼를
    // 붙잡지 않도록 원시 메타데이터만 미리 추출함.
    const method = resolveFetchMethod(input, init);
    const sanitizedUrl = sanitizeFetchUrl(input);
    const readCallerFrames = createLazyCallerStackCapture(wrappedFetch, 2);

    const enrich = (error: unknown): never => {
      attachFetchDiagnostics(error, method, sanitizedUrl, readCallerFrames);
      throw error;
    };

    let pending: Promise<Response>;
    try {
      pending = baseFetch(input, init);
    } catch (error) {
      return enrich(error);
    }
    return pending.catch(enrich);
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
