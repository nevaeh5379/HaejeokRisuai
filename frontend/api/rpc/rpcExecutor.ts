import type {
  StorageRpcCallArgs,
  StorageRpcDomain,
  StorageRpcMethod,
  StorageRpcResult,
} from "../../../shared/protocol/src/storageRpc.ts";
import {
  StorageRpcWebSocketDisconnectedError,
  type StorageRpcSocketTransport,
} from "../storageRpcWebSocket.ts";
import { HttpRpcSender } from "./httpRpcSender.ts";
import { ReadCoalescer } from "./readCoalescer.ts";
import {
  decodeWirePayload,
  serializeWireArgs,
  READ_RPC_METHODS,
  UNBATCHED_ROOT_METHODS,
} from "./wireProtocol.ts";

/** Outcome of attempting a WebSocket call before falling back to HTTP. */
type SocketCallOutcome =
  | { readonly handled: true; readonly value: StorageRpcResult }
  | { readonly handled: false };

/** Collaborators injected into the RPC executor. */
export interface RpcExecutorOptions {
  http: HttpRpcSender;
  wsTransport?: StorageRpcSocketTransport;
  coalescer: ReadCoalescer;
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
   * @param args - Positional method arguments matching `ISqlStorage`. `ISqlStorage`와 일치하는 위치 기반 메서드 인수.
   * @returns Decoded RPC result. 복원된 RPC 결과.
   */
  async call<
    D extends StorageRpcDomain,
    M extends StorageRpcMethod<D>,
  >(
    domain: D,
    method: M,
    ...args: StorageRpcCallArgs<D, M>
  ): Promise<StorageRpcResult> {
    const serializedArgs = serializeWireArgs(args[0] ?? []);
    if (READ_RPC_METHODS.has(method)) {
      return this.read(domain, method, serializedArgs);
    }
    return this.mutate(domain, method, serializedArgs);
  }

  private async read(
    domain: StorageRpcDomain,
    method: string,
    serializedArgs: string,
  ): Promise<StorageRpcResult> {
    const cacheKey = `${domain}:${method}:${serializedArgs}`;
    const pending = this.options.coalescer.getInFlight(cacheKey);
    if (pending) return pending;
    const task = this.execute(domain, method, serializedArgs).finally(() => {
      this.options.coalescer.deleteInFlight(cacheKey, task);
    });
    this.options.coalescer.setInFlight(cacheKey, task);
    return task;
  }

  private async mutate(
    domain: StorageRpcDomain,
    method: string,
    serializedArgs: string,
  ): Promise<StorageRpcResult> {
    if (domain === "root" && (method === "commit" || method === "replace")) {
      this.options.coalescer.clear();
    } else {
      this.options.coalescer.evictDomain(domain.split(".")[0]);
    }
    return this.execute(domain, method, serializedArgs);
  }

  private async execute(
    domain: StorageRpcDomain,
    method: string,
    serializedArgs: string,
  ): Promise<StorageRpcResult> {
    const isUnbatchedRoot =
      domain === "root" && UNBATCHED_ROOT_METHODS.has(method);
    if (!isUnbatchedRoot) {
      const viaSocket = await this.attemptSocket(
        domain,
        method,
        serializedArgs,
      );
      if (viaSocket.handled) return viaSocket.value;
    }
    return this.executeOverHttp(
      domain,
      method,
      serializedArgs,
      isUnbatchedRoot,
    );
  }

  private async attemptSocket(
    domain: StorageRpcDomain,
    method: string,
    serializedArgs: string,
  ): Promise<SocketCallOutcome> {
    const wsTransport = this.options.wsTransport;
    if (!wsTransport) return { handled: false };
    wsTransport.ensureConnected();
    if (!wsTransport.isReady()) return { handled: false };
    await this.options.http.flushIfPending();
    try {
      const payload = await wsTransport.call(domain, method, serializedArgs);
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
    domain: StorageRpcDomain,
    method: string,
    serializedArgs: string,
    isUnbatchedRoot: boolean,
  ): Promise<StorageRpcResult> {
    if (!this.options.http.supportsBatch() || isUnbatchedRoot) {
      return this.singleOverHttp(domain, method, serializedArgs);
    }
    return this.enqueueHttp(domain, method, serializedArgs);
  }

  private async singleOverHttp(
    domain: StorageRpcDomain,
    method: string,
    serializedArgs: string,
  ): Promise<StorageRpcResult> {
    await this.options.http.flushIfPending();
    return this.options.http.sendSingle(domain, method, serializedArgs);
  }

  private enqueueHttp(
    domain: StorageRpcDomain,
    method: string,
    serializedArgs: string,
  ): Promise<StorageRpcResult> {
    return new Promise<StorageRpcResult>((resolve, reject) => {
      this.options.http.enqueue({
        domain,
        method,
        serializedArgs,
        resolve,
        reject,
      });
    });
  }
}
