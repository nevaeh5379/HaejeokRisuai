import { z } from "zod";
import { describeBoundaryError } from "@risuai/protocol/boundaries/error.ts";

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
 * Callback signature for HTTP request/response body interceptors.
 * HTTP 요청/응답 본문 인터셉터의 콜백 시그니처.
 */
export type BodyIntercepterCallback = (
  body: unknown,
  type: string,
) => Promise<unknown>;

/**
 * Registered body interceptor entry.
 * 등록된 본문 인터셉터 항목.
 */
export type BodyIntercepter = {
  id: string;
  callback: BodyIntercepterCallback;
};

/**
 * Input entry accepted by `addFetchLog`.
 * `addFetchLog`가 받는 입력 항목.
 */
export interface FetchLogInput {
  body: unknown;
  headers?: { [key: string]: string };
  response: unknown;
  success: boolean;
  url: string;
  resType?: string;
  chatId?: string;
  status?: number;
}

/**
 * Stored fetch log entry.
 * 저장된 페치 로그 항목.
 */
export interface StoredFetchLog {
  body: string;
  header: string;
  response: string;
  success: boolean;
  date: string;
  url: string;
  responseType?: string;
  chatId?: string;
  status?: number;
}

/**
 * Metadata describing the outcome of a global fetch attempt.
 * 전역 페치 시도의 결과를 설명하는 메타데이터.
 */
export type FetchLogOutcome = {
  success: boolean;
  status?: number;
};

/**
 * Stringifies a request body, preserving the `undefined` result that
 * `JSON.stringify` produces for non-serializable values.
 * 요청 바디를 문자열화하고, 직렬화할 수 없는 값에 대해
 * `JSON.stringify`가 반환하는 `undefined` 결과를 보존함.
 *
 * @param body - Request body payload. 요청 본문 페이로드.
 * @returns Serialized JSON string, or `undefined`. 직렬화된 JSON 문자열 또는 `undefined`.
 */
export function stringifyFetchBody(body: unknown): string | undefined {
  return JSON.stringify(body);
}

/**
 * Reads a fetch response payload as raw bytes when `rawResponse` is set, or as parsed JSON otherwise.
 * `rawResponse`가 설정되면 원시 바이트로, 아니면 파싱된 JSON으로 페치 응답 페이로드를 읽음.
 *
 * @param response - Fetch response object. 페치 응답 객체.
 * @param rawResponse - Whether to return raw bytes. 원시 바이트 반환 여부.
 * @returns Raw byte array or parsed JSON payload. 원시 바이트 배열 또는 파싱된 JSON 페이로드.
 */
export async function readFetchResponseData(
  response: { arrayBuffer(): Promise<ArrayBuffer>; json(): Promise<unknown> },
  rawResponse: boolean | undefined,
): Promise<unknown> {
  if (rawResponse) {
    return new Uint8Array(await response.arrayBuffer());
  }
  return await response.json();
}

/**
 * Context passed to JSON fetch result builders.
 * JSON 페치 결과 빌더에 전달되는 컨텍스트.
 */
export interface JsonResultContext {
  url: string;
  arg: GlobalFetchArgs;
  log: (
    payload: unknown,
    url: string,
    arg: GlobalFetchArgs,
    outcome: FetchLogOutcome,
  ) => void;
}

/**
 * Builds a `GlobalFetchResult` from response text by parsing JSON when possible and falling back to text.
 * 가능하면 JSON으로 파싱하고 실패 시 텍스트로 대체해 응답 텍스트로부터 `GlobalFetchResult`를 생성함.
 *
 * @param response - Response status and headers. 응답 상태와 헤더.
 * @param text - Raw response body text. 원시 응답 본문 텍스트.
 * @param ctx - Request URL, arguments, and fetch log recorder. 요청 URL, 인자, 페치 로그 기록기.
 * @returns Built global fetch result. 생성된 전역 페치 결과.
 */
export function buildDurableJsonResult(
  response: Response,
  text: string,
  ctx: JsonResultContext,
): GlobalFetchResult {
  const ok = response.ok;
  try {
    const parsed: unknown = JSON.parse(text);
    ctx.log(parsed, ctx.url, ctx.arg, { success: ok, status: response.status });
    return {
      ok,
      data: parsed,
      headers: Object.fromEntries(response.headers),
      status: response.status,
    };
  } catch {
    ctx.log(text, ctx.url, ctx.arg, { success: ok, status: response.status });
    return {
      ok,
      data: text,
      headers: Object.fromEntries(response.headers),
      status: response.status,
    };
  }
}

/**
 * Builds a `GlobalFetchResult` for a proxied text response, explaining HTML error pages on invalid JSON.
 * 프록시된 텍스트 응답용 `GlobalFetchResult`를 생성하며, 잘못된 JSON일 때 HTML 오류 안내를 반환함.
 *
 * @param response - Response status and headers. 응답 상태와 헤더.
 * @param text - Raw response body text. 원시 응답 본문 텍스트.
 * @param ctx - Request URL, arguments, and fetch log recorder. 요청 URL, 인자, 페치 로그 기록기.
 * @returns Built global fetch result. 생성된 전역 페치 결과.
 */
