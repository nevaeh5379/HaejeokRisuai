/**
 * Typed model-job execution for the Node server.
 * Node 서버의 모델 잡 실행을 타이핑한 구현입니다.
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { once } from "node:events";
import type { WriteStream } from "node:fs";
import type { Readable } from "node:stream";
import type { Hono, MiddlewareHandler } from "hono";
import { streamResponse, type ByteSink } from "../http/streamResponse.ts";
import {
  MODEL_JOB_TERMINAL_STATUSES,
  normalizeModelJobCreateRequest,
  type DurableModelJobRecord,
  type ModelJobStatus,
  type NormalizedCreateModelJobRequest,
} from "../../../../shared/protocol/modelJobs.ts";
import type { JsonValue } from "../../../../shared/protocol/json.ts";
import {
  normalizeHeaders,
  normalizeTimeout,
  requestUpstream,
  type UpstreamRequestArg,
  type UpstreamResponse,
} from "./modelJobUpstream.ts";
import {
  createModelJobRecord,
  parseModelJobRecords,
} from "./modelJobRecords.ts";
import { executorRouteGuards } from "./executorRouteGuards.ts";

export { normalizeHeaders };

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

/** Realtime listener invoked for created/terminal job phases. 생성·종료 단계에서 호출되는 실시간 리스너입니다. */
type ModelJobEventHandler = (
  phase: ModelJobEventPhase,
  job: DurableModelJobRecord,
  context: { sourceClientId?: string | null },
) => void;

/** In-flight state tracked per running job. / 진행 중 잡마다 추적하는 상태입니다. */
interface ActiveModelJob {
  id: string;
  controller: AbortController;
  waiters: Array<() => void>;
  bytesWritten: number;
  sourceClientId: string | null;
}

/** Mutable state shared by every model-job helper. 모든 모델 잡 보조 함수가 공유하는 가변 상태입니다. */
interface ModelJobContext {
  root: string;
  metadataPath: string;
  logger: JobLogger;
  onEvent: ModelJobEventHandler | null;
  records: DurableModelJobRecord[];
  activeJobs: Map<string, ActiveModelJob>;
  writeChain: Promise<void>;
}

