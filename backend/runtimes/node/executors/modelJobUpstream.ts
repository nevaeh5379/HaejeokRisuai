/**
 * Upstream HTTP transport for durable model jobs.
 * 내구성 모델 잡의 상단 HTTP 전송 계층.
 */
import http from "node:http";
import https from "node:https";
import type { Readable } from "node:stream";
import { copyAllowedHeaders } from "../http/headerValues.ts";

const BLOCKED_JOB_HEADERS = new Set([
  "connection",
  "content-length",
  "host",
  "proxy-authorization",
  "proxy-authenticate",
  "risu-auth",
  "risu-timeout-ms",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_TIMEOUT_MS = 60 * 60 * 1000;

/** Upstream request description consumed by `requestUpstream`. `requestUpstream`에 전달되는 상단 요청 정보. */
export interface UpstreamRequestArg {
  targetUrl: string;
  method: string;
  headers: Record<string, string>;
  bodyBuffer?: Buffer;
  timeoutMs: number;
  signal?: AbortSignal;
}

/** Resolved upstream response handle. 상단 응답 핸들. */
export interface UpstreamResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Readable;
}

/** Clamps the requested job timeout into the allowed range (ms). 요청된 작업 제한 시간을 허용 범위(ms) 안으로 조정한다. */
export function normalizeTimeout(value: number | string | null | undefined): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(1, Math.floor(parsed)));
}

/**
 * Copies caller headers, dropping hop-by-hop and proxy-auth headers so secrets are never journaled.
 * 비밀 정보가 저널에 남지 않도록 홉별 및 프록시 인증 헤더를 제거해 복사한다.
 */
export function normalizeHeaders(
  input?: Record<string, string>,
): Record<string, string> {
  const out = copyAllowedHeaders(input, BLOCKED_JOB_HEADERS, {
    lowercase: true,
  });
  out["accept-encoding"] = "identity";
  return out;
}

/** Sends an upstream request and resolves with its response stream. 상단 요청을 보내고 응답 스트림과 함께 완료한다. */
export function requestUpstream(arg: UpstreamRequestArg): Promise<UpstreamResponse> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(arg.targetUrl);
    const client = parsed.protocol === "https:" ? https : http;
    const headers: Record<string, string | number> = {
      ...arg.headers,
      host: parsed.host,
    };
    if (arg.bodyBuffer) {
      headers["content-length"] = String(arg.bodyBuffer.length);
    }
    let settled = false;
    let upstreamResponse: Readable | null = null;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const req = client.request(
      parsed,
      { method: arg.method, headers },
      (res) => {
        if (settled) {
          res.destroy();
          return;
        }
        settled = true;
        upstreamResponse = res;
        resolve({
          status: res.statusCode || 502,
          headers: res.headers,
          body: res,
        });
      },
    );
    req.on("error", fail);
    req.setTimeout(arg.timeoutMs, () => {
      req.destroy(
        new Error(`Upstream request timed out after ${arg.timeoutMs}ms`),
      );
    });
    if (arg.signal) {
      const abort = () => {
        const error = new Error("Model job aborted");
        error.name = "AbortError";
        upstreamResponse?.destroy(error);
        req.destroy(error);
      };
      if (arg.signal.aborted) {
        abort();
        return;
      }
      arg.signal.addEventListener("abort", abort, { once: true });
    }
    if (arg.bodyBuffer && arg.method !== "GET" && arg.method !== "HEAD") {
      req.write(arg.bodyBuffer);
    }

    req.end();
  });
}