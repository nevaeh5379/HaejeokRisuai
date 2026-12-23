import * as http from "node:http";
import * as https from "node:https";
import type { IncomingMessage } from "node:http";
import type {
  ProxyStreamArgs,
  UpstreamRequestArgs,
  UpstreamResponse,
} from "../serverTypes.ts";
import {
  normalizeForwardHeaders,
  normalizeProxyResponseHeaders,
} from "./proxyHeaders.ts";

function requestClient(parsedUrl: URL): typeof http | typeof https {
  return parsedUrl.protocol === "https:" ? https : http;
}

function requestHeaders(
  arg: UpstreamRequestArgs,
  parsedUrl: URL,
): Record<string, string> {
  const headers = normalizeForwardHeaders(arg.headers);
  if (!headers.host) headers.host = parsedUrl.host;
  if (arg.bodyBuffer && !headers["content-length"]) {
    headers["content-length"] = String(arg.bodyBuffer.length);
  }
  return headers;
}

function attachAbort(
  req: http.ClientRequest,
  signal: AbortSignal | undefined,
): () => void {
  if (!signal) return () => {};
  const onAbort = () => {
    const abortError = new Error("Proxy stream job aborted");
    abortError.name = "AbortError";
    req.destroy(abortError);
  };
  if (signal.aborted) {
    onAbort();
    return () => {};
  }
  signal.addEventListener("abort", onAbort, { once: true });
  return () => signal.removeEventListener("abort", onAbort);
}

export function requestLocalTargetStream(
  targetUrl: string,
  arg: UpstreamRequestArgs,
): Promise<UpstreamResponse> {
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(targetUrl);
    const client = requestClient(parsedUrl);
    const headers = requestHeaders(arg, parsedUrl);
    let settled = false;
    let cleanupAbort = () => {};
    const finishReject = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanupAbort();
      reject(error);
    };
    const req = client.request(
      parsedUrl,
      { method: arg.method, headers },
      (res: IncomingMessage) => {
        if (settled) {
          res.destroy();
          return;
        }
        settled = true;
        cleanupAbort();
        resolve({
          status: res.statusCode || 502,
          headers: normalizeProxyResponseHeaders(res.headers),
          body: res,
        });
      },
    );
    req.on("error", (error: Error) => finishReject(error));
    req.setTimeout(arg.timeoutMs, () => {
      req.destroy(new Error(`Upstream request timed out after ${arg.timeoutMs}ms`));
    });
    cleanupAbort = attachAbort(req, arg.signal);
    if (arg.bodyBuffer && arg.method !== "GET" && arg.method !== "HEAD") {
      req.write(arg.bodyBuffer);
    }
    req.end();
  });
}

export type { ProxyStreamArgs };