/** Journal write-failure holder readable outside its listener. 리스너 밖에서도 읽을 수 있는 저널 쓰기 실패 홀더입니다. */
interface WriteFailureState {
  error: Error | null;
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
  onEvent?: ModelJobEventHandler | null;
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

/**
 * Resolves the journal file path for one job.
 * 잡 하나의 저널 파일 경로를 결정하는 함수.
 *
 * @param root - Model-job save directory. 모델 잡 저장 디렉터리.
 * @param jobId - Job identifier. 잡 식별자.
 * @returns Absolute journal path. 절대 저널 경로.
 */
function journalPathFor(root: string, jobId: string): string {
  return path.join(root, `${jobId}.journal`);
}

/**
 * Loads the metadata sidecar, ignoring first-run and damaged files.
 * 사이드카를 읽되 최초 실행·손상 파일은 무시하는 함수.
 *
 * @param metadataPath - Sidecar file path. 사이드카 파일 경로.
 * @returns Parsed durable records. 파싱된 내구성 레코드 목록.
 */
function loadModelJobRecords(metadataPath: string): DurableModelJobRecord[] {
  try {
    const parsed: unknown = JSON.parse(
      fs.readFileSync(metadataPath, "utf8"),
    );
    return parseModelJobRecords(parsed);
  } catch {
    /* first run or damaged sidecar */
  }
  return [];
}

/**
 * Serializes metadata writes through the shared write chain.
 * 공유 쓰기 체인으로 메타데이터 쓰기를 직렬화하는 함수.
 *
 * @param context - Shared model-job state. 공유 모델 잡 상태.
 * @returns The chained write promise. 체인된 쓰기 프라미스.
 */
function persistRecords(context: ModelJobContext): Promise<void> {
  const snapshot = JSON.stringify(context.records, null, 2);
  context.writeChain = context.writeChain
    .then(async () => {
      const tmp = `${context.metadataPath}.tmp`;
      await fsp.writeFile(tmp, snapshot, { mode: 0o600 });
      await fsp.rename(tmp, context.metadataPath);
    })
    .catch((error: unknown) =>
      context.logger.error(
        "[model-jobs] metadata write failed",
        toError(error),
      ),
    );
  return context.writeChain;
}

/**
 * Finds one durable record by identifier.
 * 식별자로 내구성 레코드 하나를 찾는 함수.
 *
 * @param context - Shared model-job state. 공유 모델 잡 상태.
 * @param jobId - Job identifier. 잡 식별자.
 * @returns The record, or null when absent. 레코드 또는 누락 시 null.
 */
function findRecord(
  context: ModelJobContext,
  jobId: string,
): DurableModelJobRecord | null {
  return context.records.find((record) => record.id === jobId) || null;
}

/**
 * Merges live in-flight progress into a public record view.
 * 진행 중 상태를 공개 레코드 뷰에 병합하는 함수.
 *
 * @param context - Shared model-job state. 공유 모델 잡 상태.
 * @param record - Stored record or null. 저장 레코드 또는 null.
 * @returns The merged public record, or null. 병합된 공개 레코드 또는 null.
 */
function publicRecord(
  context: ModelJobContext,
  record: DurableModelJobRecord | null,
): DurableModelJobRecord | null {
  if (!record) return null;
  const active = context.activeJobs.get(record.id);
  const merged: DurableModelJobRecord = {
    ...record,
    bytes: active?.bytesWritten ?? record.bytes ?? 0,
  };
  if (active?.sourceClientId) merged.sourceClientId = active.sourceClientId;
  return merged;
}

/**
 * Broadcasts one lifecycle event, never leaking listener failures.
 * 리스너 실패를 흘려보내지 않고 생명주기 이벤트 하나를 브로드캐스트하는 함수.
 *
 * @param context - Shared model-job state. 공유 모델 잡 상태.
 * @param type - Lifecycle phase. 생명주기 단계.
 * @param record - Stored record. 저장 레코드.
 * @param eventContext - Origin client metadata. 출처 클라이언트 메타데이터.
 */
function emitEvent(
  context: ModelJobContext,
  type: ModelJobEventPhase,
  record: DurableModelJobRecord,
  eventContext: { sourceClientId?: string | null } = {},
): void {
  if (!context.onEvent) return;
  try {
    const publicJob = publicRecord(context, record);
    if (publicJob) context.onEvent(type, publicJob, eventContext);
  } catch (error) {
    context.logger.warn?.(
      "[model-jobs] event listener failed",
      toError(error),
    );
  }
}

/**
 * Wakes every queued waiter of one job.
 * 잡 하나의 대기 중인 알림 모두를 깨우는 함수.
 *
 * @param job - Active job state. 활성 잡 상태.
 */
function notifyWaiters(job: ActiveModelJob): void {
  const waiters = job.waiters.splice(0);
  for (const wake of waiters) wake();
}

/**
 * Waits for the next journal update with a bounded tail timeout.
 * 제한된 대기 시간으로 다음 저널 갱신을 기다리는 함수.
 *
 * @param context - Shared model-job state. 공유 모델 잡 상태.
 * @param jobId - Job identifier. 잡 식별자.
 * @returns Resolves on update, wake or timeout. 갱신·알림·시간 초과 시 해결되는 프라미스.
 */
function waitForEvent(context: ModelJobContext, jobId: string): Promise<void> {
  const job = context.activeJobs.get(jobId);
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
    if (!context.activeJobs.has(jobId)) notifyWaiters(job);
  });
}

/**
 * Drops expired and overflowed terminal records with their journals.
 * 만료·초과된 종료 레코드를 저널과 함께 제거하는 함수.
 *
 * @param context - Shared model-job state. 공유 모델 잡 상태.
 */
