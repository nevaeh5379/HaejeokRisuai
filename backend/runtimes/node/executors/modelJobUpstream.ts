/**
 * Upstream HTTP transport for durable model jobs.
 * 내구성 모델 잡의 상단 HTTP 전송 계층입니다.
 */
import http from "node:http";
import https from "node:https";
import type { Readable } from "node:stream";

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_TIMEOUT_MS = 60 * 60 * 1000;

/** Upstream request description consumed by requestUpstream. / 상단 요청 정보입니다. */
export interface UpstreamRequestArg {
  targetUrl: string;
  method: string;
  headers: Record<string, string>;
  bodyBuffer?: Buffer;
  timeoutMs: number;
  signal?: AbortSignal;
}

/** Resolved upstream response handle. / 상단 응답 핸들입니다. */
export interface UpstreamResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Readable;
}

/**
 * Clamps the requested job timeout into the accepted range.
 * 요청된 작업 제한 시간을 허용 범위 안으로 조정하는 함수.
 *
 * @param value - Raw timeout input. 원시 제한 시간 입력값.
 * @returns A bounded positive timeout in milliseconds. 밀리초 단위의 제한된 양수 제한 시간.
 */
export function normalizeTimeout(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(1, Math.floor(parsed)));
}

/**
 * Copies caller headers, dropping hop-by-hop and proxy-auth headers.
 * The journal must never persist secrets from the request.
 * 호출자 헤더에서 홉별·프록시 인증 헤더를 제거해 복사합니다.
 * 저널에는 요청의 비밀이 절대 남지 않아야 합니다.
 *
 * @param input - Raw header bag. 원시 헤더 모음.
 * @returns Lower-cased safe headers. 소문자 변환된 안전한 헤더.
 */
export function normalizeHeaders(input: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) return out;
  const blocked = new Set([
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
  for (const [rawKey, rawValue] of Object.entries(input)) {
    const value = typeof rawValue === "string" ? rawValue : null;
    if (value === null) continue;
    const key = rawKey.toLowerCase();
    if (!blocked.has(key)) out[key] = value;
  }
  out["accept-encoding"] = "identity";
  return out;
}

/**
 * Sends one upstream request and resolves with its response stream.
 * 상단 요청 하나를 보내 응답 스트림과 함께 해결되는 함수.
 *
 * @param arg - Target URL, method, headers and optional body. 대상 URL·메서드·헤더·선택적 본문.
 * @returns Resolves with status, headers and the response stream. 상태·헤더·응답 스트림으로 해결되는 프라미스.
 */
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