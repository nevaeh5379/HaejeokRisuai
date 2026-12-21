import { fetch as TauriHTTPFetch } from "@tauri-apps/plugin-http";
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
import { addFetchLogInGlobalFetch } from "./fetchLog";
import { fetchNative } from "./fetchNative";
import {
  buildTimeoutSignal,
  knownHostes,
  nodeProxy2Url,
  webLocalNetworkBlockedMessage,
  type GlobalFetchArgs,
  type GlobalFetchResult,
} from "./shared";

type GlobalFetchRoute = {
  useLocalNetworkRoute: boolean;
  browserLocalNetwork: boolean;
  forcePlainFetch: boolean;
  webBlocked: boolean;
};

/**
 * Computes whether the plain fetch transport must be forced for the given
 * host and request flags.
 * 주어진 호스트와 요청 플래그에 대해 일반 페치 전송을 강제해야 하는지
 * 계산합니다.
 */
function computeForcePlainFetch(
  urlHost: string,
  arg: GlobalFetchArgs,
  usePlainFetch: boolean,
  useLocalNetworkRoute: boolean,
): boolean {
  return (
    (knownHostes.includes(urlHost) && !isTauri) ||
    usePlainFetch ||
    Boolean(arg.plainFetchForce)
  ) && !arg.plainFetchDeforce && !useLocalNetworkRoute;
}

/**
 * Resolves the transport routing flags for a global fetch attempt from the
 * URL, host allowlist, and persisted plain-fetch setting.
 * URL, 호스트 허용 목록, 및 저장된 일반 페치 설정으로부터 전역 페치 시도의
 * 전송 라우팅 플래그를 해석합니다.
 */
function resolveRoute(
  url: string,
  arg: GlobalFetchArgs,
  usePlainFetch: boolean,
): GlobalFetchRoute {
  const urlHost = new URL(url).hostname;
  const useLocalNetworkRoute =
    arg.networkRoute === "local_network" && isLocalNetworkUrl(url);
  const browserLocalNetwork =
    !isTauri &&
    !isCapacitor &&
    !isNodeServer &&
    canUseBrowserLocalNetwork(url, window.location.href);
  return {
    useLocalNetworkRoute,
    browserLocalNetwork,
    forcePlainFetch: computeForcePlainFetch(
      urlHost,
      arg,
      usePlainFetch,
      useLocalNetworkRoute,
    ),
    webBlocked:
      !isTauri && !isCapacitor && !isNodeServer && !browserLocalNetwork,
  };
}

/**
 * Returns the blocked-request message when a local or known-host request is
 * attempted from the browser-only web environment, otherwise null.
 * 브라우저 전용 웹 환경에서 로컬 또는 알려진 호스트 요청을 시도할 때
 * 차단 메시지 반환, 그렇지 않으면 null.
 */
function getBlockedMessage(url: string, route: GlobalFetchRoute): string | null {
  if (!route.webBlocked) return null;
  if (route.useLocalNetworkRoute) return webLocalNetworkBlockedMessage;
  if (knownHostes.includes(new URL(url).hostname)) {
    return "You are trying local request on web version. This is not allowed due to browser security policy. Use the desktop version instead, or use a tunneling service like ngrok and set the CORS to allow all.";
  }
  return null;
}

/**
 * Runs every registered body interceptor, replacing the request body with
 * each truthy interceptor result in registration order.
 * 등록된 모든 바디 인터셉터를 실행하며, 등록 순서대로 각 참인 인터셉터
 * 결과로 요청 바디를 교체합니다.
 */
async function applyBodyInterceptors(arg: GlobalFetchArgs): Promise<void> {
  const interceptorId = arg.interceptor;
  if (!interceptorId) return;
  for (const interceptor of bodyIntercepterStore) {
    try {
      const next = await interceptor.callback(arg.body, interceptorId);
      if (next) arg.body = next;
    } catch (e) {
      console.error(e);
    }
  }
}

/**
 * Builds a GlobalFetchResult from a durable model job response, honoring the
 * raw-response flag and falling back to plain text when JSON parsing fails.
 * 원본 응답 플래그를 존중하고 JSON 파싱 실패 시 일반 텍스트로 대체하여
 * 내구성 모델 작업 응답으로부터 GlobalFetchResult를 생성합니다.
 */
