import { getNodeServerProxyAuth } from "../storage/files/nodeStorage";
import { getNodeClientSessionId } from "./nodeClientSession";
import { parseJsonObject } from "@risuai/protocol/jsonValue.ts";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";
import type {
  CreateModelJobRequest,
  DurableModelJobRecord,
} from "../../../shared/protocol/modelJobs.ts";

export interface DurableGenerationContext {
  realChatId: string;
  generationId: string;
  model?: string;
  speakerId?: string;
}

const contexts = new Map<string, DurableGenerationContext>();
const ownedJobIds = new Set<string>();
const creatingGenerationIds = new Set<string>();
const detachedJobIds = new Set<string>();

export function isDurableModelJobLocallyManaged(
  job: Pick<DurableModelJobRecord, "id" | "generationId">,
): boolean {
  return (
    ownedJobIds.has(job.id) ||
    (!!job.generationId && creatingGenerationIds.has(job.generationId))
  );
}

export function shouldRecoverDurableModelJob(
  job: Pick<DurableModelJobRecord, "id" | "generationId" | "sourceClientId">,
): boolean {
  if (isDurableModelJobLocallyManaged(job)) return false;
  return (
    job.sourceClientId !== getNodeClientSessionId() ||
    detachedJobIds.has(job.id)
  );
}

export function clearDurableModelJobDetached(jobId: string): void {
  detachedJobIds.delete(jobId);
}

export function registerDurableGenerationContext(
  context: DurableGenerationContext,
): void {
  if (!context.generationId || !context.realChatId) return;
  contexts.set(context.generationId, context);
}

export function unregisterDurableGenerationContext(generationId: string): void {
  contexts.delete(generationId);
}

export function getDurableGenerationContext(
  generationId?: string,
): DurableGenerationContext | null {
  if (!generationId) return null;
  return contexts.get(generationId) ?? null;
}

export class DurableModelJobBusyError extends Error {
  constructor() {
    super("A server-side generation is already running for this chat.");
    this.name = "DurableModelJobBusyError";
  }
}

export class DurableModelJobUnavailableError extends Error {
  constructor(message = "Server-side model jobs are unavailable.") {
    super(message);
    this.name = "DurableModelJobUnavailableError";
  }
}

function inferProtocol(interceptor?: string): string {
  const value = interceptor?.toLowerCase() ?? "";
  if (value.includes("anthropic")) return "anthropic";
  if (value.includes("gemini") || value.includes("google")) return "gemini";
  if (value.includes("response_api") || value.includes("responses")) {
    return "openai-responses";
  }

  return "openai";
}

/**
 * Parses a request body as a JSON object, returning null when parsing fails or
 * the value is not an object.
 * 요청 본문을 JSON 객체로 파싱하며, 파싱에 실패하거나 객체가 아니면 null을 반환합니다.
 */
function parseJsonObjectSafe(body: string): ReturnType<typeof parseJsonObject> {
  try {
    const parsed: unknown = JSON.parse(body);
    return parseJsonObject(parsed);
  } catch {
    return null;
  }
}

function isStreamingRequest(
  interceptor: string | undefined,
  body: string,
): boolean {
  if (interceptor?.toLowerCase().includes("stream")) return true;
  const parsed = parseJsonObjectSafe(body);
  if (parsed === null) return false;
  return objectProperty(parsed, "stream") === true;
}

function isRecoverableRequest(body: string): boolean {
  const parsed = parseJsonObjectSafe(body);
  if (parsed === null) return true;
  const tools = objectProperty(parsed, "tools");
  return !(Array.isArray(tools) && tools.length > 0);
}

async function authHeaders(): Promise<Record<string, string>> {
  return {
    "risu-auth": await getNodeServerProxyAuth(),
    "x-risu-client-id": getNodeClientSessionId(),
  };
}

const MAX_REATTACH_ATTEMPTS = 5;
const MAX_NO_PROGRESS_REATTACHES = 3;

export interface DurableModelJobFetchArgs {
  body: string;
  headers?: Record<string, string>;
  method?: string;
  signal?: AbortSignal;
  requestTimeoutMs?: number;
  generationId: string;
  interceptor?: string;
}

function abortError(): DOMException {
  return new DOMException("The operation was aborted.", "AbortError");
}

/**
 * Resolves after `ms` milliseconds, or rejects early with an AbortError when
 * the given signal aborts first.
 * `ms` 밀리초 후에 resolved 되며, 지정된 signal이 먼저 abort 되면 AbortError로 reject 됩니다.
 */
