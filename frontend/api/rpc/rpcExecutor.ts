import {
  StorageRpcWebSocketDisconnectedError,
  type StorageRpcSocketTransport,
  type StorageRpcWireArg,
} from "../storageRpcWebSocket.ts";
import { HttpRpcSender } from "./httpRpcSender.ts";
import { ReadCoalescer } from "./readCoalescer.ts";
import {
  decodeWirePayload,
  encodeWireArgs,
  normalizeReadArgs,
  READ_RPC_METHODS,
  UNBATCHED_ROOT_METHODS,
} from "./wireProtocol.ts";

/** Outcome of attempting a WebSocket call before falling back to HTTP. */
type SocketCallOutcome =
  | { readonly handled: true; readonly value: unknown }
  | { readonly handled: false };

/** Collaborators injected into the RPC executor. */
export interface RpcExecutorOptions {
  http: HttpRpcSender;
  wsTransport?: StorageRpcSocketTransport;
  coalescer: ReadCoalescer;
  onRevision?: (revision: number) => void;
}

/**
 * Pure storage RPC transport executor: deduplicates concurrent identical
 * in-flight reads, dispatches WebSocket-first with safe HTTP read fallback,
 * and packs HTTP calls into `/api/v1/storage/rpc/batch`.
 * 순수 저장소 RPC 전송 실행기: 동시 진행 중인 동일 읽기를 중복 제거하고,
 * 안전한 HTTP 읽기 폴백과 함께 WebSocket 우선 전송을 수행하며, HTTP 호출을
 * `/api/v1/storage/rpc/batch`로 배치 전송함.
 */
export class RpcExecutor {
  private readonly options: RpcExecutorOptions;

  /**
   * Creates an executor from the injected transport collaborators.
   * 주입된 전송 협업자들로 실행기를 생성함.
   *
   * @param options - Executor collaborators. 실행기 협업자.
   */
  constructor(options: RpcExecutorOptions) {
    this.options = options;
  }

  /**
   * Invokes one storage RPC, deduplicating concurrent in-flight reads and
   * detaching overlapping in-flight reads before mutations.
   * 하나의 저장소 RPC를 호출하며, 동시 진행 중 읽기를 중복 제거하고 변이
   * 전에는 겹치는 진행 중 읽기를 분리함.
   *
   * @param domain - Target storage domain. 대상 저장소 도메인.
   * @param method - Target method name. 대상 메서드 이름.
   * @param args - Raw wire arguments. 원시 와이어 인수.
   * @returns Decoded RPC result. 복원된 RPC 결과.
   */
  async call(
    domain: string,
    method: string,
    args: StorageRpcWireArg[] = [],
  ): Promise<unknown> {
    if (READ_RPC_METHODS.has(method)) {
      return this.read(domain, method, args);
    }
    return this.mutate(domain, method, args);
  }

  private async read(
    domain: string,
    method: string,
    args: StorageRpcWireArg[],
  ): Promise<unknown> {
    const normalizedArgs = normalizeReadArgs(domain, method, args);
    const encodedArgs = encodeWireArgs(normalizedArgs);
    const cacheKey = `${domain}:${method}:${JSON.stringify(encodedArgs)}`;
    const pending = this.options.coalescer.getInFlight(cacheKey);
    if (pending) return pending;
    const task = this.execute(domain, method, args, encodedArgs).finally(() => {
      this.options.coalescer.deleteInFlight(cacheKey, task);
    });
    this.options.coalescer.setInFlight(cacheKey, task);
    return task;
  }

  private async mutate(
    domain: string,
    method: string,
    args: StorageRpcWireArg[],
  ): Promise<unknown> {
    if (domain === "root" && (method === "commit" || method === "replace")) {
      this.options.coalescer.clear();
    } else {
      this.options.coalescer.evictDomain(domain.split(".")[0]);
    }
    return this.execute(domain, method, args);
  }

  private async execute(
    domain: string,
    method: string,
    args: StorageRpcWireArg[],
    preEncodedArgs?: StorageRpcWireArg[],
  ): Promise<unknown> {
    const encodedArgs = preEncodedArgs ?? encodeWireArgs(args);
    const isUnbatchedRoot =
      domain === "root" && UNBATCHED_ROOT_METHODS.has(method);
    if (!isUnbatchedRoot) {
      const viaSocket = await this.attemptSocket(domain, method, encodedArgs);
      if (viaSocket.handled) return viaSocket.value;
    }
    return this.executeOverHttp(domain, method, encodedArgs, isUnbatchedRoot);
  }

  private async attemptSocket(
    domain: string,
    method: string,
    encodedArgs: StorageRpcWireArg[],
  ): Promise<SocketCallOutcome> {
    const wsTransport = this.options.wsTransport;
    if (!wsTransport) return { handled: false };
    wsTransport.ensureConnected();
    if (!wsTransport.isReady()) return { handled: false };
    await this.options.http.flushIfPending();
    try {
      const payload = await wsTransport.call(domain, method, encodedArgs);
      if (
        payload.currentRevision !== undefined &&
        Number.isSafeInteger(payload.currentRevision)
      ) {
        this.options.onRevision?.(payload.currentRevision);
      }
      return { handled: true, value: decodeWirePayload(payload) };
    } catch (error) {
      if (
        error instanceof StorageRpcWebSocketDisconnectedError &&
        READ_RPC_METHODS.has(method)
      ) {
        return { handled: false };
      }
      throw error;
    }
  }

  private executeOverHttp(
    domain: string,
    method: string,
    encodedArgs: StorageRpcWireArg[],
    isUnbatchedRoot: boolean,
  ): Promise<unknown> {
    if (!this.options.http.supportsBatch() || isUnbatchedRoot) {
      return this.singleOverHttp(domain, method, encodedArgs);
    }
    return this.enqueueHttp(domain, method, encodedArgs);
  }

  private async singleOverHttp(
    domain: string,
    method: string,
    encodedArgs: StorageRpcWireArg[],
  ): Promise<unknown> {
    await this.options.http.flushIfPending();
    return this.options.http.sendSingle(domain, method, encodedArgs);
  }

  private enqueueHttp(
    domain: string,
    method: string,
    encodedArgs: StorageRpcWireArg[],
  ): Promise<unknown> {
    return new Promise<unknown>((resolve, reject) => {
      this.options.http.enqueue({
        domain,
        method,
        encodedArgs,
        resolve,
        reject,
      });
    });
  }
}