async function buildDurableResult(
  response: Response,
  url: string,
  arg: GlobalFetchArgs,
): Promise<GlobalFetchResult> {
  const ok = response.ok;
  if (arg.rawResponse) {
    const data: unknown = new Uint8Array(await response.arrayBuffer());
    addFetchLogInGlobalFetch("Uint8Array Response", url, arg, {
      success: ok,
      status: response.status,
    });
    return {
      ok,
      data,
      headers: Object.fromEntries(response.headers),
      status: response.status,
    };
  }
  const text = await response.text();
  try {
    const parsed: unknown = JSON.parse(text);
    addFetchLogInGlobalFetch(parsed, url, arg, {
      success: ok,
      status: response.status,
    });
    return {
      ok,
      data: parsed,
      headers: Object.fromEntries(response.headers),
      status: response.status,
    };
  } catch {
    addFetchLogInGlobalFetch(text, url, arg, {
      success: ok,
      status: response.status,
    });
    return {
      ok,
      data: text,
      headers: Object.fromEntries(response.headers),
      status: response.status,
    };
  }
}

/**
 * Attempts the durable model job transport when eligible, returning null to
 * fall back to the legacy path or a result when the job handled the request.
 * 자격가 있을 때 내구성 모델 작업 전송을 시도하고, 레거시 경로로 대체하려면
 * null을 반환하거나 작업이 요청을 처리한 경우 결과를 반환합니다.
 */
async function tryDurableModelJob(
  url: string,
  arg: GlobalFetchArgs,
): Promise<GlobalFetchResult | null> {
  if (
    !(
      isNodeServer &&
      arg.chatId &&
      getDurableGenerationContext(arg.chatId) &&
      (arg.method ?? "POST") === "POST"
    )
  ) {
    return null;
  }
  const durableBody =
    arg.body instanceof URLSearchParams
      ? arg.body.toString()
      : JSON.stringify(arg.body);
  try {
    const response = await fetchViaDurableModelJob(url, {
      body: durableBody,
      headers: arg.headers,
      method: "POST",
      signal: arg.abortSignal,
      requestTimeoutMs: arg.requestTimeoutMs,
      generationId: arg.chatId,
      interceptor: arg.interceptor,
    });
    return await buildDurableResult(response, url, arg);
  } catch (error) {
    if (!(error instanceof DurableModelJobUnavailableError)) {
      return { ok: false, data: `${error}`, headers: {}, status: 409 };
    }

    console.warn(
      "[ModelJob] durable transport unavailable; using the existing request path",
      error,
    );
    return null;
  }
}

/**
 * Picks the concrete transport implementation for the resolved route flags
 * and executes the request with it.
 * 해석된 라우팅 플래그에 따라 구체적인 전송 구현을 선택하고 해당 구현으로
 * 요청을 실행합니다.
 */
async function runTransport(
  url: string,
  arg: GlobalFetchArgs,
  route: GlobalFetchRoute,
): Promise<GlobalFetchResult> {
  if (route.useLocalNetworkRoute) {
    if (route.browserLocalNetwork) return await fetchWithPlainFetch(url, arg);
    if (isTauri) return await fetchWithTauri(url, arg);
    if (isCapacitor) return await fetchWithPlainFetch(url, arg);
    return await fetchWithProxy(url, arg);
  }
  if (route.forcePlainFetch) return await fetchWithPlainFetch(url, arg);

  //userScriptFetch is provided by userscript
  if (window.userScriptFetch) return await fetchWithUSFetch(url, arg);

  if (isTauri) return await fetchWithTauri(url, arg);

  if (isNodeServer) return await fetchWithProxy(url, arg);

  return await fetchWithPlainFetch(url, arg);
}

/**
 * Performs a global fetch request.
 *
 * @param {string} url - The URL to fetch.
 * @param {GlobalFetchArgs} [arg={}] - The arguments for the fetch request.
 * @returns {Promise<GlobalFetchResult>} - The result of the fetch request.
 */
export async function globalFetch(
  url: string,
  arg: GlobalFetchArgs = {},
): Promise<GlobalFetchResult> {
  try {
    if (arg.abortSignal?.aborted) {
      return { ok: false, data: "aborted", headers: {}, status: 400 };
    }
    const sql = await getSqlStorage();
    const usePlainFetch = (await sql.setting.get("usePlainFetch")) ?? false;
    const route = resolveRoute(url, arg, usePlainFetch);

    const blockedMessage = getBlockedMessage(url, route);
    if (blockedMessage !== null) {
      return {
        ok: false,
        headers: {},
        status: 400,
        data: blockedMessage,
      };
    }

    await applyBodyInterceptors(arg);

    const durableResult = await tryDurableModelJob(url, arg);
    if (durableResult) return durableResult;

    const timeoutSignal = buildTimeoutSignal(
      arg.abortSignal,
      arg.requestTimeoutMs,
    );
    const requestArg =
      timeoutSignal.signal === arg.abortSignal
        ? arg
        : { ...arg, abortSignal: timeoutSignal.signal };

    try {
      return await runTransport(url, requestArg, route);
    } finally {
      timeoutSignal.cleanup();
    }
  } catch (error) {
    console.error(error);
    return { ok: false, data: `${error}`, headers: {}, status: 400 };
  }
}

