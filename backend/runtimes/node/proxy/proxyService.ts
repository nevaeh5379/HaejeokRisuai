import * as crypto from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import * as net from "node:net";
import * as path from "node:path";
import type {
  LegacyObject,
  ProxyStreamArgs,
  ProxyStreamJob,
  ServerError,
  UpstreamRequestArgs,
  UpstreamResponse,
} from "../serverTypes.ts";
import { normalizeAuthHeader } from "../http/headerValues.ts";
import { toServerError } from "../http/serverError.ts";

const hubURL = "https://sv.risuai.xyz";

const PROXY_STREAM_DEFAULT_TIMEOUT_MS = 600000;
const PROXY_STREAM_MAX_TIMEOUT_MS = 3600000;
const PROXY_STREAM_DEFAULT_HEARTBEAT_SEC = 15;
const PROXY_STREAM_HEARTBEAT_MIN_SEC = 5;
const PROXY_STREAM_HEARTBEAT_MAX_SEC = 60;
const PROXY_STREAM_GC_INTERVAL_MS = 60000;
const PROXY_STREAM_DONE_GRACE_MS = 10000;
const PROXY_STREAM_MAX_PENDING_EVENTS = Math.max(
  1,
  Number.parseInt(process.env.RISUAI_PROXY_PENDING_EVENTS || "128", 10) || 128,
);
const PROXY_STREAM_MAX_PENDING_BYTES = Math.max(
  64 * 1024,
  Number.parseInt(
    process.env.RISUAI_PROXY_PENDING_BYTES || String(512 * 1024),
    10,
  ) || 512 * 1024,
);
const PROXY_STREAM_MAX_BODY_BASE64_BYTES = 8 * 1024 * 1024;
const PROXY_STREAM_MAX_ACTIVE_JOBS = Math.max(
  1,
  Number.parseInt(process.env.RISUAI_PROXY_MAX_JOBS || "16", 10) || 16,
);

/** Proxy handlers and stream-job controls exposed to route composition. 라우트 조립에 노출되는 프록시 핸들러와 스트림 작업 제어입니다. */
export interface ProxyService {
  readonly jobs: Map<string, ProxyStreamJob>;
  readonly maxBodyBase64Bytes: number;
  readonly maxActiveJobs: number;
  handleReverseProxy(request: Request, clientIp: string): Promise<Response>;
  handleHubProxy(request: Request): Promise<Response>;
  sanitizeTargetUrl(raw: unknown): string | null;
  normalizeForwardHeaders(input: unknown): Record<string, string>;
  normalizeHeartbeatSec(heartbeatSec: number | undefined): number;
  createStreamJob(input: {
    heartbeatSec: number;
    timeoutMs: unknown;
  }): LegacyObject;
  runStreamJob(job: LegacyObject, input: LegacyObject): void;
  abortStreamJob(jobId: string): void;
  getStreamJob(jobId: string): LegacyObject | undefined;
  getStreamJobCount(): number;
}

/** Dependencies for filesystem-backed token state. 파일시스템 기반 토큰 상태의 의존성입니다. */
export interface ProxyServiceDependencies {
  savePath: string;
  authCodePath: string;
}

function getRequestTimeoutMs(timeoutHeader: string | null): number | null {
  if (!timeoutHeader) return null;
  const timeoutMs = Number.parseInt(timeoutHeader, 10);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return null;
  return timeoutMs;
}

function createTimeoutController(timeoutMs: number | null) {
  if (!timeoutMs) {
    return { signal: undefined, cleanup: () => {} };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => clearTimeout(timer),
  };
}

function normalizeProxyStreamTimeoutMs(timeoutMs: number): number {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return PROXY_STREAM_DEFAULT_TIMEOUT_MS;
  }
  return Math.min(
    PROXY_STREAM_MAX_TIMEOUT_MS,
    Math.max(1, Math.floor(timeoutMs)),
  );
}

function normalizeHeartbeatSec(heartbeatSec: number | undefined): number {
  if (!Number.isFinite(heartbeatSec)) {
    return PROXY_STREAM_DEFAULT_HEARTBEAT_SEC;
  }
  return Math.min(
    PROXY_STREAM_HEARTBEAT_MAX_SEC,
    Math.max(PROXY_STREAM_HEARTBEAT_MIN_SEC, Math.floor(Number(heartbeatSec))),
  );
}

