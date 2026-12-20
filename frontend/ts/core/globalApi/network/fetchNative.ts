import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { registerPlugin } from "@capacitor/core";
import { sleep } from "../../../util/util";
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
import { addFetchLog, pipeFetchLog } from "./fetchLog";
import { fetchViaProxyJobWs } from "./proxyJobWsFetch";
import {
  buildTimeoutSignal,
  nodeProxy2Url,
  webLocalNetworkBlockedMessage,
} from "./shared";

let fetchIndex = 0;

/**
 * Stores native fetch data.
 * @type {{ [key: string]: StreamedFetchChunk[] }}
 */
const nativeFetchData: { [key: string]: StreamedFetchChunk[] } = {};
const nativeFetchNotify: { [key: string]: () => void } = {};

/**
 * Interface representing a streamed fetch chunk data.
 * @interface
 */
interface StreamedFetchChunkData {
  type: "chunk";
  body: string;
  id: string;
}

/**
 * Interface representing a streamed fetch header data.
 * @interface
 */
interface StreamedFetchHeaderData {
  type: "headers";
  body: { [key: string]: string };
  id: string;
  status: number;
}

/**
 * Interface representing a streamed fetch end data.
 * @interface
 */
interface StreamedFetchEndData {
  type: "end";
  id: string;
  success?: boolean;
  error?: string;
}

/**
 * Type representing a streamed fetch chunk.
 * @typedef {StreamedFetchChunkData | StreamedFetchHeaderData | StreamedFetchEndData} StreamedFetchChunk
 */
type StreamedFetchChunk =
  | StreamedFetchChunkData
  | StreamedFetchHeaderData
  | StreamedFetchEndData;

/**
 * Interface representing a streamed fetch plugin.
 * @interface
 */
interface StreamedFetchPlugin {
  /**
   * Performs a streamed fetch operation.
   * @param {Object} options - The options for the fetch operation.
   * @param {string} options.id - The ID of the fetch operation.
   * @param {string} options.url - The URL to fetch.
   * @param {string} options.body - The body of the fetch request.
   * @param {{ [key: string]: string }} options.headers - The headers of the fetch request.
   * @returns {Promise<{ error: string, success: boolean }>} - The result of the fetch operation.
   */
  streamedFetch(options: {
    id: string;
    url: string;
    body: string;
    headers: { [key: string]: string };
    method: string;
    timeoutMs?: number;
  }): Promise<{ error: string; success: boolean }>;
  cancelStreamedFetch(options: { id: string }): Promise<void>;

  /**
   * Adds a listener for the specified event.
   * @param {string} eventName - The name of the event.
   * @param {(data: StreamedFetchChunk) => void} listenerFunc - The function to call when the event is triggered.
   */
  addListener(
    eventName: "streamed_fetch",
    listenerFunc: (data: StreamedFetchChunk) => void,
  ): Promise<{ remove: () => Promise<void> }>;
}

/**
 * Indicates whether streamed fetch listening is active.
 * @type {boolean}
 */
let streamedFetchListening = false;

/**
 * The streamed fetch plugin instance.
 * @type {StreamedFetchPlugin | undefined}
 */
let capStreamedFetch: StreamedFetchPlugin | undefined;

if (isTauri) {
  listen("streamed_fetch", (event) => {
    try {
      const parsed = JSON.parse(event.payload as string);
      const id = parsed.id;
      nativeFetchData[id]?.push(parsed);
      nativeFetchNotify[id]?.();
    } catch (error) {
      console.error(error);
    }
  }).then(() => {
    streamedFetchListening = true;
  });
}

if (isCapacitor) {
  capStreamedFetch = registerPlugin<StreamedFetchPlugin>("StreamedFetch");
  capStreamedFetch
    .addListener("streamed_fetch", (event) => {
      nativeFetchData[event.id]?.push(event);
      nativeFetchNotify[event.id]?.();
    })
    .then(() => {
      streamedFetchListening = true;
    })
    .catch((error) => {
      console.error("Failed to initialize Capacitor streamed fetch:", error);
    });
}

