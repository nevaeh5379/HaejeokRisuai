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

    const urlHost = new URL(url).hostname;
    const useLocalNetworkRoute =
      arg.networkRoute === "local_network" && isLocalNetworkUrl(url);
    const browserLocalNetwork =
      !isTauri &&
      !isCapacitor &&
      !isNodeServer &&
      canUseBrowserLocalNetwork(url, window.location.href);
    const forcePlainFetch =
      ((knownHostes.includes(urlHost) && !isTauri) ||
        usePlainFetch ||
        arg.plainFetchForce) &&
      !arg.plainFetchDeforce &&
      !useLocalNetworkRoute;

    if (
      useLocalNetworkRoute &&
      !isTauri &&
      !isCapacitor &&
      !isNodeServer &&
      !browserLocalNetwork
    ) {
      return {
        ok: false,
        headers: {},
        status: 400,
        data: webLocalNetworkBlockedMessage,
      };
    }

    if (
      knownHostes.includes(urlHost) &&
      !isTauri &&
      !isCapacitor &&
      !isNodeServer &&
      !browserLocalNetwork
    ) {
      return {
        ok: false,
        headers: {},
        status: 400,
        data: "You are trying local request on web version. This is not allowed due to browser security policy. Use the desktop version instead, or use a tunneling service like ngrok and set the CORS to allow all.",
      };
    }

    if (arg.interceptor) {
      for (const interceptor of bodyIntercepterStore) {
        try {
          arg.body =
            (await interceptor.callback(arg.body, arg.interceptor)) || arg.body;
        } catch (e) {
          console.error(e);
        }
      }
    }

    if (
      isNodeServer &&
      arg.chatId &&
      getDurableGenerationContext(arg.chatId) &&
      (arg.method ?? "POST") === "POST"
    ) {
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
        const ok = response.ok;
        if (arg.rawResponse) {
          const data = new Uint8Array(await response.arrayBuffer());
          addFetchLogInGlobalFetch(
            "Uint8Array Response",
            ok,
            url,
            arg,
            response.status,
          );
          return {
            ok,
            data,
            headers: Object.fromEntries(response.headers),
            status: response.status,
          };
        }
        const text = await response.text();
        try {
          const data = JSON.parse(text);
          addFetchLogInGlobalFetch(data, ok, url, arg, response.status);
          return {
            ok,
            data,
            headers: Object.fromEntries(response.headers),
            status: response.status,
          };
        } catch {
          addFetchLogInGlobalFetch(text, ok, url, arg, response.status);
          return {
            ok,
            data: text,
            headers: Object.fromEntries(response.headers),
            status: response.status,
          };
        }
      } catch (error) {
        if (!(error instanceof DurableModelJobUnavailableError)) {
          return { ok: false, data: `${error}`, headers: {}, status: 409 };
        }

        console.warn(
          "[ModelJob] durable transport unavailable; using the existing request path",
          error,
        );
      }
    }

    const timeoutSignal = buildTimeoutSignal(
      arg.abortSignal,
      arg.requestTimeoutMs,
    );
    const requestArg =
      timeoutSignal.signal === arg.abortSignal
        ? arg
        : { ...arg, abortSignal: timeoutSignal.signal };

    try {
      if (useLocalNetworkRoute) {
        if (browserLocalNetwork) {
          return await fetchWithPlainFetch(url, requestArg);
        }

        if (isTauri) return await fetchWithTauri(url, requestArg);

        if (isCapacitor) return await fetchWithPlainFetch(url, requestArg);

        return await fetchWithProxy(url, requestArg);
      }
      if (forcePlainFetch) return await fetchWithPlainFetch(url, requestArg);

      //userScriptFetch is provided by userscript
      if (window.userScriptFetch) {
        return await fetchWithUSFetch(url, requestArg);
      }

      if (isTauri) return await fetchWithTauri(url, requestArg);

      if (isNodeServer) return await fetchWithProxy(url, requestArg);

      return await fetchWithPlainFetch(url, requestArg);
    } finally {
      timeoutSignal.cleanup();
    }
  } catch (error) {
    console.error(error);
    return { ok: false, data: `${error}`, headers: {}, status: 400 };
  }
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
    const response =
      isCapacitor && arg.rawResponse
        ? await fetchNative(url, {
            body: JSON.stringify(arg.body) ?? "",
            headers,
            method: arg.method ?? "POST",
            signal: arg.abortSignal,
            requestTimeoutMs: arg.requestTimeoutMs,
            logFetch: false,
          })
        : await fetch(new URL(url), {
            body: JSON.stringify(arg.body),
            headers,
            method: arg.method ?? "POST",
            signal: arg.abortSignal,
          });
    const data = arg.rawResponse
      ? new Uint8Array(await response.arrayBuffer())
      : await response.json();
    const ok = response.ok && response.status >= 200 && response.status < 300;
    addFetchLogInGlobalFetch(data, ok, url, arg, response.status);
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
    const data = arg.rawResponse
      ? new Uint8Array(await response.arrayBuffer())
      : await response.json();
    const ok = response.ok && response.status >= 200 && response.status < 300;
    addFetchLogInGlobalFetch(data, ok, url, arg, response.status);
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
    const data = arg.rawResponse
      ? new Uint8Array(await response.arrayBuffer())
      : await response.json();
    const ok = response.status >= 200 && response.status < 300;
    addFetchLogInGlobalFetch(data, ok, url, arg, response.status);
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
    arg.headers["Content-Type"] ??=
      arg.body instanceof URLSearchParams
        ? "application/x-www-form-urlencoded"
        : "application/json";
    const nodeProxyAuth = isNodeServer ? await getNodeServerProxyAuth() : null;
    const headers = {
      "risu-header": encodeURIComponent(JSON.stringify(arg.headers)),
      "risu-url": encodeURIComponent(url),
      "Content-Type":
        arg.body instanceof URLSearchParams
          ? "application/x-www-form-urlencoded"
          : "application/json",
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

    const body =
      arg.body instanceof URLSearchParams
        ? arg.body.toString()
        : JSON.stringify(arg.body);

    const response = await fetchProxy(furl, {
      body,
      headers,
      method: arg.method ?? "POST",
      signal: arg.abortSignal,
    });
    const isSuccess =
      response.ok && response.status >= 200 && response.status < 300;

    if (arg.rawResponse) {
      const data = new Uint8Array(await response.arrayBuffer());
      addFetchLogInGlobalFetch(
        "Uint8Array Response",
        isSuccess,
        url,
        arg,
        response.status,
      );
      return {
        ok: isSuccess,
        data,
        headers: Object.fromEntries(response.headers),
        status: response.status,
      };
    }

    const text = await response.text();
    try {
      const data = JSON.parse(text);
      addFetchLogInGlobalFetch(data, isSuccess, url, arg, response.status);
      return {
        ok: isSuccess,
        data,
        headers: Object.fromEntries(response.headers),
        status: response.status,
      };
    } catch (error) {
      const errorMsg = text.startsWith("<!DOCTYPE")
        ? "Responded HTML. Is your URL, API key, and password correct?"
        : text;
      addFetchLogInGlobalFetch(text, false, url, arg, response.status);
      return {
        ok: false,
        data: errorMsg,
        headers: Object.fromEntries(response.headers),
        status: response.status,
      };
    }
  } catch (error) {
    return { ok: false, data: `${error}`, headers: {}, status: 400 };
  }
}