export function buildProxyJsonResult(
  response: Response,
  text: string,
  ctx: JsonResultContext,
): GlobalFetchResult {
  const isSuccess =
    response.ok && response.status >= 200 && response.status < 300;
  try {
    const parsed: unknown = JSON.parse(text);
    ctx.log(parsed, ctx.url, ctx.arg, {
      success: isSuccess,
      status: response.status,
    });
    return {
      ok: isSuccess,
      data: parsed,
      headers: Object.fromEntries(response.headers),
      status: response.status,
    };
  } catch {
    const errorMsg = text.startsWith("<!DOCTYPE")
      ? "Responded HTML. Is your URL, API key, and password correct?"
      : text;
    ctx.log(text, ctx.url, ctx.arg, {
      success: false,
      status: response.status,
    });
    return {
      ok: false,
      data: errorMsg,
      headers: Object.fromEntries(response.headers),
      status: response.status,
    };
  }
}

/**
 * Creates a fetch-log entry formatter/appender backed by the caller's log array.
 * 호출자의 로그 배열에 기록하는 페치 로그 추가 함수를 생성함.
 *
 * @param fetchLogs - Target log list. 대상 로그 목록.
 * @returns Function appending one formatted fetch log entry. 포맷된 페치 로그 항목을 추가하는 함수.
 */
export function createFetchLogAppender(
  fetchLogs: StoredFetchLog[],
): (arg: FetchLogInput) => number {
  return (arg: FetchLogInput): number => {
    fetchLogs.unshift({
      body:
        typeof arg.body === "string"
          ? arg.body
          : JSON.stringify(arg.body, null, 2),
      header: JSON.stringify(arg.headers ?? {}, null, 2),
      response:
        typeof arg.response === "string"
          ? arg.response
          : JSON.stringify(arg.response, null, 2),
      responseType: arg.resType ?? "json",
      success: arg.success,
      date: new Date().toLocaleTimeString(),
      url: arg.url,
      chatId: arg.chatId,
      status: arg.status,
    });
    return 0;
  };
}

/**
 * Creates a global-fetch log appender backed by the caller's bounded log array.
 * 호출자의 제한된 로그 배열에 기록하는 전역 페치 로그 추가 함수를 생성함.
 *
 * @param fetchLogs - Target log list. 대상 로그 목록.
 * @returns Function recording one global fetch outcome. 전역 페치 결과를 기록하는 함수.
 */
export function createGlobalFetchLogAppender(
  fetchLogs: StoredFetchLog[],
): (
  response: unknown,
  url: string,
  arg: GlobalFetchArgs,
  outcome: FetchLogOutcome,
) => void {
  return (
    response: unknown,
    url: string,
    arg: GlobalFetchArgs,
    outcome: FetchLogOutcome,
  ): void => {
    try {
      fetchLogs.unshift({
        body: JSON.stringify(arg.body, null, 2),
        header: JSON.stringify(arg.headers ?? {}, null, 2),
        response: JSON.stringify(response, null, 2),
        success: outcome.success,
        date: new Date().toLocaleTimeString(),
        url,
        chatId: arg.chatId,
        status: outcome.status,
      });
    } catch {
      fetchLogs.unshift({
        body: JSON.stringify(arg.body, null, 2),
        header: JSON.stringify(arg.headers ?? {}, null, 2),
        response: String(response),
        success: outcome.success,
        date: new Date().toLocaleTimeString(),
        url,
        chatId: arg.chatId,
        status: outcome.status,
      });
    }

    if (fetchLogs.length > 20) fetchLogs.pop();
  };
}

const tauriStreamedFetchResultSchema = z.strictObject({
  success: z.boolean().optional(),
  body: z.string().optional(),
});

/**
 * Interprets the Tauri `streamed_fetch` invoke payload and returns an error string when failed.
 * Tauri `streamed_fetch` invoke 페이로드를 해석하고 실패 시 오류 문자열을 반환함.
 *
 * @param res - Raw invoke result value. 원시 invoke 결과 값.
 * @returns Error message when the native request failed, otherwise `null`. 네이티브 요청 실패 시 오류 메시지, 아니면 `null`.
 */
export function readTauriStreamedFetchError(res: unknown): string | null {
  try {
    const parsed = tauriStreamedFetchResultSchema.safeParse(res);
    if (parsed.success && parsed.data.success !== true) {
      return parsed.data.body ?? "";
    }
    return null;
  } catch (e) {
    // Error properties (message/name/stack) are non-enumerable, so
    // JSON.stringify(e) returns "{}" and discards the real cause.
    if (e instanceof Error) {
      return e.message || e.name || "streamed_fetch parse failed";
    }
    return describeBoundaryError(e, String(e));
  }
}

const claudeObserverPayloadSchema = z.strictObject({
  max_tokens: z.number().optional(),
});

/** Validated Claude cache-warming observer payload. 검증된 Claude 캐시 워밍 옵저버 페이로드. */
export type ClaudeObserverPayload = z.infer<typeof claudeObserverPayloadSchema>;

/**
 * Creates a registrar that clones and validates an observed Claude request body.
 * 관찰된 Claude 요청 본문을 복제하고 검증하는 등록기를 생성함.
 *
 * @param apply - Callback storing the cloned payload, URL, and headers. 복제된 페이로드, URL, 헤더를 저장하는 콜백.
 * @returns Registration function accepting arbitrary request bodies. 임의의 요청 본문을 받는 등록 함수.
 */
export function createClaudeObserverRegistrar(
  apply: (
    payload: ClaudeObserverPayload | null,
    url: string,
    headers: { [key: string]: string } | null,
  ) => void,
): (arg: {
  url: string;
  body: unknown;
  headers: { [key: string]: string } | null;
}) => void {
  return (arg) => {
    const clonedBody = safeStructuredClone(arg.body);
    const parsed = claudeObserverPayloadSchema.safeParse(clonedBody);
    const payload = parsed.success ? parsed.data : null;
    if (payload) payload.max_tokens = 10;
    apply(payload, arg.url, arg.headers);
  };
}