function cleanupRecords(context: ModelJobContext): void {
  const now = Date.now();
  const terminal = context.records.filter((record) =>
    TERMINAL.has(record.status),
  );
  const removable = terminal
    .filter((record) => record.claimed || record.recoverable === false)
    .filter(
      (record) => (record.endedAt || record.createdAt) < now - RETAIN_AGE_MS,
    );
  const protectedIds = new Set(
    context.records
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
  context.records = context.records.filter(
    (record) => !deleteIds.has(record.id),
  );
  for (const id of deleteIds) {
    try {
      fs.unlinkSync(journalPathFor(context.root, id));
    } catch {
      /* already gone */
    }
  }

  void persistRecords(context);
}

/**
 * Converts any caught value into an Error for logging and status.
 * 캐치된 임의 값을 로거·상태용 Error로 바꾸는 함수.
 *
 * @param error - Caught value. 캐치된 값.
 * @returns An Error instance. Error 인스턴스.
 */
function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/**
 * Resolves the terminal status of a finished run.
 * 종료된 실행의 최종 상태를 결정하는 함수.
 *
 * @param failure - Captured failure, if any. 캡처된 실패 또는 없음.
 * @param aborted - Whether the job signal was aborted. 잡 신호 중단 여부.
 * @returns The persisted terminal status. 저장될 종료 상태.
 */
function finalStatus(failure: Error | null, aborted: boolean): ModelJobStatus {
  if (!failure) return "done";
  if (failure.name === "AbortError" || aborted) return "aborted";
  return "failed";
}

/**
 * Throws the shared AbortError when the job was cancelled.
 * 잡이 취소된 경우 공통 AbortError를 발생시키는 함수.
 *
 * @param job - Active job state. 활성 잡 상태.
 */
function throwIfJobAborted(job: ActiveModelJob): void {
  if (!job.controller.signal.aborted) return;
  const error = new Error("Model job aborted");
  error.name = "AbortError";
  throw error;
}

/**
 * Stores upstream status and content type on the durable record.
 * 상단 상태·콘텐츠 타입을 내구성 레코드에 저장하는 함수.
 *
 * @param context - Shared model-job state. 공유 모델 잡 상태.
 * @param jobId - Job identifier. 잡 식별자.
 * @param upstream - Resolved upstream response. 결정된 상단 응답.
 */
function applyUpstreamMetadata(
  context: ModelJobContext,
  jobId: string,
  upstream: UpstreamResponse,
): void {
  const record = findRecord(context, jobId);
  if (!record) return;
  record.upstreamStatus = upstream.status;
  const contentType = upstream.headers["content-type"];
  record.contentType = typeof contentType === "string" ? contentType : null;
}

/**
 * Streams the upstream body into the journal with backpressure.
 * 배압을 적용해 상단 본문을 저널로 스트리밍하는 함수.
 *
 * @param job - Active job state. 활성 잡 상태.
 * @param body - Upstream response stream. 상단 응답 스트림.
 * @param stream - Journal write stream. 저널 쓰기 스트림.
 * @param writeFailure - Shared journal failure holder. 공유 저널 실패 홀더.
 */
async function copyUpstreamBody(
  job: ActiveModelJob,
  body: Readable,
  stream: WriteStream,
  writeFailure: WriteFailureState,
): Promise<void> {
  const chunks: AsyncIterable<Buffer | undefined> = body;
  for await (const chunk of chunks) {
    if (job.controller.signal.aborted) break;
    if (!chunk || chunk.length === 0) continue;
    if (writeFailure.error) throw writeFailure.error;
    const ok = stream.write(chunk);
    job.bytesWritten += chunk.length;
    notifyWaiters(job);
    if (!ok) await once(stream, "drain");
  }
  if (writeFailure.error) throw writeFailure.error;
}

/**
 * Persists the terminal record, emits the event and frees the job slot.
 * 종료 레코드를 저장하고 이벤트를 전파하며 잡 슬롯을 해제하는 함수.
 *
 * @param context - Shared model-job state. 공유 모델 잡 상태.
 * @param job - Finished job state. 종료된 잡 상태.
 * @param failure - Captured failure, if any. 캡처된 실패 또는 없음.
 */
async function finalizeJobRun(
  context: ModelJobContext,
  job: ActiveModelJob,
  failure: Error | null,
): Promise<void> {
  const record = findRecord(context, job.id);
  if (record) {
    record.status = finalStatus(failure, job.controller.signal.aborted);
    record.error =
      record.status === "failed"
        ? String(failure?.message || failure)
        : null;
    record.endedAt = Date.now();
    record.bytes = job.bytesWritten;
    await persistRecords(context);
    emitEvent(context, "terminal", record, {
      sourceClientId: job.sourceClientId,
    });
  }
  context.activeJobs.delete(job.id);
  notifyWaiters(job);
}

/**
 * Runs one job: fetch upstream, journal bytes, finalize state.
 * 잡 하나 실행: 상단 조회·바이트 저널링·상태 종료 처리.
 *
 * @param context - Shared model-job state. 공유 모델 잡 상태.
 * @param job - Active job state. 활성 잡 상태.
 * @param arg - Upstream request description. 상단 요청 정보.
 */
async function runJob(
  context: ModelJobContext,
  job: ActiveModelJob,
  arg: UpstreamRequestArg,
): Promise<void> {
  const stream = fs.createWriteStream(journalPathFor(context.root, job.id), {
    flags: "a",
  });
  const writeFailure: WriteFailureState = { error: null };
  stream.on("error", (error: Error) => {
    writeFailure.error ||= error;
  });
  let failure: Error | null = null;
  try {
    const upstream = await requestUpstream(arg);
    applyUpstreamMetadata(context, job.id, upstream);
    await persistRecords(context);
    await copyUpstreamBody(job, upstream.body, stream, writeFailure);
    throwIfJobAborted(job);
  } catch (error) {
    failure = toError(error);
  } finally {
    await new Promise((resolve) => stream.end(resolve));
    if (!failure && writeFailure.error) failure = writeFailure.error;
    await finalizeJobRun(context, job, failure);
  }
}

/**
 * Builds the upstream request from a normalized create request.
 * 정규화된 생성 요청으로 상단 요청을 구성하는 함수.
 *
 * @param request - Normalized create request. 정규화된 생성 요청.
 * @returns Upstream transport arguments. 상단 전송 인자.
 */
function buildUpstreamRequest(
  request: NormalizedCreateModelJobRequest,
): UpstreamRequestArg {
  return {
    targetUrl: request.targetUrl,
    method: request.method,
    headers: normalizeHeaders(request.headers),
    bodyBuffer: request.body ? Buffer.from(request.body, "utf8") : undefined,
    timeoutMs: normalizeTimeout(request.timeoutMs),
  };
}

/**
 * Registers a new job, starts the detached run and returns its handle.
 * 새 잡을 등록하고 독립 실행을 시작해 핸들을 반환하는 함수.
 *
 * @param context - Shared model-job state. 공유 모델 잡 상태.
 * @param request - Normalized create request. 정규화된 생성 요청.
 * @param eventContext - Origin client metadata. 출처 클라이언트 메타데이터.
 * @returns Job identifier and run promise. 잡 식별자와 실행 프라미스.
 */
function startModelJob(
  context: ModelJobContext,
  request: NormalizedCreateModelJobRequest,
  eventContext: { sourceClientId?: unknown },
): CreateJobResult {
  const id = crypto.randomUUID();
  const record = createModelJobRecord(request, id);
  context.records.push(record);
  fs.closeSync(fs.openSync(journalPathFor(context.root, id), "w"));
  const job: ActiveModelJob = {
    id,
    controller: new AbortController(),
    waiters: [],
    bytesWritten: 0,
    sourceClientId:
      typeof eventContext.sourceClientId === "string"
        ? eventContext.sourceClientId
        : null,
  };
  context.activeJobs.set(id, job);
  emitEvent(context, "created", record, { sourceClientId: job.sourceClientId });
  void persistRecords(context);
  const runPromise = runJob(
    context,
    job,
    buildUpstreamRequest(request),
  ).catch((error: unknown) =>
    context.logger.error("[model-jobs] run failed", toError(error)),
  );
  return { jobId: id, runPromise };
}

/**
 * Finds the live recoverable job already running for one chat.
 * 한 채팅에서 이미 실행 중인 활성 복구 가능 잡을 찾는 함수.
 *
 * @param context - Shared model-job state. 공유 모델 잡 상태.
 * @param chatId - Chat identifier. 채팅 식별자.
 * @returns The running record, or null. 실행 중 레코드 또는 null.
 */
function findRunningForChat(
  context: ModelJobContext,
  chatId: string,
): DurableModelJobRecord | null {
  return (
    context.records.find(
      (record) =>
        record.chatId === chatId &&
        isRunningModelJobActive(record, (id) => context.activeJobs.get(id)),
    ) ?? null
  );
}

/**
 * Validates a create request and starts the job unless one already runs.
 * 생성 요청을 검증하고 이미 실행 중이 아니면 잡을 시작하는 함수.
 *
 * @param context - Shared model-job state. 공유 모델 잡 상태.
 * @param arg - Raw create request. 원시 생성 요청.
 * @param eventContext - Origin client metadata. 출처 클라이언트 메타데이터.
 * @returns Created job handle or a client error. 생성된 잡 핸들 또는 클라이언트 오류.
 */
function createJobRecord(
  context: ModelJobContext,
  arg: unknown,
  eventContext: { sourceClientId?: unknown } = {},
): CreateJobResult {
  const normalized = normalizeModelJobCreateRequest(arg);
  if (normalized.error !== undefined) {
    return { error: normalized.error, httpStatus: normalized.httpStatus };
  }
  const request = normalized.value;
  if (request.recoverable) {
    const running = findRunningForChat(context, request.chatId);
    if (running) {
      return {
        error: "A generation is already running for this chat",
        httpStatus: 409,
        jobId: running.id,
      };
    }
  }
  return startModelJob(context, request, eventContext);
}

/**
 * Publicizes records, dropping any null view.
 * 레코드를 공개 뷰로 바꾸고 null을 제외하는 함수.
 *
 * @param context - Shared model-job state. 공유 모델 잡 상태.
 * @param records - Stored records. 저장 레코드 목록.
 * @returns Public record views. 공개 레코드 뷰 목록.
 */
function publicizeRecords(
  context: ModelJobContext,
  records: DurableModelJobRecord[],
): DurableModelJobRecord[] {
  const result: DurableModelJobRecord[] = [];
  for (const record of records) {
    const publicized = publicRecord(context, record);
    if (publicized) result.push(publicized);
  }
  return result;
}

/**
 * Lists durable records for one requested filter.
 * 요청한 필터별 내구성 레코드를 나열하는 함수.
 *
 * @param context - Shared model-job state. 공유 모델 잡 상태.
 * @param filter - Requested filter. 요청한 필터.
 * @returns Public records for the filter. 필터별 공개 레코드.
 */
function listJobRecords(
  context: ModelJobContext,
  filter: "active" | "unclaimed" | "running",
): DurableModelJobRecord[] | null {
  if (filter === "running") {
    return publicizeRecords(
      context,
      context.records.filter((record) => record.status === "running"),
    );
  }
  if (filter === "active") {
    return publicizeRecords(
      context,
      context.records
        .filter(
          (record) =>
            record.status === "running" && record.recoverable !== false,
        )
        .sort((a, b) => b.createdAt - a.createdAt),
    );
  }
  return publicizeRecords(
    context,
    context.records
      .filter(
        (record) =>
          TERMINAL.has(record.status) && record.status !== "aborted",
      )
      .filter((record) => record.recoverable !== false && !record.claimed)
      .sort((a, b) => a.createdAt - b.createdAt),
  );
}

/**
 * Marks one terminal record as claimed by a client.
 * 종료된 레코드 하나를 클라이언트 요청 상태로 표시하는 함수.
 *
 * @param context - Shared model-job state. 공유 모델 잡 상태.
 * @param jobId - Job identifier. 잡 식별자.
 * @returns Success or a client error. 성공 또는 클라이언트 오류.
 */
async function claimJobRecord(
  context: ModelJobContext,
  jobId: string,
): Promise<MutationJobResult> {
  const record = findRecord(context, jobId);
  if (!record) return { error: "Job not found", httpStatus: 404 };
  if (!TERMINAL.has(record.status)) {
    return { error: "Job is still running", httpStatus: 409 };
  }

  record.claimed = true;
  await persistRecords(context);
  return { success: true };
}

/**
 * Aborts a live job or deletes a finished one with its journal.
 * 활성 잡을 중단하거나 종료된 잡을 저널과 함께 삭제하는 함수.
 *
 * @param context - Shared model-job state. 공유 모델 잡 상태.
 * @param jobId - Job identifier. 잡 식별자.
 * @returns Success flags or a client error. 성공 플래그 또는 클라이언트 오류.
 */
async function deleteJobRecord(
  context: ModelJobContext,
  jobId: string,
): Promise<MutationJobResult> {
  const record = findRecord(context, jobId);
  if (!record) return { error: "Job not found", httpStatus: 404 };
  const active = context.activeJobs.get(jobId);
  if (active) {
    active.controller.abort();
    return { success: true, aborted: true };
  }
  context.records = context.records.filter((item) => item.id !== jobId);
  try {
    await fsp.unlink(journalPathFor(context.root, jobId));
  } catch {
    /* already gone */
  }
  await persistRecords(context);
  return { success: true, deleted: true };
}

/**
 * Polls until the journal starts receiving upstream bytes.
 * 저널이 상단 바이트 수신을 시작할 때까지 폴링하는 함수.
 *
 * @param context - Shared model-job state. 공유 모델 잡 상태.
 * @param jobId - Job identifier. 잡 식별자.
 * @param signal - Client disconnect signal. 클라이언트 연결 끊김 신호.
 * @returns The waiting record, or null when gone. 대기 중인 레코드 또는 사라졌으면 null.
 */
async function waitForUpstreamStart(
  context: ModelJobContext,
  jobId: string,
  signal: AbortSignal,
): Promise<DurableModelJobRecord | null> {
  let record = findRecord(context, jobId);
  while (
    record !== null &&
    !signal.aborted &&
    record.status === "running" &&
    record.upstreamStatus == null &&
    context.activeJobs.has(jobId)
  ) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    record = findRecord(context, jobId);
  }
  return record;
}