function sleepAbortable(
  signal: AbortSignal | undefined,
  ms: number,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(abortError());
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function postModelJobCreation(
  url: string,
  arg: DurableModelJobFetchArgs,
  context: DurableGenerationContext,
): Promise<Response> {
  try {
    return await fetch("/api/model-jobs", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(await authHeaders()),
      },
      body: JSON.stringify({
        targetUrl: url,
        method: arg.method ?? "POST",
        headers: arg.headers ?? {},
        body: arg.body,
        chatId: context.realChatId,
        generationId: context.generationId,
        protocol: inferProtocol(arg.interceptor),
        model: context.model,
        speakerId: context.speakerId,
        streaming: isStreamingRequest(arg.interceptor, arg.body),
        recoverable: isRecoverableRequest(arg.body),
        timeoutMs: arg.requestTimeoutMs,
      } satisfies CreateModelJobRequest),
      signal: arg.signal,
    });
  } catch (error) {
    if (arg.signal?.aborted) throw error;
    // The POST may already have reached the server. Falling back to a direct
    // provider request here could double-generate, so ambiguous network errors
    // are terminal rather than "server job unsupported".
    throw new Error(
      `Model job creation connection failed: ${String(error)}`,
      { cause: error },
    );
  }
}

function assertJobCreationSucceeded(created: Response): void {
  if (created.status === 409) throw new DurableModelJobBusyError();
  if (created.status === 404 || created.status === 405) {
    throw new DurableModelJobUnavailableError(
      `Model job API is unavailable (HTTP ${created.status})`,
    );
  }
  if (!created.ok) {
    throw new Error(`Model job creation failed with HTTP ${created.status}`);
  }
}

/**
 * Extracts the created job id from a successful creation response, throwing
 * when the response carries no job id.
 * 성공한 생성 응답에서 생성된 job id를 추출하며, job id가 없으면 예외를 발생시킵니다.
 */
async function parseCreatedJobId(created: Response): Promise<string> {
  const parsed: unknown = await created.json();
  const obj = parseJsonObject(parsed);
  const jobId = obj === null ? undefined : objectProperty(obj, "jobId");
  if (typeof jobId !== "string" || !jobId) {
    throw new Error("Model job creation returned no job id.");
  }
  return jobId;
}

/** Minimal job snapshot used to decide how the durable stream should end. */
interface JobSnapshot {
  status: string;
  error: string | null;
}

/**
 * Parses a job record payload into a minimal status/error snapshot, returning
 * null when the payload is not a usable object.
 * job 레코드 페이로드를 최소한의 status/error 스냅샷으로 파싱하며, 사용 가능한 객체가 아니면
 * null을 반환합니다.
 */
function parseJobSnapshot(value: unknown): JobSnapshot | null {
  const obj = parseJsonObject(value);
  if (obj === null) return null;
  const status = objectProperty(obj, "status");
  const error = objectProperty(obj, "error");
  if (typeof status !== "string") return null;
  return { status, error: typeof error === "string" ? error : null };
}

/**
 * Owns one durable model job stream: attaches to the upstream stream, pumps
 * chunks into a ReadableStream, and reattaches after transient disconnects.
 * 하나의 durable 모델 job 스트림을 관리합니다: 업스트림 스트림에 연결하고, ReadableStream에
 * 청크를 전달하며, 일시적인 연결 끊김 후 다시 연결합니다.
 */
class DurableJobStreamPump {
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private deliveredBytes = 0;
  private skipBytes = 0;
  private progressedSinceAttach = true;
  private noProgressReattaches = 0;

  constructor(
    private readonly arg: DurableModelJobFetchArgs,
    private readonly jobId: string,
  ) {
    arg.signal?.addEventListener("abort", this.abortWithAuth, { once: true });
  }

  private readonly abortWithAuth = () => {
    void (async () => {
      await fetch(`/api/model-jobs/${encodeURIComponent(this.jobId)}`, {
        method: "DELETE",
        headers: await authHeaders(),
      });
    })().catch(() => {});
  };

  private releaseOwnership(detached = false): void {
    ownedJobIds.delete(this.jobId);
    if (detached) detachedJobIds.add(this.jobId);
    else detachedJobIds.delete(this.jobId);
  }

  private detachAndRelease(detached = false): void {
    this.detachAbort();
    this.releaseOwnership(detached);
  }

  private detachAbort(): void {
    this.arg.signal?.removeEventListener("abort", this.abortWithAuth);
  }

  private claimJob(): void {
    void (async () => {
      await fetch(`/api/model-jobs/${encodeURIComponent(this.jobId)}/claim`, {
        method: "POST",
        headers: await authHeaders(),
      });
    })().catch(() => {});
  }

