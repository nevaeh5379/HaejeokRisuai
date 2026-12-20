/**
 * Typed model-job execution for the Node server.
 * Node 서버의 모델 잡 실행을 타이핑한 구현입니다.
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import http from "node:http";
import https from "node:https";
import crypto from "node:crypto";
import { once } from "node:events";
import type { Readable } from "node:stream";
import type { Hono, MiddlewareHandler } from "hono";
import { streamResponse } from "../http/streamResponse.ts";
import {
  MODEL_JOB_TERMINAL_STATUSES,
  normalizeModelJobCreateRequest,
  type DurableModelJobRecord,
  type NormalizedCreateModelJobRequest,
} from "../../../../shared/protocol/modelJobs.ts";
import type { JsonObject, JsonValue } from "../../../../shared/protocol/json.ts";

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_TIMEOUT_MS = 60 * 60 * 1000;
const TAIL_WAIT_MS = 1000;
const CLEANUP_INTERVAL_MS = 10 * 60 * 1000;
const RETAIN_TERMINAL = 50;
const RETAIN_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const TERMINAL = new Set<string>(MODEL_JOB_TERMINAL_STATUSES);

/**
 * Minimal logger contract expected from the host server.
 * 호스트 서버가 제공해야 하는 최소 로거 계약입니다.
 */
interface JobLogger {
  error: (message: string, ...args: LogArg[]) => void;
  warn?: (message: string, ...args: LogArg[]) => void;
}

/** Extra logger payload: JSON-safe values plus caught errors. 로거 추가 페이로드: JSON 안전 값과 캐치된 오류입니다. */
type LogArg = JsonValue | Error;

/**
 * Lifecycle phase emitted for the durable model-job realtime event.
 * 내구성 모델 잡 실시간 이벤트로 전파되는 생명주기 단계입니다.
 */
type ModelJobEventPhase = "created" | "terminal";

/** In-flight state tracked per running job. / 진행 중 잡마다 추적하는 상태입니다. */
interface ActiveModelJob {
  id: string;
  controller: AbortController;
  waiters: Array<() => void>;
  bytesWritten: number;
  sourceClientId: string | null;
}

/** Upstream request description consumed by requestUpstream. / 상단 요청 정보입니다. */
interface UpstreamRequestArg {
  targetUrl: string;
  method: string;
  headers: Record<string, string>;
  bodyBuffer?: Buffer;
  timeoutMs: number;
  signal?: AbortSignal;
}

/** Resolved upstream response handle. / 상단 응답 핸들입니다. */
interface UpstreamResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Readable;
}

/** Result shape for createJob. / 잡 생성 결과 형태입니다. */
type CreateJobResult =
  | { jobId: string; runPromise: Promise<void> }
  | { error: string; httpStatus: number; jobId?: string };

/** Result shape for claim/delete. / 잡 요청·삭제 결과 형태입니다. */
type MutationJobResult =
  | { success: true; aborted?: boolean; deleted?: boolean }
  | { error: string; httpStatus: number };

/** Route registration options. / 라우트 등록 옵션입니다. */
interface RouteOptions {
  auth?: MiddlewareHandler;
  limiter?: MiddlewareHandler;
}

/** Options accepted by createModelJobManager. / 관리자 생성 옵션입니다. */
export interface ModelJobManagerOptions {
  saveDir?: string;
  logger?: JobLogger;
  onEvent?:
    | ((
        phase: ModelJobEventPhase,
        job: DurableModelJobRecord,
        context: { sourceClientId?: string | null },
      ) => void)
    | null;
}

/** Public manager surface. / 관리자의 공개 인터페이스입니다. */
export interface ModelJobManager {
  registerRoutes(app: Hono, options?: RouteOptions): void;
  createJob(
    arg: unknown,
    eventContext?: { sourceClientId?: unknown },
  ): CreateJobResult;
  getJob(jobId: string): DurableModelJobRecord | null;
  listJobs(
    filter: "active" | "unclaimed" | "running",
  ): DurableModelJobRecord[] | null;
  claimJob(jobId: string): Promise<MutationJobResult>;
  deleteJob(jobId: string): Promise<MutationJobResult>;
  streamJob(jobId: string, signal: AbortSignal): Promise<Response>;
  cleanup(): void;
  journalPath(jobId: string): string;
  close(): Promise<void>;
}

