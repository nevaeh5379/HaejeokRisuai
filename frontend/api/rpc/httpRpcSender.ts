import type { FetchTransport } from "../transport.ts";
import type { StorageRpcWireArg } from "../storageRpcWebSocket.ts";
import {
  decodeWirePayload,
  readBatchResults,
  readBodyError,
  toWirePayload,
  RPC_BATCH_MAX_SIZE,
  RPC_BATCH_PATH,
  RPC_BATCH_WINDOW_MS,
  RPC_SINGLE_PATH,
  READ_RPC_METHODS,
  type BatchRpcWireItem,
  type PendingHttpBatchItem,
} from "./wireProtocol.ts";

/**
 * Sends storage RPCs over HTTP: a single `POST /api/v1/storage/rpc` call, or
 * queued calls combined into one `POST /api/v1/storage/rpc/batch` request
 * with a bounded flush window, falling back to sequential single calls when
 * the batch endpoint is unavailable (404) or disabled.
 * 저장소 RPC를 HTTP로 전송함: 단일 `POST /api/v1/storage/rpc` 호출,
 * 또는 대기 중인 호출들을 제한된 플러시 창으로 단일
 * `POST /api/v1/storage/rpc/batch` 요청에 결합하며, 배치 엔드포인트를
 * 사용할 수 없거나(404) 비활성화되면 개별 호출로 순차 폴백함.
 */
export class HttpRpcSender {
  private readonly transport: FetchTransport;
  private readonly onRevision?: (revision: number) => void;
  private pendingHttpBatch: PendingHttpBatchItem[] = [];
  private httpBatchTimer: ReturnType<typeof setTimeout> | null = null;
  private httpBatchSupported = true;

  /**
   * Creates a sender backed by the given fetch transport.
   * 지정된 fetch 전송 계층에 기반한 전송기를 생성함.
   *
   * @param transport - HTTP transport function. HTTP 전송 함수.
   * @param onRevision - Optional callback notified with server revisions carried on RPC responses. RPC 응답에 포함된 서버 리비전을 전달받는 선택적 콜백.
   */
  constructor(
    transport: FetchTransport,
    onRevision?: (revision: number) => void,
  ) {
    this.transport = transport;
    this.onRevision = onRevision;
  }

  private recordRevision(revision: number | undefined): void {
    if (revision !== undefined && Number.isSafeInteger(revision)) {
      this.onRevision?.(revision);
    }
  }

  /** True while the batch endpoint has not been disabled by a 404. */
  supportsBatch(): boolean {
    return this.httpBatchSupported;
  }

  /** Number of queued calls awaiting the next batch flush. */
  pendingCount(): number {
    return this.pendingHttpBatch.length;
  }

  /** Flushes the queue when it is non-empty. */
  async flushIfPending(): Promise<void> {
    if (this.pendingHttpBatch.length > 0) {
      await this.flush();
    }
  }

  /**
   * Queues one call; mutations and a full queue flush immediately, otherwise
   * a bounded timer schedules the flush.
   * 호출 하나를 대기시키며, 변이와 가득 찬 큐는 즉시 플러시하고, 그 외에는
   * 제한된 타이머가 플러시를 예약함.
   */
  enqueue(item: PendingHttpBatchItem): void {
    this.pendingHttpBatch.push(item);
    const isMutation = !READ_RPC_METHODS.has(item.method);
    if (isMutation || this.pendingHttpBatch.length >= RPC_BATCH_MAX_SIZE) {
      void this.flush();
    } else {
      this.scheduleTimer();
    }
  }

  /**
   * Flushes all queued HTTP RPC calls in one batch request (or sequentially
   * for a single item), resolving or rejecting every queued caller.
   * 대기 중인 모든 HTTP RPC 호출을 단일 배치 요청으로(단건은 순차적으로)
   * 플러시하며, 대기한 모든 호출자에게 반환 또는 거부함.
   */
  async flush(): Promise<void> {
    this.clearTimer();
    if (this.pendingHttpBatch.length === 0) return;
    const batch = this.pendingHttpBatch;
    this.pendingHttpBatch = [];
    if (batch.length === 1 || !this.httpBatchSupported) {
      await this.settleSequential(batch);
      return;
    }
    await this.settleBatchEndpoint(batch);
  }