/**
 * Stringifies a request body, preserving the undefined result that
 * `JSON.stringify` produces for non-serializable values.
 * 요청 바디를 문자열화하며, 직렬화할 수 없는 값에 대해
 * `JSON.stringify`가 반환하는 undefined 결과를 보존합니다.
 */
function stringifyBody(body: unknown): string | undefined {
  return JSON.stringify(body);
}

/**
 * Performs a fetch request using plain fetch.
 *
 * @param {string} url - The URL to fetch.
 * @param {GlobalFetchArgs} arg - The arguments for the fetch request.
 * @returns {Promise<GlobalFetchResult>} - The result of the fetch request.
 */
async function fetchWithPlainFetch(
  url: string,
  arg: GlobalFetchArgs,
): Promise<GlobalFetchResult> {
  try {
    const headers = { "Content-Type": "application/json", ...arg.headers };
    // Capacitor's patched fetch reads non-JSON POST responses as text, which
    // corrupts binary payloads such as NovelAI's ZIP before arrayBuffer() runs.
    const serialized = stringifyBody(arg.body);
    const response =
      isCapacitor && arg.rawResponse
        ? await fetchNative(url, {
            body: serialized ?? "",
            headers,
            method: arg.method ?? "POST",
            signal: arg.abortSignal,
            requestTimeoutMs: arg.requestTimeoutMs,
            logFetch: false,
          })
        : await fetch(new URL(url), {
            body: serialized,
            headers,
            method: arg.method ?? "POST",
            signal: arg.abortSignal,
          });
    const data: unknown = arg.rawResponse
      ? new Uint8Array(await response.arrayBuffer())
      : await response.json();
    const ok = response.ok && response.status >= 200 && response.status < 300;
    addFetchLogInGlobalFetch(data, url, arg, {
      success: ok,
      status: response.status,
    });
    return {
      ok,
      data,
      headers: Object.fromEntries(response.headers),
      status: response.status,
    };
  } catch (error) {
    return { ok: false, data: `${error}`, headers: {}, status: 400 };
  }
}

/**
 * Performs a fetch request using userscript provided fetch.
 *
 * @param {string} url - The URL to fetch.
 * @param {GlobalFetchArgs} arg - The arguments for the fetch request.
 * @returns {Promise<GlobalFetchResult>} - The result of the fetch request.
 */
async function fetchWithUSFetch(
  url: string,
  arg: GlobalFetchArgs,
): Promise<GlobalFetchResult> {
  try {
    const headers = { "Content-Type": "application/json", ...arg.headers };
    const response = await userScriptFetch(url, {
      body: JSON.stringify(arg.body),
      headers,
      method: arg.method ?? "POST",
      signal: arg.abortSignal,
    });
    const data: unknown = arg.rawResponse
      ? new Uint8Array(await response.arrayBuffer())
      : await response.json();
    const ok = response.ok && response.status >= 200 && response.status < 300;
    addFetchLogInGlobalFetch(data, url, arg, {
      success: ok,
      status: response.status,
    });
    return {
      ok,
      data,
      headers: Object.fromEntries(response.headers),
      status: response.status,
    };
  } catch (error) {
    return { ok: false, data: `${error}`, headers: {}, status: 400 };
  }
}

/**
 * Performs a fetch request using Tauri.
 *
 * @param {string} url - The URL to fetch.
 * @param {GlobalFetchArgs} arg - The arguments for the fetch request.
 * @returns {Promise<GlobalFetchResult>} - The result of the fetch request.
 */