/**
 * Fetches data from a given URL using native fetch or through a proxy.
 * @param {string} url - The URL to fetch data from.
 * @param {Object} arg - The arguments for the fetch request.
 * @param {string} arg.body - The body of the request.
 * @param {Object} [arg.headers] - The headers of the request.
 * @param {string} [arg.method="POST"] - The HTTP method of the request.
 * @param {AbortSignal} [arg.signal] - The signal to abort the request.
 * @param {boolean} [arg.useRisuTk] - Whether to use Risu token.
 * @param {string} [arg.chatId] - The chat ID associated with the request.
 * @returns {Promise<Object>} - A promise that resolves to an object containing the response body, headers, and status.
 * @returns {ReadableStream<Uint8Array>} body - The response body as a readable stream.
 * @returns {Headers} headers - The response headers.
 * @returns {number} status - The response status code.
 * @throws {Error} - Throws an error if the request is aborted or if there is an error in the response.
 */
export async function fetchNative(
  url: string,
  arg: {
    body?: string | Uint8Array | ArrayBuffer;
    headers?: { [key: string]: string };
    method?: "POST" | "GET" | "PUT" | "DELETE" | "PATCH";
    signal?: AbortSignal;
    useRisuTk?: boolean;
    chatId?: string;
    interceptor?: string;
    logFetch?: boolean;
    requestTimeoutMs?: number;
    networkRoute?: "auto" | "local_network";
  },
): Promise<Response> {
  const useInterceptor = !!arg.interceptor;
  console.log(arg.body, "body");
  if (
    arg.body === undefined &&
    (arg.method === "POST" || arg.method === "PUT")
  ) {
    throw new Error("Body is required for POST and PUT requests");
  }

  arg.method = arg.method ?? "POST";

  let usePlainFetch = false;
  let requestLocation: string | undefined;
  if (isNodeServer) {
    const sql = await getSqlStorage();
    const nodeSettings = await sql.setting.getMany([
      "usePlainFetch",
      "requestLocation",
    ]);
    usePlainFetch = nodeSettings.usePlainFetch ?? false;
    requestLocation = nodeSettings.requestLocation;
  }

  const headers = arg.headers ?? {};
  let realBody: Uint8Array | undefined;

  if (arg.method === "GET" || arg.method === "DELETE") realBody = undefined;
  else if (typeof arg.body === "string") {
    let body: string = arg.body;
    if (useInterceptor) {
      for (const interceptor of bodyIntercepterStore) {
        try {
          body =
            (await interceptor.callback(body, arg.interceptor ?? "")) || body;
        } catch (e) {
          console.error(e);
        }
      }
    }

    realBody = new TextEncoder().encode(body);
  } else if (arg.body instanceof Uint8Array) realBody = arg.body;
  else if (arg.body instanceof ArrayBuffer) realBody = new Uint8Array(arg.body);
  else throw new Error("Invalid body type");

  const useLocalNetworkRoute =
    arg.networkRoute === "local_network" && isLocalNetworkUrl(url);
  if (
    useLocalNetworkRoute &&
    !isTauri &&
    !isCapacitor &&
    !isNodeServer &&
    !canUseBrowserLocalNetwork(url, window.location.href)
  ) {
    throw new Error(webLocalNetworkBlockedMessage);
  }

  const throughProxy =
    isNodeServer &&
    (useLocalNetworkRoute ||
      (!usePlainFetch && !window.userScriptFetch));
  const shouldLogFetch = arg.logFetch ?? true;
  let fetchLogIndex: number | null = null;
  if (shouldLogFetch) {
    fetchLogIndex = addFetchLog({
      body: realBody ? new TextDecoder().decode(realBody) : "",
      headers: arg.headers,
      response: "Streamed Fetch",
      success: true,
      url: url,
      resType: "stream",
      chatId: arg.chatId,
    });
  }

  if (
    isNodeServer &&
    arg.method === "POST" &&
    arg.chatId &&
    getDurableGenerationContext(arg.chatId)
  ) {
    try {
      const durableResponse = await fetchViaDurableModelJob(url, {
        body: realBody ? new TextDecoder().decode(realBody) : "",
        headers,
        method: arg.method,
        signal: arg.signal,
        requestTimeoutMs: arg.requestTimeoutMs,
        generationId: arg.chatId,
        interceptor: arg.interceptor,
      });
      if (fetchLogIndex !== null && durableResponse.body) {
        return new Response(pipeFetchLog(fetchLogIndex, durableResponse.body), {
          headers: durableResponse.headers,
          status: durableResponse.status,
        });
      }

      return durableResponse;
    } catch (error) {
      if (!(error instanceof DurableModelJobUnavailableError)) throw error;
      console.warn(
        "[ModelJob] durable transport unavailable; using the existing request path",
        error,
      );
    }
  }

  const timeoutSignal = buildTimeoutSignal(arg.signal, arg.requestTimeoutMs);
  const requestSignal = timeoutSignal.signal;
  let cleanupTimeoutOnReturn = true;
  try {
    if (window.userScriptFetch && !throughProxy) {
      return await window.userScriptFetch(url, {
        body: realBody as any,
        headers: headers,
        method: arg.method,
        signal: requestSignal,
      });
    } else if (isTauri || isCapacitor) {
      fetchIndex++;
      if (requestSignal && requestSignal.aborted) throw new Error("aborted");

      if (fetchIndex >= 100000) fetchIndex = 0;

      const fetchId = fetchIndex.toString().padStart(5, "0");
      nativeFetchData[fetchId] = [];
      let nativeFetchHead = 0;
      let resolved = false;
      // Chunk arrival notification: the stream consumer used to poll with a
      // 10ms sleep on every loop iteration, adding up to 10ms of added
      // latency per SSE token. Waiters are now woken directly by the
      // plugin event listener (and a slow 100ms safety tick).
      let notifyWaiters: (() => void) | null = null;
      const notify = () => {
        notifyWaiters?.();
        notifyWaiters = null;
      };
      nativeFetchNotify[fetchId] = notify;

      let error = "";
      let aborted = false;
      let abortReason: unknown;
      let streamClosed = false;
      let dispatched = false;
      let streamController: ReadableStreamDefaultController<Uint8Array>;
      let nativeResult: Promise<void>;
      const cleanup = () => {
        // A suspended reader may still hold this array while awaiting the
        // native result. Clear its chunks before removing the request entry.
        if (nativeFetchData[fetchId]) nativeFetchData[fetchId].length = 0;
        delete nativeFetchData[fetchId];
        delete nativeFetchNotify[fetchId];
        requestSignal?.removeEventListener("abort", onAbort);
        if (isCapacitor) timeoutSignal.cleanup();
        notify();
      };
      const cancelNative = () => {
        if (isCapacitor && dispatched && capStreamedFetch) {
          void capStreamedFetch
            .cancelStreamedFetch({ id: fetchId })
            .catch((cause) =>
              console.error("Native fetch cancellation failed:", cause),
            );
        }
      };
      const onAbort = () => {
        aborted = true;
        abortReason =
          requestSignal?.reason ??
          new DOMException("Request aborted", "AbortError");
        resolved = true;
        streamClosed = true;
        streamController?.error(abortReason);
        cancelNative();
        cleanup();
      };
      if (isCapacitor && !capStreamedFetch) {
        throw new Error("Capacitor streamed fetch plugin is unavailable");
      }

      if (isCapacitor) {
        cleanupTimeoutOnReturn = false;
        requestSignal?.addEventListener("abort", onAbort, { once: true });
        if (requestSignal?.aborted) onAbort();
      }
      while (!streamedFetchListening) {
        if (aborted) throw abortReason;
        await sleep(100);
      }
      if (aborted) throw abortReason;
      if (isTauri) {
        invoke("streamed_fetch", {
          id: fetchId,
          url: url,
          headers: JSON.stringify(headers),
          body: realBody ? Buffer.from(realBody).toString("base64") : "",
          method: arg.method,
          timeout_secs: arg.requestTimeoutMs
            ? Math.max(1, Math.ceil(arg.requestTimeoutMs / 1000))
            : undefined,
        }).then((res) => {
          try {
            const parsedRes = JSON.parse(res as string);
            if (!parsedRes.success) {
              error = parsedRes.body;
              resolved = true;
            }
          } catch (e) {
            // Error properties (message/name/stack) are non-enumerable, so
            // JSON.stringify(e) returns "{}" and discards the real cause.
            error =
              e instanceof Error
                ? e.message || e.name || "streamed_fetch parse failed"
                : String(e);
            resolved = true;
          }
        });
      } else if (capStreamedFetch) {
        dispatched = true;
        nativeResult = capStreamedFetch
          .streamedFetch({
            id: fetchId,
            url: url,
            headers: headers,
            body: realBody ? Buffer.from(realBody).toString("base64") : "",
            method: arg.method,
            timeoutMs: arg.requestTimeoutMs,
          })
          .then((res) => {
            if (!res.success) {
              error = res.error || "Native fetch failed";
              resolved = true;
            }
            notify();
          })
          .catch((cause) => {
            error =
              (cause instanceof Error ? cause.message : String(cause)) ||
              "Native fetch failed";
            resolved = true;
            notify();
          });
      }

      let resHeaders: { [key: string]: string } | null = null;
      let status = 400;

      const tauriReadableStream = new ReadableStream<Uint8Array>({
        async start(controller) {
          streamController = controller;
          try {
            while (
              !streamClosed &&
              (!resolved ||
                nativeFetchHead < (nativeFetchData[fetchId]?.length ?? 0))
            ) {
              if (error) throw new Error(error);
              const queue = nativeFetchData[fetchId];
              if (queue && nativeFetchHead < queue.length) {
                const data = queue[nativeFetchHead++];
                if (data.type === "chunk") {
                  const chunk = Buffer.from(data.body, "base64");
                  controller.enqueue(chunk as unknown as Uint8Array);
                }
                if (data.type === "headers") {
                  resHeaders = data.body;
                  status = data.status;
                }
                if (data.type === "end") {
                  if (data.success === false) {
                    throw new Error(data.error || "Native fetch failed");
                  }

                  // Older native plugins emit a bare end event before their
                  // result arrives. EOF is successful only after that result.
                  if (isCapacitor) await nativeResult;
                  if (error) throw new Error(error);
                  resolved = true;
                }

                // Array.shift() moves every remaining chunk on each read. Keep
                // a cursor instead and compact only occasionally so long native
                // streams remain amortized O(n) without retaining old chunks.
                if (
                  nativeFetchHead >= 256 &&
                  nativeFetchHead * 2 >= queue.length
                ) {
                  queue.splice(0, nativeFetchHead);
                  nativeFetchHead = 0;
                }
                continue;
              }
              if (resolved) break;
              await new Promise<void>((resolve) => {
                notifyWaiters = resolve;
                // Safety tick in case a notification is missed.
                setTimeout(resolve, 100);
              });
            }
            if (error) throw new Error(error);
            if (!streamClosed) {
              streamClosed = true;
              controller.close();
            }
          } catch (cause) {
            if (!streamClosed) {
              streamClosed = true;
              controller.error(cause);
            }
            error = cause instanceof Error ? cause.message : String(cause);
            resolved = true;
          } finally {
            // Completed request queues previously stayed in this process-wide
            // object forever, leaking one array per native fetch.
            cleanup();
          }
        },
        cancel: isCapacitor
          ? () => {
              streamClosed = true;
              resolved = true;
              cancelNative();
              cleanup();
            }
          : undefined,
      });

      let readableStream = tauriReadableStream;
      if (shouldLogFetch && fetchLogIndex !== null) {
        readableStream = pipeFetchLog(fetchLogIndex, tauriReadableStream);
      }

      while (resHeaders === null && !resolved) {
        if (nativeFetchHead < (nativeFetchData[fetchId]?.length ?? 0)) {
          // The stream consumer processes queued data; yield to it instead
          // of spinning synchronously.
          await sleep(1);
          continue;
        }
        await new Promise<void>((resolve) => {
          notifyWaiters = resolve;
          setTimeout(resolve, 100);
        });
      }

      if (resHeaders === null) resHeaders = {};

      if (aborted) throw abortReason;

      if (error !== "") throw new Error(error);

      // Fetch responses with these statuses must not have a body. Drain the
      // native event queue first so a conditional module request (304) also
      // releases its per-request buffers.
      if ([101, 204, 205, 304].includes(status)) {
        while (!resolved) {
          await new Promise<void>((resolve) => {
            notifyWaiters = resolve;
            setTimeout(resolve, 100);
          });
        }

        if (aborted) throw abortReason;
        if (error) throw new Error(error);
        delete nativeFetchData[fetchId];
        delete nativeFetchNotify[fetchId];
        return new Response(null, {
          headers: new Headers(resHeaders),
          status,
        });
      }

      return new Response(readableStream, {
        headers: new Headers(resHeaders),
        status: status,
      });
    } else if (throughProxy) {
      const useProxyJobWs =
        isNodeServer &&
        arg.interceptor === "openai_streaming" &&
        arg.method === "POST" &&
        useLocalNetworkRoute;
      const nodeProxyAuth = isNodeServer
        ? await getNodeServerProxyAuth()
        : null;

      if (useProxyJobWs && realBody) {
        try {
          return await fetchViaProxyJobWs(url, {
            body: realBody,
            headers,
            method: arg.method,
            signal: requestSignal,
            requestTimeoutMs: arg.requestTimeoutMs,
            chatId: arg.chatId,
            fetchLogIndex,
          });
        } catch (wsErr) {
          console.warn("[ProxyJobWS] fallback to /proxy2 due to error:", wsErr);
        }
      }

      const r = await fetchProxy(nodeProxy2Url, {
        body: realBody as any,
        headers: arg.useRisuTk
          ? {
              "risu-header": encodeURIComponent(JSON.stringify(headers)),
              "risu-url": encodeURIComponent(url),
              "Content-Type": "application/octet-stream",
              "x-risu-tk": "use",
              ...(arg.requestTimeoutMs && {
                "risu-timeout-ms": Math.max(
                  1,
                  Math.floor(arg.requestTimeoutMs),
                ).toString(),
              }),
              ...(nodeProxyAuth ? { "risu-auth": nodeProxyAuth } : {}),
              ...(requestLocation && {
                "risu-location": requestLocation,
              }),
            }
          : {
              "risu-header": encodeURIComponent(JSON.stringify(headers)),
              "risu-url": encodeURIComponent(url),
              "Content-Type": "application/octet-stream",
              ...(arg.requestTimeoutMs && {
                "risu-timeout-ms": Math.max(
                  1,
                  Math.floor(arg.requestTimeoutMs),
                ).toString(),
              }),
              ...(nodeProxyAuth ? { "risu-auth": nodeProxyAuth } : {}),
              ...(requestLocation && {
                "risu-location": requestLocation,
              }),
            },
        method: arg.method,
        signal: requestSignal,
      });

      return new Response(r.body, {
        headers: r.headers,
        status: r.status,
      });
    } else {
      return await fetch(url, {
        body: realBody as any,
        headers: headers,
        method: arg.method,
        signal: requestSignal,
      });
    }
  } finally {
    if (cleanupTimeoutOnReturn) timeoutSignal.cleanup();
  }
}