/**
 * Builds the streaming response headers for one job.
 * 잡 하나의 스트리밍 응답 헤더를 만드는 함수.
 *
 * @param record - Durable record. 내구성 레코드.
 * @returns Response headers. 응답 헤더.
 */
function buildStreamHeaders(record: DurableModelJobRecord): Headers {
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
  return headers;
}

/**
 * Pumps journal bytes into the response sink until the job ends.
 * 잡 종료까지 저널 바이트를 응답 싱크로 끌어내는 함수.
 *
 * @param context - Shared model-job state. 공유 모델 잡 상태.
 * @param jobId - Job identifier. 잡 식별자.
 * @param signal - Client disconnect signal. 클라이언트 연결 끊김 신호.
 * @param sink - Response byte sink. 응답 바이트 싱크.
 */
async function pumpJournal(
  context: ModelJobContext,
  jobId: string,
  signal: AbortSignal,
  sink: ByteSink,
): Promise<void> {
  let handle: fsp.FileHandle;
  try {
    handle = await fsp.open(journalPathFor(context.root, jobId), "r");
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
      if (!context.activeJobs.has(jobId)) {
        sawTerminal = true;
        continue;
      }
      await waitForEvent(context, jobId);
    }
  } finally {
    await handle.close();
  }
}

/**
 * Streams one job journal as a response, waiting for upstream start.
 * 상단 시작을 기다려 잡 저널 하나를 응답으로 스트리밍하는 함수.
 *
 * @param context - Shared model-job state. 공유 모델 잡 상태.
 * @param jobId - Job identifier. 잡 식별자.
 * @param signal - Client disconnect signal. 클라이언트 연결 끊김 신호.
 * @returns The streaming response. 스트리밍 응답.
 */
