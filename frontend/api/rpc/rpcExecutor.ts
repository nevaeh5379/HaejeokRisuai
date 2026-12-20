import {
  StorageRpcWebSocketDisconnectedError,
  type StorageRpcSocketTransport,
  type StorageRpcWireArg,
} from "../storageRpcWebSocket.ts";
import { HttpRpcSender } from "./httpRpcSender.ts";
import { ReadCoalescer } from "./readCoalescer.ts";
import type { RecordFieldBatchReader } from "./recordFieldReader.ts";
import { projectWireValue } from "./wireProjection.ts";
import {
  classifyMutation,
  decodeWirePayload,
  encodeWireArgs,
  normalizeReadArgs,
  READ_RPC_METHODS,
  UNBATCHED_ROOT_METHODS,
  type MutationRecordScope,
  type MutationScope,
} from "./wireProtocol.ts";

/** Sentinel returned when a WebSocket call must fall through to HTTP. */
const SOCKET_FALLTHROUGH = Symbol("storage-rpc-socket-fallthrough");

/** Collaborators injected into the RPC executor. */
export interface RpcExecutorOptions {
  http: HttpRpcSender;
  wsTransport?: StorageRpcSocketTransport;
  coalescer: ReadCoalescer;
  recordReader: RecordFieldBatchReader;
  invalidateReadCache: (domain?: string, changedKey?: string) => void;
  evictDomainReadsOnly: (root: string) => void;
}

/**
 * Executes storage RPCs: mutation cache invalidation, read coalescing with
 * in-flight deduplication, WebSocket-first dispatch with safe read fallback,
 * and HTTP batch/single routing — all over the unified
 * `/api/v1/storage/rpc` wire contract.
 * 저장소 RPC를 실행합니다: 변이 캐시 무효화, 진행 중 중복 제거를 포함한 읽기
 * 병합, 안전한 읽기 폴백을 동반한 WebSocket 우선 전송, 그리고 통합된
 * `/api/v1/storage/rpc` 와이어 계약 위의 HTTP 배치/단일 라우팅.
 */
export class RpcExecutor {
  private readonly options: RpcExecutorOptions;

  /**
   * Creates an executor from the injected collaborators.
   * 주입된 협업자들로 실행기를 생성합니다.
   *
   * @param options - Executor collaborators. 실행기 협업자입니다.
   */
  constructor(options: RpcExecutorOptions) {
    this.options = options;
  }

  /**
   * Invokes one storage RPC, applying cache invalidation for mutations and
   * coalescing for reads.
   * 하나의 저장소 RPC를 호출하며, 변이에 대해서는 캐시 무효화를, 읽기에
   * 대해서는 병합을 적용합니다.
   *
   * @param domain - Target storage domain. 대상 저장소 도메인입니다.
   * @param method - Target method name. 대상 메서드 이름입니다.
   * @param args - Raw wire arguments. 원시 와이어 인수입니다.
   * @returns Decoded RPC result projected to `T`. `T`로 투영된 복원된 RPC 결과입니다.
   */
  async call<T>(
    domain: string,
    method: string,
    args: StorageRpcWireArg[] = [],
  ): Promise<T> {
    if (READ_RPC_METHODS.has(method)) {
      return this.read<T>(domain, method, args);
    }
    return this.mutate<T>(domain, method, args);
  }

  /**
   * Coalesces a read by cache key: fresh cache hits return immediately,
   * overlapping in-flight reads share one task, and completed reads are
   * remembered in the bounded TTL cache.
   * 캐시 키로 읽기를 병합합니다: 최신 캐시 적중은 즉시 반환하고,
   * 중복된 진행 중 읽기는 하나의 작업을 공유하며, 완료된 읽기는 상한이 있는
   * TTL 캐시에 기억합니다.
   */
  private async read<T>(
    domain: string,
    method: string,
    args: StorageRpcWireArg[],
  ): Promise<T> {
    const normalizedArgs = normalizeReadArgs(domain, method, args);
    const encodedArgs = encodeWireArgs(normalizedArgs);
    const cacheKey = `${domain}:${method}:${JSON.stringify(encodedArgs)}`;
    const cached = this.options.coalescer.takeFresh(domain, cacheKey);
    if (cached) return projectWireValue<T>(cached.value);
    const pending = this.options.coalescer.getInFlight(cacheKey);
    if (pending) {
      return pending.then((value) => projectWireValue<T>(value));
    }
    const task = this.execute<T>(domain, method, args, encodedArgs)
      .then((result) => {
        this.options.coalescer.remember(domain, cacheKey, result);
        return result;
      })
      .finally(() => {
        this.options.coalescer.deleteInFlight(cacheKey, task);
      });
    this.options.coalescer.setInFlight(cacheKey, task);
    return task;
  }

  /**
   * Applies the mutation's cache invalidation scope and executes the RPC.
   * 변이의 캐시 무효화 범위를 적용한 뒤 RPC를 실행합니다.
   */
  private async mutate<T>(
    domain: string,
    method: string,
    args: StorageRpcWireArg[],
  ): Promise<T> {
    const scope = classifyMutation(domain, method, args);
    if (scope.kind === "record") {
      return this.mutateRecord<T>(scope, domain, method, args);
    }
    this.applyInvalidation(scope);
    return this.execute<T>(domain, method, args);
  }