  /**
   * Sends a single RPC call over `POST /api/v1/storage/rpc`.
   * 단일 RPC 호출을 `POST /api/v1/storage/rpc`로 전송함.
   *
   * @param domain - Target storage domain. 대상 저장소 도메인.
   * @param method - Target method name. 대상 메서드 이름.
   * @param encodedArgs - Wire-encoded argument array. 와이어 인코딩된 인자 배열.
   * @returns Decoded RPC result. 복원된 RPC 결과.
   */
  async sendSingle(
    domain: string,
    method: string,
    encodedArgs: StorageRpcWireArg[],
  ): Promise<unknown> {
    // Relative path so every transport resolves it: the worker ignores the host
    // and the HTTP transport prefixes its base, which keeps the call same-origin
    // and therefore free of CORS preflighting.
    // 모든 전송 계층이 해석할 수 있도록 상대 경로를 씁니다. 워커는 호스트를 무시하고
    // HTTP 전송 계층은 베이스를 앞에 붙이므로, 호출이 동일 출처로 유지되어 CORS
    // 사전 요청이 발생하지 않음.
    const res = await this.transport(RPC_SINGLE_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ domain, method, args: encodedArgs }),
    });
    const parsed: unknown = await res.json();
    const body = toWirePayload(parsed);
    if (!res.ok) {
      const detail = body.error ?? `status ${res.status}`;
      throw new Error(`Storage RPC failed (${domain}.${method}): ${detail}`);
    }
    this.recordRevision(body.currentRevision);
    return decodeWirePayload(body);
  }

  /** Resolves each queued item with its own single RPC call. */
  private async settleSequential(batch: PendingHttpBatchItem[]): Promise<void> {
    for (const item of batch) {
      try {
        const value = await this.sendSingle(
          item.domain,
          item.method,
          item.encodedArgs,
        );
        item.resolve(value);
      } catch (error) {
        item.reject(error);
      }
    }
  }

  /**
   * Sends the batch request; on 404 it disables batching and degrades to
   * sequential single calls, otherwise it settles every item from the
   * `results` array.
   * 배치 요청을 전송하며, 404 발생 시 배치를 비활성화하고 순차 개별 호출로
   * 격하함. 그 외에는 `results` 배열에서 각 항목을 확정함.
   */
  private async settleBatchEndpoint(
    batch: PendingHttpBatchItem[],
  ): Promise<void> {
    try {
      const res = await this.transport(RPC_BATCH_PATH, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          calls: batch.map((item) => ({
            domain: item.domain,
            method: item.method,
            args: item.encodedArgs,
          })),
        }),
      });
      if (res.status === 404) {
        this.httpBatchSupported = false;
        await this.settleSequential(batch);
        return;
      }
      const parsed: unknown = await res.json();
      const results = readBatchResults(parsed);
      if (!res.ok || results === null) {
        const detail = readBodyError(parsed) ?? `status ${res.status}`;
        this.rejectAll(
          batch,
          new Error(`Storage RPC batch failed: ${detail}`),
        );
        return;
      }
      this.settleResults(batch, results);
    } catch (error) {
      this.rejectAll(batch, error);
    }
  }

  /**
   * Settles each queued item from its batch result: missing or failed items
   * reject, successful items resolve with the decoded payload.
   * 배치 결과에서 각 대기 항목을 확정함: 없거나 실패한 항목은 거부하고,
   * 성공한 항목은 복원된 페이로드로 반환함.
   */
  private settleResults(
    batch: PendingHttpBatchItem[],
    results: readonly BatchRpcWireItem[],
  ): void {
    for (const [index, item] of batch.entries()) {
      const entry = results.at(index);
      if (!entry) {
        item.reject(
          new Error(
            `Storage RPC failed (${item.domain}.${item.method}): missing batch result`,
          ),
        );
        continue;
      }
      if (entry.ok === false) {
        const detail = entry.error ?? "missing batch result";
        item.reject(
          new Error(
            `Storage RPC failed (${item.domain}.${item.method}): ${detail}`,
          ),
        );
        continue;
      }
      this.recordRevision(entry.currentRevision);
      item.resolve(decodeWirePayload(entry));
    }
  }

  /** Rejects every queued item with the same error. */
  private rejectAll(batch: PendingHttpBatchItem[], error: unknown): void {
    for (const item of batch) {
      item.reject(error);
    }
  }

  /** Starts the bounded flush timer when none is running. */
  private scheduleTimer(): void {
    if (this.httpBatchTimer !== null) return;
    this.httpBatchTimer = setTimeout(() => {
      void this.flush();
    }, RPC_BATCH_WINDOW_MS);
  }

  /** Cancels a running flush timer. */
  private clearTimer(): void {
    if (this.httpBatchTimer === null) return;
    clearTimeout(this.httpBatchTimer);
    this.httpBatchTimer = null;
  }
}