function normalizeTimeout(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(1, Math.floor(parsed)));
}

/**
 * Copies caller headers, dropping hop-by-hop and proxy-auth headers.
 * The journal must never persist secrets from the request.
 * 호출자 헤더에서 홉별·프록시 인증 헤더를 제거해 복사합니다.
 * 저널에는 요청의 비밀이 절대 남지 않아야 합니다.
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
  for (const [rawKey, rawValue] of Object.entries(input as JsonObject)) {
    if (typeof rawKey !== "string" || typeof rawValue !== "string") continue;
    const key = rawKey.toLowerCase();
    if (!blocked.has(key)) out[key] = rawValue;
  }
  out["accept-encoding"] = "identity";
  return out;
}

function requestUpstream(arg: UpstreamRequestArg): Promise<UpstreamResponse> {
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

/**
 * Checks whether a running record still has a live, non-aborted request.
 * A record whose in-flight request was already aborted must not block a new
 * generation for the chat.
 * 실행 중 레코드가 중단되지 않은 활성 요청을 아직 가지고 있는지 확인합니다.
 * 진행 중 요청이 이미 중단된 레코드는 채팅의 새 생성을 막아서는 안 됩니다.
 */
function isRunningModelJobActive(
  record: DurableModelJobRecord,
  lookup: (jobId: string) => ActiveModelJob | undefined,
): boolean {
  if (record.status !== "running") return false;
  if (record.recoverable === false) return true;
  const job = lookup(record.id);
  if (!job) return true;
  return !job.controller.signal.aborted;
}

