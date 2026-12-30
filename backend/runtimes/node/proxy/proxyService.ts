import { existsSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import type {
  ProxyStreamArgs,
  ProxyStreamJob,
} from "../serverTypes.ts";
import { normalizeAuthHeader } from "../http/headerValues.ts";
import { toServerError } from "../http/serverError.ts";
import { parseJsonObject } from "../../../../shared/protocol/jsonValue.ts";

const tokenClientDataSchema = z.object({
  refresh_token: z.unknown().optional(),
  client_id: z.unknown().optional(),
  client_secret: z.unknown().optional(),
});

const tokenResponseSchema = z.object({
  access_token: z.unknown().optional(),
  refresh_token: z.unknown().optional(),
  expires_in: z.unknown().optional(),
});
import {
  normalizeForwardHeaders,
} from "./proxyHeaders.ts";
import {
  normalizeHubProxyTarget,
  sanitizeTargetUrl,
} from "./proxyUrl.ts";
import {
  createProxyStreamJobController,
  normalizeHeartbeat,
  type ProxyStreamJobController,
} from "./proxyStreamJobs.ts";

const HUB_URL = "https://sv.risuai.xyz";
const PROXY_STREAM_MAX_BODY_BASE64_BYTES = 8 * 1024 * 1024;
const PROXY_STREAM_MAX_ACTIVE_JOBS = Number.parseInt(
  process.env.HAEJEOK_PROXY_MAX_JOBS || "16",
  10,
) || 16;

/** Proxy handlers and stream-job controls exposed to route composition. */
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
  }): ProxyStreamJob;
  runStreamJob(job: ProxyStreamJob, input: ProxyStreamArgs): void;
  abortStreamJob(jobId: string): void;
  getStreamJob(jobId: string): ProxyStreamJob | undefined;
  getStreamJobCount(): number;
}

/** Dependencies for filesystem-backed token state. */
export interface ProxyServiceDependencies {
  savePath: string;
  authCodePath: string;
}

interface TokenClientData {
  refresh_token?: string;
  client_id?: string;
  client_secret?: string;
}

interface TokenResponseData {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
}

function getRequestTimeoutMs(timeoutHeader: string | null): number | null {
  if (!timeoutHeader) return null;
  const timeoutMs = Number.parseInt(timeoutHeader, 10);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return null;
  return timeoutMs;
}

function createTimeoutController(timeoutMs: number | null) {
  if (!timeoutMs) return { signal: undefined, cleanup: () => {} };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => clearTimeout(timer),
  };
}

function forwardUpstreamResponse(upstream: Response): Response {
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

function jsonError(message: string, status: number): Response {
  return Response.json({ error: message }, { status });
}

function readStringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function readTokenClientData(value: unknown): TokenClientData {
  const parsed = tokenClientDataSchema.safeParse(parseJsonObject(value));
  if (!parsed.success) {
    return {
      refresh_token: undefined,
      client_id: undefined,
      client_secret: undefined,
    };
  }
  return {
    refresh_token: readStringValue(parsed.data.refresh_token),
    client_id: readStringValue(parsed.data.client_id),
    client_secret: readStringValue(parsed.data.client_secret),
  };
}

function readTokenResponse(value: unknown): TokenResponseData {
  const parsed = tokenResponseSchema.safeParse(parseJsonObject(value));
  if (!parsed.success) {
    return {
      access_token: undefined,
      refresh_token: undefined,
      expires_in: undefined,
    };
  }
  const expiresIn = parsed.data.expires_in;
  return {
    access_token: readStringValue(parsed.data.access_token),
    refresh_token: readStringValue(parsed.data.refresh_token),
    expires_in:
      typeof expiresIn === "number" && Number.isFinite(expiresIn)
        ? expiresIn
        : undefined,
  };
}

function readClientData(deps: ProxyServiceDependencies): {
  path: string;
  data: TokenClientData;
} {
  const clientDataPath = path.join(
    deps.savePath,
    "__sionyw_client_data.json",
  );
  if (!existsSync(clientDataPath)) {
    throw new Error("No Sionyw client data found");
  }
  return {
    path: clientDataPath,
    data: readTokenClientData(
      JSON.parse(readFileSync(clientDataPath, "utf-8")),
    ),
  };
}

async function requestFreshToken(
  clientData: TokenClientData,
): Promise<TokenResponseData> {
  const tokenResponse = await fetch(
    "account.sionyw.com/account/api/oauth/token",
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: clientData.refresh_token || "",
        client_id: clientData.client_id || "",
        client_secret: clientData.client_secret || "",
      }),
    },
  );
  if (!tokenResponse.ok) {
    throw new Error("Failed to refresh Sionyw access token");
  }
  return readTokenResponse(await tokenResponse.json());
}