async function streamJournal(
  context: ModelJobContext,
  jobId: string,
  signal: AbortSignal,
): Promise<Response> {
  const record = await waitForUpstreamStart(context, jobId, signal);
  if (!record) {
    return Response.json({ error: "Job not found" }, { status: 404 });
  }
  return streamResponse((sink) => pumpJournal(context, jobId, signal, sink), {
    headers: buildStreamHeaders(record),
  });
}

/**
 * Maps an internal status onto a client error status literal.
 * 내부 상태를 클라이언트 오류 상태 리터럴로 바꾸는 함수.
 *
 * @param status - Internal status. 내부 상태.
 * @returns A contentful client error status. 본문이 있는 클라이언트 오류 상태.
 */
function toJobErrorStatus(status: number): 400 | 404 | 409 | 413 {
  if (status === 404) return 404;
  if (status === 409) return 409;
  if (status === 413) return 413;
  return 400;
}

/**
 * Resolves the list filter from query flags without nested ternaries.
 * 중첩 삼항 없이 쿼리 플래그에서 목록 필터를 결정하는 함수.
 *
 * @param active - Active filter query value. 활성 필터 쿼리 값.
 * @param unclaimed - Unclaimed filter query value. 미요청 필터 쿼리 값.
 * @returns The filter or null when neither flag is set. 필터 또는 두 플래그 모두 없을 때 null.
 */
