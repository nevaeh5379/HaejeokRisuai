/**
 * Deduplicates concurrent async operations keyed by `K` (singleflight).
 * While a task for a given key is still running, subsequent callers share the
 * same in-flight promise. Calling {@link clear} detaches pending entries so
 * later callers start fresh without stale tasks deleting newer entries.
 *
 * 키 `K` 단위로 동시 비동기 작업을 병합(singleflight)합니다. 특정 키의 작업이
 * 진행 중일 때 뒤이은 호출자는 동일한 진행 중 Promise를 공유합니다.
 * {@link clear}를 호출하면 진행 중 항목이 분리되어, 이후 호출은 새로 시작하고
 * 오래된 작업이 새 항목을 지우지 않습니다.
 */
export class InFlightGroup<K, V> {
  readonly #pending = new Map<K, Promise<V>>();

  /**
   * Returns the existing in-flight promise for `key`, or starts `factory` and
   * tracks it until completion.
   * `key`에 대해 진행 중인 Promise가 있으면 반환하고, 없으면 `factory`를 실행해
   * 완료될 때까지 추적합니다.
   *
   * @param key - Deduplication key. 중복 제거 키입니다.
   * @param factory - Async task factory executed when no task is active for `key`. 해당 키로 진행 중인 작업이 없을 때 실행할 비동기 작업 생성자입니다.
   * @returns Shared in-flight promise. 공유되는 진행 중 Promise입니다.
   */
  run(key: K, factory: () => Promise<V>): Promise<V> {
    const existing = this.#pending.get(key);
    if (existing) return existing;

    const task = factory().finally(() => {
      if (this.#pending.get(key) === task) {
        this.#pending.delete(key);
      }
    });
    this.#pending.set(key, task);
    return task;
  }

  /**
   * Detaches all currently tracked in-flight promises.
   * 현재 추적 중인 모든 진행 중 Promise를 분리합니다.
   */
  clear(): void {
    this.#pending.clear();
  }
}
