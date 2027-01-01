import * as crypto from "node:crypto";
import type { ProxyStreamArgs, ProxyStreamJob } from "../serverTypes.ts";
import { describeBoundaryError } from "../boundaries/error.ts";
import { toServerError } from "../http/serverError.ts";
import { sanitizeTargetUrl } from "./proxyUrl.ts";
import { normalizeForwardHeaders } from "./proxyHeaders.ts";
import { requestLocalTargetStream } from "./proxyUpstream.ts";

const DEFAULT_TIMEOUT_MS = 600000;
const DEFAULT_HEARTBEAT_SEC = 15;
const HEARTBEAT_MIN_SEC = 5;
const HEARTBEAT_MAX_SEC = 60;
const MAX_PENDING_EVENTS = Number.parseInt(
  process.env.HAEJEOK_PROXY_PENDING_EVENTS || "128",
  10,
) || 128;
const MAX_PENDING_BYTES = Number.parseInt(
  process.env.HAEJEOK_PROXY_PENDING_BYTES || String(512 * 1024),
  10,
) || 512 * 1024;
const DONE_GRACE_MS = 10000;

type ProxyStreamEvent =
  | { type: "chunk"; dataBase64: string }
  | {
      type: "upstream_headers";
      status: number;
      headers: Record<string, string>;
    }
  | { type: "done" }
  | { type: "error"; status: number; message: string };

export interface ProxyStreamJobController {
  readonly jobs: Map<string, ProxyStreamJob>;
  create(input: {
    heartbeatSec: number;
    timeoutMs: number | string | undefined;
  }): ProxyStreamJob;
  run(job: ProxyStreamJob, input: ProxyStreamArgs): void;
  abort(jobId: string): void;
  get(jobId: string): ProxyStreamJob | undefined;
  count(): number;
  cleanupExpired(now?: number): void;
}

function normalizeTimeout(timeoutMs: number): number {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(3600000, Math.max(1, Math.floor(timeoutMs)));
}

export function normalizeHeartbeat(heartbeatSec: number | undefined): number {
  if (!Number.isFinite(heartbeatSec)) return DEFAULT_HEARTBEAT_SEC;
  return Math.min(
    HEARTBEAT_MAX_SEC,
    Math.max(HEARTBEAT_MIN_SEC, Math.floor(Number(heartbeatSec))),
  );
}

function pendingEventLimitReached(job: ProxyStreamJob): boolean {
  return (
    job.pendingEvents.length > MAX_PENDING_EVENTS ||
    job.pendingBytes > MAX_PENDING_BYTES
  );
}

function dropPendingEvent(job: ProxyStreamJob): void {
  const removed = job.pendingEvents.shift();
  if (!removed) return;
  job.pendingBytes -= Buffer.byteLength(removed);
}

function pushEvent(job: ProxyStreamJob, event: ProxyStreamEvent): void {
  job.updatedAt = Date.now();
  const text = JSON.stringify(event);
  if (job.clients.size === 0) {
    job.pendingEvents.push(text);
    job.pendingBytes += Buffer.byteLength(text);
    while (pendingEventLimitReached(job)) dropPendingEvent(job);
    return;
  }
  for (const client of job.clients) {
    if (client.readyState === 1) client.send(text);
  }
}

function markDone(job: ProxyStreamJob): void {
  if (job.done) return;
  job.done = true;
  job.cleanupAt = Date.now() + DONE_GRACE_MS;
}

async function streamJobBody(
  job: ProxyStreamJob,
  body: NodeJS.ReadableStream,
): Promise<void> {
  for await (const value of body) {
    if (job.abortController.signal.aborted) break;
    if (value && value.length > 0) {
      pushEvent(job, {
        type: "chunk",
        dataBase64: Buffer.from(value).toString("base64"),
      });
    }
  }
}

async function runJob(
  job: ProxyStreamJob,
  arg: ProxyStreamArgs,
): Promise<void> {
  const targetUrl = sanitizeTargetUrl(arg.targetUrl);
  if (!targetUrl) {
    pushEvent(job, {
      type: "error",
      status: 400,
      message: "Blocked non-local target URL",
    });
    markDone(job);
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
    const upstream = await requestLocalTargetStream(targetUrl, {
      method: arg.method,
      headers,
      bodyBuffer,
      timeoutMs: job.timeoutMs,
      signal: job.abortController.signal,
    });
    pushEvent(job, {
      type: "upstream_headers",
      status: upstream.status,
      headers: upstream.headers,
    });
    await streamJobBody(job, upstream.body);
    pushEvent(job, { type: "done" });
    markDone(job);
  } catch (error) {
    pushEvent(job, {
      type: "error",
      status: 504,
      message:
        toServerError(error).name === "AbortError"
          ? "Proxy stream job aborted"
          : describeBoundaryError(error),
    });
    markDone(job);
  }
}

function shouldCleanup(job: ProxyStreamJob, now: number): boolean {
  return (
    job.done &&
    job.clients.size === 0 &&
    job.cleanupAt > 0 &&
    now >= job.cleanupAt
  );
}

function shouldAbortStale(job: ProxyStreamJob, now: number): boolean {
  return (
    !job.done &&
    now - job.updatedAt >
      Math.max(DEFAULT_TIMEOUT_MS, job.timeoutMs * 2)
  );
}

function createJob(
  jobs: Map<string, ProxyStreamJob>,
  input: { heartbeatSec: number; timeoutMs: number | string | undefined },
): ProxyStreamJob {
  const id = crypto.randomUUID();
  const timeoutMs = normalizeTimeout(Number(input.timeoutMs));
  const heartbeatSec = normalizeHeartbeat(input.heartbeatSec);
  const controller = new AbortController();
  const createdAt = Date.now();
  const job: ProxyStreamJob = {
    id,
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
  jobs.set(id, job);
  return job;
}

export function createProxyStreamJobController(): ProxyStreamJobController {
  const jobs = new Map<string, ProxyStreamJob>();

  function cleanup(jobId: string): void {
    const job = jobs.get(jobId);
    if (!job) return;
    for (const client of job.clients) {
      try {
        client.close();
      } catch (error) {
        console.warn("[proxy-stream] Client close failed:", error);
      }
    }
    jobs.delete(jobId);
  }

  function abort(jobId: string): void {
    const job = jobs.get(jobId);
    if (!job) return;
    job.abortController.abort();
    markDone(job);
    cleanup(jobId);
  }

  function cleanupExpired(now = Date.now()): void {
    for (const [jobId, job] of jobs.entries()) {
      if (
        !job.done &&
        now >= job.deadlineAt &&
        !job.abortController.signal.aborted
      ) {
        job.abortController.abort();
      }
      if (shouldCleanup(job, now)) {
        abort(jobId);
        continue;
      }
      if (shouldAbortStale(job, now)) abort(jobId);
    }
  }

  return {
    jobs,
    create: (input) => createJob(jobs, input),
    run: (job, input) => {
      void runJob(job, input);
    },
    abort,
    get: (jobId) => jobs.get(jobId),
    count: () => jobs.size,
    cleanupExpired,
  };
}