function listFilterFromQuery(
  active: string | undefined,
  unclaimed: string | undefined,
): "active" | "unclaimed" | null {
  if (active) return "active";
  if (unclaimed) return "unclaimed";
  return null;
}

/**
 * Registers collection routes for creating and listing jobs.
 * 잡 생성·목록 컬렉션 라우트를 등록하는 함수.
 *
 * @param app - Hono application. Hono 앱.
 * @param guards - Route guard middlewares. 라우트 보호 미들웨어.
 * @param manager - Model-job manager surface. 모델 잡 관리자 표면.
 */
function registerCollectionRoutes(
  app: Hono,
  guards: MiddlewareHandler[],
  manager: ModelJobManager,
): void {
  if (guards.length) app.use("/api/model-jobs", ...guards);
  app.post("/api/model-jobs", async (c) => {
    const body = await c.req.json().catch(() => undefined);
    const result = manager.createJob(body, {
      sourceClientId: c.req.header("x-risu-client-id"),
    });
    if ("error" in result && result.error) {
      return c.json(
        { error: result.error, jobId: result.jobId },
        toJobErrorStatus(result.httpStatus),
      );
    }
    return c.json({ jobId: result.jobId });
  });

  app.get("/api/model-jobs", (c) => {
    const filter = listFilterFromQuery(
      c.req.query("active"),
      c.req.query("unclaimed"),
    );
    const jobs = filter ? manager.listJobs(filter) : null;
    if (!jobs) {
      return c.json({ error: "active=1 or unclaimed=1 is required" }, 400);
    }
    return c.json({ jobs });
  });
}

