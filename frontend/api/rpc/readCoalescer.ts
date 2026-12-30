import type { StorageRpcResult } from "../../../shared/protocol/src/storageRpc.ts";

/**
 * Tracks in-flight read RPCs so concurrent identical transport requests share
 * a single network round-trip without retaining any post-completion cache.
 * 완료 후 캐시를 보관하지 않고 동시 발생하는 동일한 전송 계층 읽기 RPC가
 * 단일 네트워크 왕복을 공유하도록 진행 중 읽기를 추적함.
 */
export class ReadCoalescer {
  private readonly inFlightReads = new Map<string, Promise<StorageRpcResult>>();

  /**
   * Returns the in-flight read promise for `cacheKey`, if any.
   * `cacheKey`에 대해 진행 중인 읽기 프로미스가 있으면 반환함.
   *
   * @param cacheKey - Transport request key. 전송 요청 키.
   * @returns Active promise or undefined. 진행 중 프로미스 또는 undefined.
   */
  getInFlight(cacheKey: string): Promise<StorageRpcResult> | undefined {
    return this.inFlightReads.get(cacheKey);
  }

  /**
   * Registers an in-flight read promise for `cacheKey`.
   * `cacheKey`에 진행 중 읽기 프로미스를 등록함.
   *
   * @param cacheKey - Transport request key. 전송 요청 키.
   * @param task - Active RPC promise. 진행 중 RPC 프로미스.
   */
  setInFlight(cacheKey: string, task: Promise<StorageRpcResult>): void {
    this.inFlightReads.set(cacheKey, task);
  }

  /**
   * Removes the in-flight entry only when it still matches `task`.
   * 진행 중 항목이 여전히 `task`와 일치할 때만 제거함.
   *
   * @param cacheKey - Transport request key. 전송 요청 키.
   * @param task - Settled RPC promise. 완료된 RPC 프로미스.
   */
  deleteInFlight(cacheKey: string, task: Promise<StorageRpcResult>): void {
    if (this.inFlightReads.get(cacheKey) === task) {
      this.inFlightReads.delete(cacheKey);
    }
  }

  /**
   * Detaches in-flight reads belonging to one root domain so a subsequent read
   * never joins a pre-mutation request.
   * 하나의 루트 도메인에 속한 진행 중 읽기를 분리해 변이 이후 읽기가 이전
   * 요청에 합류하지 않도록 함.
   *
   * @param root - Root domain name. 루트 도메인 이름.
   */
  evictDomain(root: string): void {
    for (const key of this.inFlightReads.keys()) {
      if (key.startsWith(`${root}.`) || key.startsWith(`${root}:`)) {
        this.inFlightReads.delete(key);
      }
    }
  }

  /**
   * Detaches all tracked in-flight reads.
   * 추적 중인 모든 진행 중 읽기를 분리함.
   */
  clear(): void {
    this.inFlightReads.clear();
  }
}