export function createModelJobManager({
  saveDir,
  logger = console,
  onEvent = null,
}: ModelJobManagerOptions = {}): ModelJobManager {
  const root = path.join(
    saveDir || path.join(process.cwd(), "save"),
    "model-jobs",
  );
  const metadataPath = path.join(root, "index.json");
  fs.mkdirSync(root, { recursive: true });

  let records: DurableModelJobRecord[] = [];
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(metadataPath, "utf8"));
    if (Array.isArray(parsed)) records = parsed as DurableModelJobRecord[];
  } catch {
    /* first run or damaged sidecar */
  }

  const activeJobs = new Map<string, ActiveModelJob>();
  let writeChain = Promise.resolve();

  function journalPath(jobId: string): string {
    return path.join(root, `${jobId}.journal`);
  }

  function persist(): Promise<void> {
    const snapshot = JSON.stringify(records, null, 2);
    writeChain = writeChain
      .then(async () => {
        const tmp = `${metadataPath}.tmp`;
        await fsp.writeFile(tmp, snapshot, { mode: 0o600 });
        await fsp.rename(tmp, metadataPath);
      })
      .catch((error: unknown) =>
        logger.error(
          "[model-jobs] metadata write failed",
          error instanceof Error ? error : String(error),
        ),
      );
    return writeChain;
  }

  function findRecord(jobId: string): DurableModelJobRecord | null {
    return records.find((record) => record.id === jobId) || null;
  }

  function publicRecord(record: DurableModelJobRecord | null) {
    if (!record) return null;
    const active = activeJobs.get(record.id);
    const merged: DurableModelJobRecord = {
      ...record,
      bytes: active?.bytesWritten ?? record.bytes ?? 0,
    };
    if (active?.sourceClientId) merged.sourceClientId = active.sourceClientId;
    return merged;
  }

  function emitEvent(
    type: ModelJobEventPhase,
    record: DurableModelJobRecord,
    context: { sourceClientId?: string | null } = {},
  ): void {
    if (typeof onEvent !== "function" || !record) return;
    try {
      const publicJob = publicRecord(record);
      if (publicJob) onEvent(type, publicJob, context);
    } catch (error) {
      logger.warn?.(
        "[model-jobs] event listener failed",
        error instanceof Error ? error : String(error),
      );
    }
  }

  function notify(job: ActiveModelJob): void {
    const waiters = job.waiters.splice(0);
    for (const wake of waiters) wake();
  }

  function waitForEvent(jobId: string): Promise<void> {
    const job = activeJobs.get(jobId);
    if (!job) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const index = job.waiters.indexOf(wake);
        if (index >= 0) job.waiters.splice(index, 1);
        resolve();
      }, TAIL_WAIT_MS);
      const wake = () => {
        clearTimeout(timer);
        resolve();
      };
      job.waiters.push(wake);
      if (!activeJobs.has(jobId)) notify(job);
    });
  }

  function cleanup(): void {
    const now = Date.now();
    const terminal = records.filter((record) => TERMINAL.has(record.status));
    const removable = terminal
      .filter((record) => record.claimed || record.recoverable === false)
      .filter(
        (record) => (record.endedAt || record.createdAt) < now - RETAIN_AGE_MS,
      );
    const protectedIds = new Set(
      records
        .filter((record) => !record.claimed && record.recoverable !== false)
        .map((record) => record.id),
    );
    const overflow = terminal
      .slice()
      .sort((a, b) => (b.endedAt || b.createdAt) - (a.endedAt || a.createdAt))
      .slice(RETAIN_TERMINAL);
    const deleteIds = new Set(removable.map((record) => record.id));
    for (const record of overflow) {
      if (!protectedIds.has(record.id)) deleteIds.add(record.id);
    }

    if (deleteIds.size === 0) return;
    records = records.filter((record) => !deleteIds.has(record.id));
    for (const id of deleteIds) {
      try {
        fs.unlinkSync(journalPath(id));
      } catch {
        /* already gone */
      }
    }

    void persist();
  }

  async function runJob(job: ActiveModelJob, arg: UpstreamRequestArg) {
    const stream = fs.createWriteStream(journalPath(job.id), { flags: "a" });
    let writeError: Error | null = null;
    stream.on("error", (error: Error) => {
      writeError ||= error;
    });
    let failure: Error | null = null;
    try {
      const upstream = await requestUpstream(arg);
      const record = findRecord(job.id);
      if (record) {
        record.upstreamStatus = upstream.status;
        const contentType = upstream.headers["content-type"];
        record.contentType =
          typeof contentType === "string" ? contentType : null;
        await persist();
      }
      for await (const chunk of upstream.body) {
        if (job.controller.signal.aborted) break;
        if (!chunk || chunk.length === 0) continue;
        if (writeError) throw writeError;
        const ok = stream.write(chunk);
        job.bytesWritten += chunk.length;
        notify(job);
        if (!ok) await once(stream, "drain");
      }
      if (writeError) throw writeError;
      if (job.controller.signal.aborted) {
        const error = new Error("Model job aborted");
        error.name = "AbortError";
        throw error;
      }
    } catch (error) {
      failure = error as Error;
    } finally {
      await new Promise((resolve) => stream.end(resolve));
      if (!failure && writeError) failure = writeError;
      const record = findRecord(job.id);
      if (record) {
        record.status = !failure
          ? "done"
          : failure.name === "AbortError" || job.controller.signal.aborted
            ? "aborted"
            : "failed";
        record.error =
          record.status === "failed"
            ? String(failure?.message || failure)
            : null;
        record.endedAt = Date.now();
        record.bytes = job.bytesWritten;
        await persist();
        emitEvent("terminal", record, { sourceClientId: job.sourceClientId });
      }
      activeJobs.delete(job.id);
      notify(job);
    }
  }

  function createJob(
    arg: unknown,
    eventContext: { sourceClientId?: unknown } = {},
  ): CreateJobResult {
    const normalized = normalizeModelJobCreateRequest(arg);
    if (normalized.error) {
      return { error: normalized.error, httpStatus: normalized.httpStatus };
    }

    const request = normalized.value as NormalizedCreateModelJobRequest;
    const { chatId, recoverable } = request;
    if (recoverable) {
      const running = records.find(
        (record) =>
          record.chatId === chatId &&
          isRunningModelJobActive(record, (id) => activeJobs.get(id)),
      );
      if (running) {
        return {
          error: "A generation is already running for this chat",
          httpStatus: 409,
          jobId: running.id,
        };
      }
    }

    const id = crypto.randomUUID();
    const createdAt = Date.now();
    const record: DurableModelJobRecord = {
      id,
      chatId,
      generationId: request.generationId,
      protocol: request.protocol,
      model: request.model,
      speakerId: request.speakerId,
      targetOrigin: request.targetOrigin,
      streaming: request.streaming,
      recoverable,
      status: "running",
      upstreamStatus: null,
      contentType: null,
      error: null,
      createdAt,
      endedAt: null,
      bytes: 0,
      claimed: false,
    };
    records.push(record);
    fs.closeSync(fs.openSync(journalPath(id), "w"));
    const sourceClientId =
      typeof eventContext.sourceClientId === "string"
        ? eventContext.sourceClientId
        : null;
    const job: ActiveModelJob = {
      id,
      controller: new AbortController(),
      waiters: [],
      bytesWritten: 0,
      sourceClientId,
    };
    activeJobs.set(id, job);
    emitEvent("created", record, { sourceClientId: job.sourceClientId });
    void persist();
    const runPromise = runJob(job, {
      targetUrl: request.targetUrl,
      method: request.method,
      headers: normalizeHeaders(request.headers),
      bodyBuffer: request.body ? Buffer.from(request.body, "utf8") : undefined,
      timeoutMs: normalizeTimeout(request.timeoutMs),
    }).catch((error: unknown) =>
      logger.error(
        "[model-jobs] run failed",
        error instanceof Error ? error : String(error),
      ),
    );
    return { jobId: id, runPromise };
  }

  function getJob(jobId: string): DurableModelJobRecord | null {
    return publicRecord(findRecord(jobId));
  }

  function listJobs(
    filter: "active" | "unclaimed" | "running",
  ): DurableModelJobRecord[] | null {
    if (filter === "running") {
      return records
        .filter((record) => record.status === "running")
        .map((record) => publicRecord(record))
        .filter((record): record is DurableModelJobRecord => record !== null);
    }

    if (filter === "active") {
      return records
        .filter(
          (record) =>
            record.status === "running" && record.recoverable !== false,
        )
        .sort((a, b) => b.createdAt - a.createdAt)
        .map((record) => publicRecord(record))
        .filter((record): record is DurableModelJobRecord => record !== null);
    }

    if (filter === "unclaimed") {
      return records
        .filter(
          (record) =>
            TERMINAL.has(record.status) && record.status !== "aborted",
        )
        .filter((record) => record.recoverable !== false && !record.claimed)
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((record) => publicRecord(record))
        .filter((record): record is DurableModelJobRecord => record !== null);
    }

    return null;
  }

  async function claimJob(jobId: string): Promise<MutationJobResult> {
    const record = findRecord(jobId);
    if (!record) return { error: "Job not found", httpStatus: 404 };
    if (!TERMINAL.has(record.status)) {
      return { error: "Job is still running", httpStatus: 409 };
    }

    record.claimed = true;
    await persist();
    return { success: true };
  }

  async function deleteJob(jobId: string): Promise<MutationJobResult> {
    const record = findRecord(jobId);
    if (!record) return { error: "Job not found", httpStatus: 404 };
    const active = activeJobs.get(jobId);
    if (active) {
      active.controller.abort();
      return { success: true, aborted: true };
    }
    records = records.filter((item) => item.id !== jobId);
    try {
      await fsp.unlink(journalPath(jobId));
    } catch {
      /* already gone */
    }
    await persist();
    return { success: true, deleted: true };
  }

  async function streamJob(
    jobId: string,
    signal: AbortSignal,
  ): Promise<Response> {
    let record = findRecord(jobId);
    if (!record) {
      return Response.json({ error: "Job not found" }, { status: 404 });
    }

    while (
      !signal.aborted &&
      record.status === "running" &&
      record.upstreamStatus == null &&
      activeJobs.has(jobId)
    ) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      record = findRecord(jobId);
      if (!record) {
        return Response.json({ error: "Job not found" }, { status: 404 });
      }
    }

    const headers = new Headers({
      "content-type": record.contentType || "application/octet-stream",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
      "x-model-job-id": record.id,
      "x-model-job-status": record.status,
    });
    if (record.upstreamStatus != null) {
      headers.set("x-model-job-upstream-status", String(record.upstreamStatus));
    }

    return streamResponse(
      async (sink) => {
        let handle: fsp.FileHandle;
        try {
          handle = await fsp.open(journalPath(jobId), "r");
        } catch {
          return;
        }
        try {
          let offset = 0;
          let sawTerminal = false;
          while (!signal.aborted) {
            const buffer = Buffer.allocUnsafe(64 * 1024);
            const { bytesRead } = await handle.read(
              buffer,
              0,
              buffer.length,
              offset,
            );
            if (bytesRead > 0) {
              offset += bytesRead;
              await sink(buffer.subarray(0, bytesRead));
              continue;
            }
            if (sawTerminal) break;
            if (!activeJobs.has(jobId)) {
              sawTerminal = true;
              continue;
            }
            await waitForEvent(jobId);
          }
        } finally {
          await handle.close();
        }
      },
      { headers },
    );
  }

  function registerRoutes(
    app: Hono,
    { auth, limiter }: RouteOptions = {},
  ): void {
    const guards = [limiter, auth].filter(Boolean) as MiddlewareHandler[];

    if (guards.length) app.use("/api/model-jobs", ...guards);
    app.post("/api/model-jobs", async (c) => {
      const body = await c.req.json().catch(() => undefined);
      const result = createJob(body, {
        sourceClientId: c.req.header("x-risu-client-id"),
      });
      if ("error" in result && result.error) {
        return c.json(
          { error: result.error, jobId: result.jobId },
          (result.httpStatus || 400) as 400,
        );
      }
      return c.json({ jobId: result.jobId });
    });

    app.get("/api/model-jobs", async (c) => {
      const filter = c.req.query("active")
        ? "active"
        : c.req.query("unclaimed")
          ? "unclaimed"
          : null;
      const jobs = filter ? listJobs(filter) : null;
      if (!jobs) {
        return c.json({ error: "active=1 or unclaimed=1 is required" }, 400);
      }
      return c.json({ jobs });
    });

    if (guards.length) app.use("/api/model-jobs/:id/stream", ...guards);
    app.get(
      "/api/model-jobs/:id/stream",
      async (c) => await streamJob(c.req.param("id"), c.req.raw.signal),
    );

    if (guards.length) app.use("/api/model-jobs/:id", ...guards);
    app.get("/api/model-jobs/:id", async (c) => {
      const job = getJob(c.req.param("id"));
      if (!job) return c.json({ error: "Job not found" }, 404);
      return c.json(job);
    });

    if (guards.length) app.use("/api/model-jobs/:id/claim", ...guards);
    app.post("/api/model-jobs/:id/claim", async (c) => {
      const result = await claimJob(c.req.param("id"));
      if ("error" in result) {
        return c.json(
          { error: result.error },
          (result.httpStatus || 400) as 400,
        );
      }
      return c.json(result);
    });

    if (guards.length) app.use("/api/model-jobs/:id", ...guards);
    app.delete("/api/model-jobs/:id", async (c) => {
      const result = await deleteJob(c.req.param("id"));
      if ("error" in result) {
        return c.json(
          { error: result.error },
          (result.httpStatus || 400) as 400,
        );
      }
      return c.json(result);
    });
  }

  const restartTime = Date.now();
  let recoveredRestartRows = false;
  for (const record of records) {
    if (record.status !== "running") continue;
    record.status = "failed";
    record.error = "server restart interrupted the upstream request";
    record.endedAt = restartTime;
    recoveredRestartRows = true;
  }
  if (recoveredRestartRows) void persist();

  cleanup();
  const cleanupTimer = setInterval(cleanup, CLEANUP_INTERVAL_MS);
  cleanupTimer.unref?.();

  return {
    registerRoutes,
    createJob,
    getJob,
    listJobs,
    claimJob,
    deleteJob,
    streamJob,
    cleanup,
    journalPath,
    async close() {
      clearInterval(cleanupTimer);
      for (const job of activeJobs.values()) job.controller.abort();
      await Promise.allSettled(
        Array.from(activeJobs.keys(), async (id) => {
          while (activeJobs.has(id)) {
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
        }),
      );
      await writeChain;
    },
  };
}