/**
 * Registers per-job routes for streaming, reading, claiming and deleting.
 * 잡별 스트리밍·조회·요청·삭제 라우트를 등록하는 함수.
 *
 * @param app - Hono application. Hono 앱.
 * @param guards - Route guard middlewares. 라우트 보호 미들웨어.
 * @param manager - Model-job manager surface. 모델 잡 관리자 표면.
 */
function registerItemRoutes(
  app: Hono,
  guards: MiddlewareHandler[],
  manager: ModelJobManager,
): void {
  if (guards.length) app.use("/api/model-jobs/:id/stream", ...guards);
  app.get(
    "/api/model-jobs/:id/stream",
    (c) => manager.streamJob(c.req.param("id"), c.req.raw.signal),
  );

  if (guards.length) app.use("/api/model-jobs/:id", ...guards);
  app.get("/api/model-jobs/:id", (c) => {
    const job = manager.getJob(c.req.param("id"));
    if (!job) return c.json({ error: "Job not found" }, 404);
    return c.json(job);
  });

  if (guards.length) app.use("/api/model-jobs/:id/claim", ...guards);
  app.post("/api/model-jobs/:id/claim", async (c) => {
    const result = await manager.claimJob(c.req.param("id"));
    if ("error" in result) {
      return c.json(
        { error: result.error },
        toJobErrorStatus(result.httpStatus),
      );
    }
    return c.json(result);
  });

  if (guards.length) app.use("/api/model-jobs/:id", ...guards);
  app.delete("/api/model-jobs/:id", async (c) => {
    const result = await manager.deleteJob(c.req.param("id"));
    if ("error" in result) {
      return c.json(
        { error: result.error },
        toJobErrorStatus(result.httpStatus),
      );
    }
    return c.json(result);
  });
}