function persistRefreshedToken(
  clientDataPath: string,
  clientData: TokenClientData,
  tokenData: TokenResponseData,
): void {
  if (!tokenData.refresh_token || tokenData.refresh_token === clientData.refresh_token) {
    return;
  }
  writeFileSync(
    clientDataPath,
    JSON.stringify({ ...clientData, refresh_token: tokenData.refresh_token }),
    "utf-8",
  );
}

async function getSionywAccessToken(
  deps: ProxyServiceDependencies,
  cache: { token: string | null; expiry: number },
): Promise<string> {
  if (cache.token && Date.now() < cache.expiry) return cache.token;
  const { path: clientDataPath, data: clientData } = readClientData(deps);
  const tokenData = await requestFreshToken(clientData);
  const accessToken = tokenData.access_token;
  const expiresAt = tokenData.expires_in;
  if (!accessToken || expiresAt === undefined) {
    throw new Error("Failed to refresh Sionyw access token");
  }
  persistRefreshedToken(clientDataPath, clientData, tokenData);
  cache.token = accessToken;
  cache.expiry = Date.now() + expiresAt * 1000 - 5 * 60 * 1000;
  return accessToken;
}

function reverseUrlParam(request: Request): string | null {
  const header = request.headers.get("risu-url");
  return header
    ? decodeURIComponent(normalizeAuthHeader(header))
    : new URL(request.url).searchParams.get("url");
}

function reverseRequestHeaders(request: Request): Record<string, string> {
  const header = request.headers.get("risu-header");
  const rawHeader = header
    ? parseJsonObject(
        JSON.parse(decodeURIComponent(normalizeAuthHeader(header))),
      )
    : Object.fromEntries(request.headers.entries());
  return normalizeForwardHeaders(rawHeader);
}

function applyServerAuth(
  deps: ProxyServiceDependencies,
  header: Record<string, string>,
): void {
  if (!requestHasServerAuth(header)) return;
  if (!existsSync(deps.authCodePath)) {
    delete header.authorization;
    return;
  }
  const authCode = readFileSync(deps.authCodePath, { encoding: "utf-8" });
  header.authorization = `Bearer ${authCode}`;
}

function requestHasServerAuth(header: Record<string, string>): boolean {
  return (
    Object.hasOwn(header, "authorization") &&
    String(header.authorization).startsWith("X-SERVER-REGISTER")
  );
}

async function reverseRequestBody(request: Request): Promise<Buffer | undefined> {
  if (request.method === "GET" || request.method === "HEAD") return undefined;
  const rawBody = await request.arrayBuffer();
  return rawBody.byteLength > 0 ? Buffer.from(rawBody) : undefined;
}

async function handleReverseProxy(
  deps: ProxyServiceDependencies,
  request: Request,
  clientIp: string,
): Promise<Response> {
  const urlParam = reverseUrlParam(request);
  if (!urlParam) return jsonError("URL has no param", 400);
  const header = reverseRequestHeaders(request);
  if (!header["x-forwarded-for"] && clientIp) {
    header["x-forwarded-for"] = clientIp;
  }
  applyServerAuth(deps, header);
  const timeoutMs = getRequestTimeoutMs(
    request.headers.get("risu-timeout-ms"),
  );
  const timeout = createTimeoutController(timeoutMs);
  try {
    const requestBody = await reverseRequestBody(request);
    const upstream = await fetch(urlParam, {
      method: request.method,
      headers: header,
      body: requestBody ? new Uint8Array(requestBody) : undefined,
      signal: timeout.signal,
    });
    return forwardUpstreamResponse(upstream);
  } catch (error) {
    if (toServerError(error).name === "AbortError") {
      return jsonError(
        timeoutMs
          ? `Proxy request timed out after ${timeoutMs}ms`
          : "Proxy request aborted",
        504,
      );
    }
    throw error;
  } finally {
    timeout.cleanup();
  }
}

function hubExternalUrl(request: Request): string {
  const pathHeader = request.headers.get("x-risu-node-path");
  const url = new URL(request.url);
  return pathHeader
    ? decodeURIComponent(normalizeAuthHeader(pathHeader))
    : HUB_URL +
        url.pathname.replace(/^\/hub-proxy/, "") +
        url.search;
}