  /**
   * Evicts the record domain's reads, drops the patched fields from the
   * record cache, and writes the resolved patch through after the RPC.
   * 레코드 도메인의 읽기를 제거하고, 레코드 캐시에서 패치된 필드를 지운 뒤,
   * RPC 성공 후 확인된 패치를 write-through 합니다.
   */
  private async mutateRecord<T>(
    scope: MutationRecordScope,
    domain: string,
    method: string,
    args: StorageRpcWireArg[],
  ): Promise<T> {
    this.options.evictDomainReadsOnly(scope.root);
    const cacheKey = `${domain}:${scope.id}`;
    this.options.recordReader.removeFields(cacheKey, Object.keys(scope.patch));
    const result = await this.execute<T>(domain, method, args);
    this.options.recordReader.applyPatch(cacheKey, scope.patch);
    return result;
  }

  /** Applies the non-record invalidation scopes. */
  private applyInvalidation(scope: MutationScope): void {
    if (scope.kind === "all") {
      this.options.invalidateReadCache();
      return;
    }
    if (scope.kind === "setting") {
      this.options.invalidateReadCache("setting", scope.key);
      return;
    }
    if (scope.kind === "domain") {
      this.options.invalidateReadCache(scope.root);
    }
  }

  /**
   * Routes one encoded RPC: WebSocket first (with HTTP fallback for safe
   * reads), then HTTP batch/single.
   * 인코딩된 RPC 하나를 라우팅합니다: 먼저 WebSocket(안전한 읽기에 대한 HTTP
   * 폴백 포함), 그 다음 HTTP 배치/단일.
   */
  private async execute<T>(
    domain: string,
    method: string,
    args: StorageRpcWireArg[],
    preEncodedArgs?: StorageRpcWireArg[],
  ): Promise<T> {
    const encodedArgs = preEncodedArgs ?? encodeWireArgs(args);
    const isUnbatchedRoot =
      domain === "root" && UNBATCHED_ROOT_METHODS.has(method);
    if (!isUnbatchedRoot) {
      const viaSocket = await this.attemptSocket<T>(domain, method, encodedArgs);
      if (viaSocket !== SOCKET_FALLTHROUGH) return viaSocket;
    }
    return this.executeOverHttp<T>(domain, method, encodedArgs, isUnbatchedRoot);
  }

  /**
   * Tries the WebSocket transport; returns the fallthrough sentinel when the
   * socket is unavailable or a safe read was interrupted by a disconnect.
   * WebSocket 전송을 시도하며, 소켓을 사용할 수 없거나 안전한 읽기가
   * 연결 끊김으로 중단된 경우 폴백 센티넬을 반환합니다.
   */
  private async attemptSocket<T>(
    domain: string,
    method: string,
    encodedArgs: StorageRpcWireArg[],
  ): Promise<T | typeof SOCKET_FALLTHROUGH> {
    const wsTransport = this.options.wsTransport;
    if (!wsTransport) return SOCKET_FALLTHROUGH;
    wsTransport.ensureConnected();
    if (!wsTransport.isReady()) return SOCKET_FALLTHROUGH;
    await this.options.http.flushIfPending();
    try {
      const payload = await wsTransport.call(domain, method, encodedArgs);
      return projectWireValue<T>(decodeWirePayload(payload));
    } catch (error) {
      // Safe read fallback to HTTP when the WebSocket disconnects mid-flight.
      // WebSocket이 전송 중 끊겼을 때 읽기 요청은 HTTP로 안전하게 폴백합니다.
      if (
        error instanceof StorageRpcWebSocketDisconnectedError &&
        READ_RPC_METHODS.has(method)
      ) {
        return SOCKET_FALLTHROUGH;
      }
      throw error;
    }
  }

  /** Routes an encoded RPC to the HTTP single or batch path. */
  private executeOverHttp<T>(
    domain: string,
    method: string,
    encodedArgs: StorageRpcWireArg[],
    isUnbatchedRoot: boolean,
  ): Promise<T> {
    if (!this.options.http.supportsBatch() || isUnbatchedRoot) {
      return this.singleOverHttp<T>(domain, method, encodedArgs);
    }
    return this.enqueueHttp<T>(domain, method, encodedArgs);
  }

  /** Flushes the queue, then sends one single HTTP RPC. */
  private async singleOverHttp<T>(
    domain: string,
    method: string,
    encodedArgs: StorageRpcWireArg[],
  ): Promise<T> {
    await this.options.http.flushIfPending();
    return this.options.http.sendSingle<T>(domain, method, encodedArgs);
  }

  /** Queues one HTTP RPC, projecting its decoded result onto `T`. */
  private enqueueHttp<T>(
    domain: string,
    method: string,
    encodedArgs: StorageRpcWireArg[],
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.options.http.enqueue({
        domain,
        method,
        encodedArgs,
        resolve: (value: unknown) => resolve(projectWireValue<T>(value)),
        reject,
      });
    });
  }
}