/**
 * Registers all model-job routes with caller-provided guards.
 * 전달받은 보호 미들웨어로 모든 모델 잡 라우트를 등록하는 함수.
 *
 * @param app - Hono application. Hono 앱.
 * @param options - Auth and limiter middlewares. 인증·제한 미들웨어.
 * @param manager - Model-job manager surface. 모델 잡 관리자 표면.
 */
function registerModelJobRoutes(
  app: Hono,
  options: RouteOptions,
  manager: ModelJobManager,
): void {
  const guards = executorRouteGuards(options.auth, options.limiter);
  registerCollectionRoutes(app, guards, manager);
  registerItemRoutes(app, guards, manager);
}

/**
 * Marks jobs interrupted by a server restart as failed.
 * 서버 재시작으로 중단된 잡을 실패로 표시하는 함수.
 *
 * @param context - Shared model-job state. 공유 모델 잡 상태.
 */
function recoverInterruptedJobs(context: ModelJobContext): void {
  const restartTime = Date.now();
  let recovered = false;
  for (const record of context.records) {
    if (record.status !== "running") continue;
    record.status = "failed";
    record.error = "server restart interrupted the upstream request";
    record.endedAt = restartTime;
    recovered = true;
  }
  if (recovered) void persistRecords(context);
}

/**
 * Stops the cleanup timer and waits for every active job to drain.
 * 정리 타이머를 멈추고 모든 활성 잡의 종료를 기다리는 함수.
 *
 * @param context - Shared model-job state. 공유 모델 잡 상태.
 * @param cleanupTimer - Interval handle. 인터벌 핸들.
 */
async function closeManager(
  context: ModelJobContext,
  cleanupTimer: NodeJS.Timeout,
): Promise<void> {
  clearInterval(cleanupTimer);
  for (const job of context.activeJobs.values()) job.controller.abort();
  await Promise.allSettled(
    Array.from(context.activeJobs.keys(), async (id) => {
      while (context.activeJobs.has(id)) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }),
  );
  await context.writeChain;
}

/**
 * Creates the durable model-job manager for the Node server.
 * Node 서버의 내구성 모델 잡 관리자를 만드는 함수.
 *
 * @param options - Save directory, logger and event hook. 저장 디렉터리·로거·이벤트 훅.
 * @returns The manager surface. 관리자 표면.
 */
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
  const context: ModelJobContext = {
    root,
    metadataPath,
    logger,
    onEvent,
    records: loadModelJobRecords(metadataPath),
    activeJobs: new Map<string, ActiveModelJob>(),
    writeChain: Promise.resolve(),
  };
  const manager: ModelJobManager = {
    registerRoutes: (app, routeOptions = {}) =>
      registerModelJobRoutes(app, routeOptions, manager),
    createJob: (arg, eventContext = {}) =>
      createJobRecord(context, arg, eventContext),
    getJob: (jobId) => publicRecord(context, findRecord(context, jobId)),
    listJobs: (filter) => listJobRecords(context, filter),
    claimJob: (jobId) => claimJobRecord(context, jobId),
    deleteJob: (jobId) => deleteJobRecord(context, jobId),
    streamJob: (jobId, signal) => streamJournal(context, jobId, signal),
    cleanup: () => cleanupRecords(context),
    journalPath: (jobId) => journalPathFor(root, jobId),
    close: () => closeManager(context, cleanupTimer),
  };
  recoverInterruptedJobs(context);
  cleanupRecords(context);
  const cleanupTimer = setInterval(
    () => cleanupRecords(context),
    CLEANUP_INTERVAL_MS,
  );
  cleanupTimer.unref();
  return manager;
}