function hubRequestHeaders(request: Request): Record<string, string> {
  const headers: Record<string, string> = Object.fromEntries(
    request.headers.entries(),
  );
  delete headers.host;
  delete headers.connection;
  delete headers["content-length"];
  delete headers["x-risu-node-path"];
  headers.origin = new URL(HUB_URL).origin;
  return headers;
}

async function hubResponseBody(request: Request): Promise<ArrayBuffer | undefined> {
  if (request.method === "GET" || request.method === "HEAD") return undefined;
  const body = await request.arrayBuffer();
  return body.byteLength > 0 ? body : undefined;
}

async function followHubRedirect(
  response: Response,
  hubTarget: string,
  init: RequestInit,
): Promise<Response> {
  if (
    response.status < 300 ||
    response.status >= 400 ||
    !response.headers.get("location")
  ) {
    return response;
  }
  const redirectTarget = normalizeHubProxyTarget(
    response.headers.get("location"),
    hubTarget,
  );
  if (!redirectTarget) {
    return jsonError("Hub redirect left the trusted origin", 502);
  }
  return fetch(redirectTarget, init);
}

function hubResponse(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const name of [
    "content-encoding",
    "content-length",
    "transfer-encoding",
  ]) {
    headers.delete(name);
  }
  return new Response(response.body, {
    status: response.status,
    headers,
  });
}

async function handleHubProxy(
  deps: ProxyServiceDependencies,
  tokenCache: { token: string | null; expiry: number },
  request: Request,
): Promise<Response> {
  try {
    const hubTarget = normalizeHubProxyTarget(hubExternalUrl(request));
    if (!hubTarget) return jsonError("Invalid hub proxy target", 400);
    const headers = hubRequestHeaders(request);
    if (headers.authorization === "X-Node-Server-Auth") {
      headers.authorization = `Bearer ${await getSionywAccessToken(deps, tokenCache)}`;
      delete headers["risu-auth"];
    }
    const init: RequestInit = {
      method: request.method,
      headers,
      body: await hubResponseBody(request),
      redirect: "manual",
    };
    const response = await fetch(hubTarget, init);
    const followed = await followHubRedirect(response, hubTarget, init);
    return hubResponse(followed);
  } catch (error) {
    console.error("[Hub Proxy] Error:", error);
    return jsonError(
      "Proxy request failed: " + toServerError(error).message,
      502,
    );
  }
}

/**
 * Creates the proxy service for reverse, hub, and streaming proxy routes.
 * 리버스·허브·스트리밍 프록시 라우트를 위한 프록시 서비스를 생성한다.
 */
const streamJobControllers = new WeakMap<
  ProxyService,
  ProxyStreamJobController
>();

export function createProxyService(
  deps: ProxyServiceDependencies,
): ProxyService {
  const streamJobs = createProxyStreamJobController();
  const accessTokenCache: { token: string | null; expiry: number } = {
    token: null,
    expiry: 0,
  };

  const service: ProxyService = {
    jobs: streamJobs.jobs,
    maxBodyBase64Bytes: PROXY_STREAM_MAX_BODY_BASE64_BYTES,
    maxActiveJobs: PROXY_STREAM_MAX_ACTIVE_JOBS,
    handleReverseProxy: (request, clientIp) =>
      handleReverseProxy(deps, request, clientIp),
    handleHubProxy: (request) => handleHubProxy(deps, accessTokenCache, request),
    sanitizeTargetUrl,
    normalizeForwardHeaders,
    normalizeHeartbeatSec: normalizeHeartbeat,
    createStreamJob: (input) => streamJobs.create(input),
    runStreamJob: (job, input) => streamJobs.run(job, input),
    abortStreamJob: (jobId) => streamJobs.abort(jobId),
    getStreamJob: (jobId) => streamJobs.get(jobId),
    getStreamJobCount: () => streamJobs.count(),
  };
  streamJobControllers.set(service, streamJobs);
  return service;
}

/** Starts periodic cleanup of finished streaming jobs. 완료된 작업의 정리를 시작한다. */
export function startProxyStreamJobGc(service: ProxyService): void {
  const controller = streamJobControllers.get(service);
  if (!controller) return;
  const timer = setInterval(() => controller.cleanupExpired(), 60000);
  timer.unref();
}