  private async getJob(): Promise<JobSnapshot | null> {
    try {
      const response = await fetch(
        `/api/model-jobs/${encodeURIComponent(this.jobId)}`,
        {
          headers: await authHeaders(),
        },
      );
      if (!response.ok) return null;
      const parsed: unknown = await response.json();
      return parseJobSnapshot(parsed);
    } catch {
      return null;
    }
  }

  /**
   * Attaches to the job stream, retrying with exponential backoff. Throws when
   * every attempt fails or the signal aborts mid-attach.
   * job 스트림에 연결하며 지수 백오프로 재시도합니다. 모든 시도가 실패하거나 연결 중 signal이
   * abort 되면 예외를 발생시킵니다.
   */
  private async attachStream(): Promise<Response> {
    let lastAttachError: unknown = null;
    let attachAborted = false;
    for (let attempt = 0; attempt < MAX_REATTACH_ATTEMPTS; attempt++) {
      try {
        if (attempt > 0) {
          await sleepAbortable(this.arg.signal, 500 * 2 ** (attempt - 1));
        }
        return await fetch(
          `/api/model-jobs/${encodeURIComponent(this.jobId)}/stream`,
          {
            headers: await authHeaders(),
            signal: this.arg.signal,
          },
        );
      } catch (error) {
        lastAttachError = error;
        if (this.arg.signal?.aborted) {
          attachAborted = true;
          break;
        }
      }
    }
    this.detachAndRelease(!attachAborted);
    if (attachAborted) throw lastAttachError;
    throw new Error(
      "The model job is still running, but its result stream disconnected.",
    );
  }

  /**
   * Reattaches to the job stream after a disconnect, respecting the
   * no-progress reattach budget. Returns true when a new reader is installed.
   * 연결 끊김 후 job 스트림에 다시 연결하며, 진행 없음 재연결 예산을 준수합니다. 새 reader가
   * 설치되면 true를 반환합니다.
   */
  private async reattach(): Promise<boolean> {
    if (this.progressedSinceAttach) this.noProgressReattaches = 0;
    else if (++this.noProgressReattaches >= MAX_NO_PROGRESS_REATTACHES) {
      return false;
    }

    for (let attempt = 0; attempt < MAX_REATTACH_ATTEMPTS; attempt++) {
      try {
        await sleepAbortable(this.arg.signal, 500 * 2 ** attempt);
        const response = await fetch(
          `/api/model-jobs/${encodeURIComponent(this.jobId)}/stream`,
          { headers: await authHeaders(), signal: this.arg.signal },
        );
        if (response.status === 404) return false;
        if (!response.ok || !response.body) continue;
        this.reader = response.body.getReader();
        this.skipBytes = this.deliveredBytes;
        this.progressedSinceAttach = false;
        return true;
      } catch {
        if (this.arg.signal?.aborted) return false;
      }
    }

    return false;
  }

  /**
   * Consumes one chunk, skipping already-delivered bytes after a reattach.
   * Returns true when the chunk was enqueued, false when it was fully skipped.
   * 하나의 청크를 소비하며, 재연결 후 이미 전달된 바이트를 건너뜁니다. 청크가 enqueue 되면
   * true, 완전히 건너뛰면 false를 반환합니다.
   */
  private consumeChunk(
    controller: ReadableStreamDefaultController<Uint8Array>,
    chunk: Uint8Array,
  ): boolean {
    let value = chunk;
    if (this.skipBytes > 0) {
      if (value.length <= this.skipBytes) {
        this.skipBytes -= value.length;
        return false;
      }
      value = value.subarray(this.skipBytes);
      this.skipBytes = 0;
    }
    this.deliveredBytes += value.length;
    this.progressedSinceAttach = true;
    controller.enqueue(value);
    return true;
  }

  /**
   * Handles a read failure: aborts, reattaches, or gives up with an error.
   * Returns true when a reattach succeeded and reading should continue.
   * 읽기 실패를 처리합니다: abort 하거나, 다시 연결하거나, 예외와 함께 포기합니다. 재연결에
   * 성공해 읽기를 이어가야 하면 true를 반환합니다.
   */
  private async handleReadFailure(error: unknown): Promise<boolean> {
    if (this.arg.signal?.aborted) {
      this.detachAndRelease();
      throw error;
    }
    if (await this.reattach()) return true;
    this.detachAndRelease(true);
    throw new Error(
      "The server is still generating, but the result stream could not be reattached.",
      { cause: error },
    );
  }