function isPrivateIPv4Host(hostname: string): boolean {
  const parts = hostname.split(".");
  if (parts.length !== 4) return false;
  const octets = parts.map((part) => Number.parseInt(part, 10));
  if (
    octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)
  ) {
    return false;
  }
  const [a, b] = octets;
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return a === 169 && b === 254;
}

function isLocalNetworkHost(hostname: string): boolean {
  if (typeof hostname !== "string" || hostname.trim() === "") return false;
  const normalizedHost = hostname
    .toLowerCase()
    .replace(/\.$/, "")
    .split("%")[0];
  if (
    normalizedHost === "localhost" ||
    normalizedHost === "::1" ||
    normalizedHost.endsWith(".local")
  ) {
    return true;
  }
  if (net.isIP(normalizedHost) === 4) return isPrivateIPv4Host(normalizedHost);
  if (net.isIP(normalizedHost) === 6) {
    if (normalizedHost.startsWith("::ffff:")) {
      const mapped = normalizedHost.substring(7);
      return net.isIP(mapped) === 4 && isPrivateIPv4Host(mapped);
    }
    if (normalizedHost.startsWith("fc") || normalizedHost.startsWith("fd")) {
      return true;
    }
    if (/^fe[89ab]/.test(normalizedHost)) return true;
    return normalizedHost === "::1";
  }
  return false;
}

function normalizeHubProxyTarget(raw: unknown, base = hubURL): string | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  try {
    const hub = new URL(hubURL);
    const target = new URL(raw, base);
    if (target.protocol !== "http:" && target.protocol !== "https:")
      return null;
    if (target.origin !== hub.origin) return null;
    if (target.username || target.password) return null;
    target.hash = "";
    return target.toString();
  } catch {
    return null;
  }
}

function sanitizeTargetUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    if (!isLocalNetworkHost(parsed.hostname)) return null;
    parsed.username = "";
    parsed.password = "";
    return parsed.toString();
  } catch {
    return null;
  } // lgtm[js/request-forgery]
}

function normalizeForwardHeaders(input: unknown): Record<string, string> {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    if (typeof key === "string" && typeof value === "string") {
      normalized[key] = value;
    }
  }
  delete normalized["risu-auth"];
  delete normalized["risu-timeout-ms"];
  delete normalized["host"];
  delete normalized["connection"];
  delete normalized["content-length"];
  return normalized;
}

function normalizeProxyResponseHeaders(
  headers: IncomingHttpHeaders,
): Record<string, string> {
  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers || {})) {
    if (value === undefined) continue;
    normalized[key.toLowerCase()] = Array.isArray(value)
      ? value.join(", ")
      : String(value);
  }
  return normalized;
}

function requestLocalTargetStream(
  targetUrl: string,
  arg: UpstreamRequestArgs,
): Promise<UpstreamResponse> {
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(targetUrl);
    const client = parsedUrl.protocol === "https:" ? https : http;
    const headers = normalizeForwardHeaders(arg.headers);
    if (!headers["host"]) headers["host"] = parsedUrl.host;
    if (arg.bodyBuffer && !headers["content-length"]) {
      headers["content-length"] = String(arg.bodyBuffer.length);
    }

    let settled = false;
    let cleanupAbort = () => {};
    const finishReject = (error: ServerError) => {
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

    req.on("error", (error: ServerError) => finishReject(error));
    req.setTimeout(arg.timeoutMs, () => {
      req.destroy(
        new Error(`Upstream request timed out after ${arg.timeoutMs}ms`),
      );
    });

    if (arg.signal) {
      const onAbort = () => {
        const abortError = new Error("Proxy stream job aborted");
        abortError.name = "AbortError";
        req.destroy(abortError);
      };
      const signal = arg.signal;
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      cleanupAbort = () => signal.removeEventListener("abort", onAbort);
    }

    if (arg.bodyBuffer && arg.method !== "GET" && arg.method !== "HEAD") {
      req.write(arg.bodyBuffer);
    }
    req.end();
  });
}

function forwardUpstreamResponse(upstream: globalThis.Response): Response {
  const headers = new Headers(upstream.headers);
  headers.delete("content-security-policy");
  headers.delete("content-security-policy-report-only");
  headers.delete("clear-site-data");
  headers.delete("Cache-Control");
  headers.delete("Content-Encoding");

  const contentType = (headers.get("content-type") || "").toLowerCase();
  if (contentType.includes("text/event-stream")) {
    headers.set("Cache-Control", "no-store, no-transform");
    headers.set("Connection", "keep-alive");
    headers.set("X-Accel-Buffering", "no");
    headers.delete("content-length");
  }
  return new Response(upstream.body, {
    status: upstream.status,
    headers,
  });
}