async function fetchWithTauri(
  url: string,
  arg: GlobalFetchArgs,
): Promise<GlobalFetchResult> {
  try {
    const headers = { "Content-Type": "application/json", ...arg.headers };
    const response = await TauriHTTPFetch(new URL(url), {
      body: JSON.stringify(arg.body),
      headers,
      method: arg.method ?? "POST",
      signal: arg.abortSignal,
    });
    const data: unknown = arg.rawResponse
      ? new Uint8Array(await response.arrayBuffer())
      : await response.json();
    const ok = response.status >= 200 && response.status < 300;
    addFetchLogInGlobalFetch(data, url, arg, {
      success: ok,
      status: response.status,
    });
    return {
      ok,
      data,
      headers: Object.fromEntries(response.headers),
      status: response.status,
    };
  } catch (error) {
    return { ok: false, data: `${error}`, headers: {}, status: 400 };
  }
}

/**
 * Builds the `/proxy2` relay headers for a proxied global fetch request.
 * 프록시된 전역 페치 요청을 위한 `/proxy2` 중계 헤더를 생성합니다.
 */
function buildProxyHeaders(
  url: string,
  arg: GlobalFetchArgs,
  nodeProxyAuth: string | null,
  requestLocation: string | null | undefined,
): { [key: string]: string } {
  return {
    "risu-header": encodeURIComponent(JSON.stringify(arg.headers)),
    "risu-url": encodeURIComponent(url),
    "Content-Type": proxyContentType(arg),
    ...(arg.useRisuToken && { "x-risu-tk": "use" }),
    ...(arg.requestTimeoutMs && {
      "risu-timeout-ms": Math.max(
        1,
        Math.floor(arg.requestTimeoutMs),
      ).toString(),
    }),
    ...(nodeProxyAuth && { "risu-auth": nodeProxyAuth }),
    ...(requestLocation && {
      "risu-location": requestLocation,
    }),
  };
}

/**
 * Returns the Content-Type for a proxied request based on the body kind.
 * 바디 종류에 따라 프록시 요청의 Content-Type을 반환합니다.
 */
function proxyContentType(arg: GlobalFetchArgs): string {
  return arg.body instanceof URLSearchParams
    ? "application/x-www-form-urlencoded"
    : "application/json";
}

/**
 * Builds the final proxied result from the response text, parsing JSON when
 * possible and explaining likely HTML error pages otherwise.
 * 응답 텍스트로부터 최종 프록시 결과를 생성하며, 가능하면 JSON으로
 * 파싱하고 그렇지 않으면 잘못된 HTML 오류 페이지를 설명합니다.
 */
function buildProxyTextResult(
  response: Response,
  text: string,
  url: string,
  arg: GlobalFetchArgs,
): GlobalFetchResult {
  const isSuccess =
    response.ok && response.status >= 200 && response.status < 300;
  try {
    const parsed: unknown = JSON.parse(text);
    addFetchLogInGlobalFetch(parsed, url, arg, {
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
    addFetchLogInGlobalFetch(text, url, arg, {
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
 * Performs a fetch request using a proxy.
 *
 * @param {string} url - The URL to fetch.
 * @param {GlobalFetchArgs} arg - The arguments for the fetch request.
 * @returns {Promise<GlobalFetchResult>} - The result of the fetch request.
 */
async function fetchWithProxy(
  url: string,
  arg: GlobalFetchArgs,
): Promise<GlobalFetchResult> {
  try {
    const furl = nodeProxy2Url;
    const sql = await getSqlStorage();
    const requestLocation = await sql.setting.get("requestLocation");
    arg.headers ??= {};
    arg.headers["Content-Type"] ??= proxyContentType(arg);
    const nodeProxyAuth = isNodeServer ? await getNodeServerProxyAuth() : null;
    const headers = buildProxyHeaders(url, arg, nodeProxyAuth, requestLocation);

    const body =
      arg.body instanceof URLSearchParams
        ? arg.body.toString()
        : stringifyBody(arg.body);

    const response = await fetchProxy(furl, {
      body,
      headers,
      method: arg.method ?? "POST",
      signal: arg.abortSignal,
    });
    const isSuccess =
      response.ok && response.status >= 200 && response.status < 300;

    if (arg.rawResponse) {
      const data: unknown = new Uint8Array(await response.arrayBuffer());
      addFetchLogInGlobalFetch("Uint8Array Response", url, arg, {
        success: isSuccess,
        status: response.status,
      });
      return {
        ok: isSuccess,
        data,
        headers: Object.fromEntries(response.headers),
        status: response.status,
      };
    }

    const text = await response.text();
    return buildProxyTextResult(response, text, url, arg);
  } catch (error) {
    return { ok: false, data: `${error}`, headers: {}, status: 400 };
  }
}