  /**
   * Reattaches after a non-terminal job status, or gives up with a stream
   * error. Returns true when a reattach succeeded and reading should continue.
   * 종료 상태가 아닌 job 상태 이후에 다시 연결하거나, 스트림 예외와 함께 포기합니다. 재연결에
   * 성공해 읽기를 이어가야 하면 true를 반환합니다.
   */
  private async reattachOrGiveUp(
    controller: ReadableStreamDefaultController<Uint8Array>,
  ): Promise<boolean> {
    if (await this.reattach()) return true;
    this.detachAndRelease(true);
    if (this.arg.signal?.aborted) throw abortError();
    controller.error(
      new Error(
        "The server is still generating, but the result stream could not be reattached.",
      ),
    );
    return false;
  }

  /**
   * Handles a completed upstream stream by inspecting the job status. Returns
   * true when a reattach succeeded and reading should continue.
   * 완료된 업스트림 스트림을 job 상태로 조사하며 처리합니다. 재연결에 성공해 읽기를 이어가야
   * 하면 true를 반환합니다.
   */
  private async handleStreamEnd(
    controller: ReadableStreamDefaultController<Uint8Array>,
  ): Promise<boolean> {
    if (this.arg.signal?.aborted) {
      this.detachAndRelease();
      throw abortError();
    }
    const job = await this.getJob();
    if (job === null) return this.reattachOrGiveUp(controller);
    if (job.status === "done") {
      this.detachAndRelease();
      controller.close();
      this.claimJob();
      return false;
    }
    if (job.status === "failed" || job.status === "aborted") {
      this.detachAndRelease();
      if (job.status === "failed") this.claimJob();
      controller.error(new Error(job.error ?? `Model job ${job.status}.`));
      return false;
    }
    return this.reattachOrGiveUp(controller);
  }

  /**
   * Performs one pull step, returning true when the loop should continue
   * (after a successful reattach) and false when the stream step is finished.
   * 한 번의 pull 단계를 수행하며, 루프를 이어가야 하면 true(재연결 성공 후), 단계를 마쳤으면
   * false를 반환합니다.
   */
  private async pullStep(
    controller: ReadableStreamDefaultController<Uint8Array>,
  ): Promise<boolean> {
    const reader = this.reader;
    if (!reader) {
      controller.error(new Error("Model job stream reader is unavailable."));
      return false;
    }
    let read: ReadableStreamReadResult<Uint8Array>;
    try {
      read = await reader.read();
    } catch (error) {
      return await this.handleReadFailure(error);
    }
    if (read.done) return await this.handleStreamEnd(controller);
    return !this.consumeChunk(controller, read.value);
  }

  /**
   * Pulls one step from the installed reader, looping across reattaches.
   * 설치된 reader에서 한 단계씩 읽으며 재연결을 넘어 반복합니다.
   */
  private async pull(
    controller: ReadableStreamDefaultController<Uint8Array>,
  ): Promise<void> {
    for (;;) {
      if (!(await this.pullStep(controller))) return;
    }
  }

  /**
   * Attaches to the upstream stream and builds the Response returned to the
   * caller, including the upstream status and content type.
   * 업스트림 스트림에 연결하고 호출자에게 반환할 Response를 생성하며 업스트림 상태와
   * content type을 포함합니다.
   */
  async run(): Promise<Response> {
    const streamResponse = await this.attachStream();
    const upstreamStatus = Number(
      streamResponse.headers.get("x-model-job-upstream-status"),
    );
    if (
      !streamResponse.ok ||
      !streamResponse.body ||
      !Number.isFinite(upstreamStatus)
    ) {
      this.detachAndRelease(true);
      throw new TypeError("Model job upstream connection failed.");
    }
    this.reader = streamResponse.body.getReader();
    const body = new ReadableStream<Uint8Array>({
      pull: (controller) => this.pull(controller),
      cancel: (reason) => {
        this.detachAndRelease();
        const reader = this.reader;
        if (!reader) return Promise.resolve();
        return reader.cancel(reason);
      },
    });
    return new Response(body, {
      status: upstreamStatus,
      headers: {
        "content-type":
          streamResponse.headers.get("content-type") ??
          "application/octet-stream",
        "x-model-job-id": this.jobId,
      },
    });
  }
}

export async function fetchViaDurableModelJob(
  url: string,
  arg: DurableModelJobFetchArgs,
): Promise<Response> {
  const context = getDurableGenerationContext(arg.generationId);
  if (!context) {
    throw new DurableModelJobUnavailableError(
      "No durable generation context is registered.",
    );
  }

  creatingGenerationIds.add(arg.generationId);
  let jobId: string;
  try {
    const created = await postModelJobCreation(url, arg, context);
    assertJobCreationSucceeded(created);
    jobId = await parseCreatedJobId(created);
    ownedJobIds.add(jobId);
  } finally {
    creatingGenerationIds.delete(arg.generationId);
  }

  const pump = new DurableJobStreamPump(arg, jobId);
  return pump.run();
}