/**
 * Creates the proxy service for reverse, hub, and streaming proxy routes.
 * 리버스·허브·스트리밍 프록시 라우트를 위한 프록시 서비스를 만듭니다.
 *
 * @param deps - Filesystem and auth-code locations. 파일시스템과 인증 코드
 *   위치입니다.
 * @returns Proxy facade. 프록시 파사드입니다.
 */
export function createProxyService(
  deps: ProxyServiceDependencies,
): ProxyService {
  const proxyStreamJobs = new Map<string, ProxyStreamJob>();
  const accessTokenCache: { token: string | null; expiry: number } = {
    token: null,
    expiry: 0,
  };

  function createProxyStreamJob(
    arg: Pick<ProxyStreamArgs, "timeoutMs" | "heartbeatSec">,
  ): ProxyStreamJob {
    const jobId = crypto.randomUUID();
    const timeoutMs = normalizeProxyStreamTimeoutMs(Number(arg.timeoutMs));
    const heartbeatSec = normalizeHeartbeatSec(arg.heartbeatSec);
    const controller = new AbortController();
    const createdAt = Date.now();
    const job: ProxyStreamJob = {
      id: jobId,
      createdAt,
      updatedAt: createdAt,
      done: false,
      cleanupAt: 0,
      clients: new Set(),
      pendingEvents: [],
      pendingBytes: 0,
      abortController: controller,
      deadlineAt: createdAt + timeoutMs,
      heartbeatSec,
      timeoutMs,
    };
    proxyStreamJobs.set(jobId, job);
    return job;
  }

  function pushJobEvent(job: ProxyStreamJob, event: LegacyObject): void {
    job.updatedAt = Date.now();
    const text = JSON.stringify(event);
    if (job.clients.size === 0) {
      job.pendingEvents.push(text);
      job.pendingBytes += Buffer.byteLength(text);
      while (
        job.pendingEvents.length > PROXY_STREAM_MAX_PENDING_EVENTS ||
        job.pendingBytes > PROXY_STREAM_MAX_PENDING_BYTES
      ) {
        const removed = job.pendingEvents.shift();
        if (!removed) break;
        job.pendingBytes -= Buffer.byteLength(removed);
      }
      return;
    }
    for (const client of job.clients) {
      if (client.readyState === 1) client.send(text);
    }
  }

  function markJobDone(job: ProxyStreamJob): void {
    if (job.done) return;
    job.done = true;
    job.cleanupAt = Date.now() + PROXY_STREAM_DONE_GRACE_MS;
  }

  function cleanupJob(jobId: string): void {
    const job = proxyStreamJobs.get(jobId);
    if (!job) return;
    for (const client of job.clients) {
      try {
        client.close();
      } catch {}
    }
    proxyStreamJobs.delete(jobId);
  }

  async function runProxyStreamJob(
    job: ProxyStreamJob,
    arg: ProxyStreamArgs,
  ): Promise<void> {
    const targetUrl = sanitizeTargetUrl(arg.targetUrl);
    if (!targetUrl) {
      pushJobEvent(job, {
        type: "error",
        status: 400,
        message: "Blocked non-local target URL",
      });
      markJobDone(job);
      return;
    }

    const headers = normalizeForwardHeaders(arg.headers);
    if (!headers["x-forwarded-for"] && arg.clientIp) {
      headers["x-forwarded-for"] = arg.clientIp;
    }
    const bodyBuffer = arg.bodyBase64
      ? Buffer.from(arg.bodyBase64, "base64")
      : undefined;

    try {
      const upstreamResponse = await requestLocalTargetStream(targetUrl, {
        method: arg.method,
        headers,
        bodyBuffer,
        timeoutMs: job.timeoutMs,
        signal: job.abortController.signal,
      });
      const filteredHeaders: Record<string, string> = {};
      for (const [key, value] of Object.entries(upstreamResponse.headers)) {
        if (
          key === "content-security-policy" ||
          key === "content-security-policy-report-only" ||
          key === "clear-site-data"
        ) {
          continue;
        }
        filteredHeaders[key] = value;
      }
      pushJobEvent(job, {
        type: "upstream_headers",
        status: upstreamResponse.status,
        headers: filteredHeaders,
      });
      if (upstreamResponse.body) {
        for await (const value of upstreamResponse.body) {
          if (job.abortController.signal.aborted) break;
          if (value && value.length > 0) {
            pushJobEvent(job, {
              type: "chunk",
              dataBase64: Buffer.from(value).toString("base64"),
            });
          }
        }
      }
      pushJobEvent(job, { type: "done" });
      markJobDone(job);
    } catch (error) {
      pushJobEvent(job, {
        type: "error",
        status: 504,
        message:
          toServerError(error).name === "AbortError"
            ? "Proxy stream job aborted"
            : `${error}`,
      });
      markJobDone(job);
    }
  }

  async function getSionywAccessToken(): Promise<string> {
    if (accessTokenCache.token && Date.now() < accessTokenCache.expiry) {
      return accessTokenCache.token;
    }
    const clientDataPath = path.join(
      deps.savePath,
      "__sionyw_client_data.json",
    );
    if (!existsSync(clientDataPath)) {
      throw new Error("No Sionyw client data found");
    }
    const clientData = JSON.parse(readFileSync(clientDataPath, "utf-8"));
    const refreshToken = clientData.refresh_token;
    const clientId = clientData.client_id;
    const clientSecret = clientData.client_secret;

    const tokenResponse = await fetch(
      "account.sionyw.com/account/api/oauth/token",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          client_id: clientId,
          client_secret: clientSecret,
        }),
      },
    );
    if (!tokenResponse.ok) {
      throw new Error("Failed to refresh Sionyw access token");
    }
    const tokenData = await tokenResponse.json();
    if (tokenData.refresh_token && tokenData.refresh_token !== refreshToken) {
      clientData.refresh_token = tokenData.refresh_token;
      writeFileSync(clientDataPath, JSON.stringify(clientData), "utf-8");
    }
    accessTokenCache.token = tokenData.access_token;
    accessTokenCache.expiry =
      Date.now() + tokenData.expires_in * 1000 - 5 * 60 * 1000;
    return tokenData.access_token;
  }

  async function handleReverseProxy(
    request: Request,
    clientIp: string,
  ): Promise<Response> {
    const url = new URL(request.url);
    const urlParam = request.headers.get("risu-url")
      ? decodeURIComponent(normalizeAuthHeader(request.headers.get("risu-url")))
      : url.searchParams.get("url");
    if (!urlParam) {
      return new Response(JSON.stringify({ error: "URL has no param" }), {
        status: 400,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      });
    }

    const rawHeader = request.headers.get("risu-header")
      ? JSON.parse(
          decodeURIComponent(
            normalizeAuthHeader(request.headers.get("risu-header")),
          ),
        )
      : Object.fromEntries(request.headers.entries());
    const header = normalizeForwardHeaders(rawHeader);
    if (!header["x-forwarded-for"] && clientIp) {
      header["x-forwarded-for"] = clientIp;
    }

    if (request.headers.get("authorization")?.startsWith("X-SERVER-REGISTER")) {
      if (!existsSync(deps.authCodePath)) delete header["authorization"];
      else {
        const authCode = readFileSync(deps.authCodePath, {
          encoding: "utf-8",
        });
        header["authorization"] = `Bearer ${authCode}`;
      }
    }

    const timeoutMs = getRequestTimeoutMs(
      request.headers.get("risu-timeout-ms"),
    );
    const timeout = createTimeoutController(timeoutMs);
    try {
      const rawBody =
        request.method === "GET" || request.method === "HEAD"
          ? null
          : await request.arrayBuffer();
      const body =
        rawBody && rawBody.byteLength > 0 ? Buffer.from(rawBody) : undefined;
      const upstream = await fetch(urlParam, {
        method: request.method,
        headers: header,
        body,
        signal: timeout.signal,
      });
      return forwardUpstreamResponse(upstream);
    } catch (error) {
      if (toServerError(error).name === "AbortError") {
        return new Response(
          JSON.stringify({
            error: timeoutMs
              ? `Proxy request timed out after ${timeoutMs}ms`
              : "Proxy request aborted",
          }),
          {
            status: 504,
            headers: { "Content-Type": "application/json; charset=utf-8" },
          },
        );
      }
      throw error;
    } finally {
      timeout.cleanup();
    }
  }

  async function handleHubProxy(request: Request): Promise<Response> {
    const excludedHeaders = [
      "content-encoding",
      "content-length",
      "transfer-encoding",
    ];
    try {
      const requestUrl = new URL(request.url);
      const pathHeader = request.headers.get("x-risu-node-path");
      const externalURL = pathHeader
        ? decodeURIComponent(normalizeAuthHeader(pathHeader))
        : hubURL +
          requestUrl.pathname.replace(/^\/hub-proxy/, "") +
          requestUrl.search;
      const hubTarget = normalizeHubProxyTarget(externalURL);
      if (!hubTarget) {
        return Response.json(
          { error: "Invalid hub proxy target" },
          { status: 400 },
        );
      }

      const headersToSend: Record<string, string> = Object.fromEntries(
        request.headers.entries(),
      );
      delete headersToSend.host;
      delete headersToSend.connection;
      delete headersToSend["content-length"];
      delete headersToSend["x-risu-node-path"];
      headersToSend.origin = new URL(hubURL).origin;

      if (headersToSend.authorization === "X-Node-Server-Auth") {
        headersToSend.authorization = `Bearer ${await getSionywAccessToken()}`;
        delete headersToSend["risu-auth"];
      }

      const rawBody =
        request.method !== "GET" && request.method !== "HEAD"
          ? await request.arrayBuffer()
          : null;
      const body = rawBody && rawBody.byteLength > 0 ? rawBody : undefined;
      const fetchInit = {
        method: request.method,
        headers: headersToSend,
        body,
        redirect: "manual",
      } as RequestInit;
      let response = await fetch(hubTarget, fetchInit);

      if (
        response.status >= 300 &&
        response.status < 400 &&
        response.headers.get("location")
      ) {
        const redirectTarget = normalizeHubProxyTarget(
          response.headers.get("location"),
          hubTarget,
        );
        if (!redirectTarget) {
          return Response.json(
            { error: "Hub redirect left the trusted origin" },
            { status: 502 },
          );
        }
        response = await fetch(redirectTarget, fetchInit);
      }

      const responseHeaders = new Headers(response.headers);
      for (const name of excludedHeaders) responseHeaders.delete(name);
      return new Response(response.body, {
        status: response.status,
        headers: responseHeaders,
      });
    } catch (error) {
      console.error("[Hub Proxy] Error:", error);
      return Response.json(
        { error: "Proxy request failed: " + toServerError(error).message },
        { status: 502 },
      );
    }
  }

  return {
    jobs: proxyStreamJobs,
    maxBodyBase64Bytes: PROXY_STREAM_MAX_BODY_BASE64_BYTES,
    maxActiveJobs: PROXY_STREAM_MAX_ACTIVE_JOBS,
    handleReverseProxy,
    handleHubProxy,
    sanitizeTargetUrl,
    normalizeForwardHeaders,
    normalizeHeartbeatSec,
    createStreamJob: ({ heartbeatSec, timeoutMs }) =>
      createProxyStreamJob({
        heartbeatSec,
        timeoutMs: timeoutMs as number,
      }),
    runStreamJob: (job, input) =>
      void runProxyStreamJob(job as ProxyStreamJob, input as ProxyStreamArgs),
    abortStreamJob: (jobId) => {
      const job = proxyStreamJobs.get(jobId);
      if (!job) return;
      job.abortController.abort();
      markJobDone(job);
      cleanupJob(jobId);
    },
    getStreamJob: (jobId) => proxyStreamJobs.get(jobId),
    getStreamJobCount: () => proxyStreamJobs.size,
  };
}

/** Starts the periodic cleanup of finished streaming jobs. 완료된 스트리밍 작업의 주기적 정리를 시작합니다. */
export function startProxyStreamJobGc(service: ProxyService): void {
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [jobId, job] of service.jobs.entries()) {
      if (
        !job.done &&
        now >= job.deadlineAt &&
        !job.abortController.signal.aborted
      ) {
        job.abortController.abort();
      }
      if (
        job.done &&
        job.clients.size === 0 &&
        job.cleanupAt > 0 &&
        now >= job.cleanupAt
      ) {
        service.abortStreamJob(jobId);
        continue;
      }
      if (
        !job.done &&
        now - job.updatedAt >
          Math.max(PROXY_STREAM_DEFAULT_TIMEOUT_MS, job.timeoutMs * 2)
      ) {
        service.abortStreamJob(jobId);
      }
    }
  }, PROXY_STREAM_GC_INTERVAL_MS);
  timer.unref?.();
}
