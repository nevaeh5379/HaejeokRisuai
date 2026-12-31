import { toBoundaryError } from "@risuai/protocol/boundaries/error.ts";
import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import {
  storageVersion,
  trackSettingKeys,
  type StorageDomain,
} from "./storageEvents.svelte";
import { getSqlStorage } from "./sqlStorageFactory";
import type { DBCache } from "./dbCache";

/**
 * @typeParam T - Unwrapped value type returned by `query` (without `Promise<>`), which becomes the type of `data` (`T | undefined`). For example, if `query` returns `Promise<SqlChatListItem[]>`, `T` is `SqlChatListItem[]`. `query`가 반환하는 실제 값의 타입(`Promise<>` 제외)이며, `data`의 타입(`T | undefined`)이 됨. 예를 들어 `query`가 `Promise<SqlChatListItem[]>`를 반환하면 `T`는 `SqlChatListItem[]`.
 */
export type SqlQuerySharedCache<T> = {
  /** Shared read cache instance. 공유 읽기 캐시 인스턴스. */
  store: DBCache<T>;
  /** Builds the cache key for the current query parameters. 현재 조회 매개변수의 캐시 키를 생성함. */
  key: () => string;
  /** Dependency tags invalidated by storage events. 저장소 이벤트로 무효화할 의존 태그. */
  tags: readonly string[] | (() => readonly string[]);
};

export type SqlQueryOptions<T> = {
  /** Async function that fetches the data. 데이터를 조회하는 비동기 함수. */
  query: () => Promise<T>;
  /** Storage domains that trigger a re-run when mutated. 변경 시 쿼리를 다시 실행할 저장소 도메인 목록. */
  domains?: readonly StorageDomain[];
  /**
   * Optional shared cache adapter. When supplied, identical keys share one
   * cached result and one in-flight request across components.
   * 선택적 공유 캐시 어댑터. 지정하면 동일 키의 결과와 진행 중 요청을 컴포넌트 간에 공유함.
   */
  cache?: SqlQuerySharedCache<T>;
};

/**
 * @typeParam T - Unwrapped value type stored in `data` (`T | undefined` before first load). `data`에 담기는 조회 결과 값의 타입(최초 로드 전에는 `T | undefined`).
 */
export type SqlQuery<T> = {
  /** Latest resolved result (`undefined` before the first load). 마지막으로 성공한 결과(최초 로드 전에는 `undefined`). */
  readonly data: T | undefined;
  /** `true` while a fetch is in flight. 조회가 진행 중이면 `true`. */
  readonly loading: boolean;
  /** Last error (`null` after a successful load). 마지막 오류(성공 시 `null`). */
  readonly error: Error | null;
  /** Manually re-runs the query. 쿼리를 수동으로 다시 실행함. */
  readonly refresh: () => void;
};

/**
 * Binds an async SQL read to a Svelte component so the UI stays in sync with DB
 * mutations without keeping a global cache.
 *
 * **When to use:** Inside a Svelte component (during init) that renders DB data
 * (e.g. character profile fields, chat list, lorebook) and should automatically
 * refresh when another component, plugin, or realtime sync updates those tables.
 * It handles `storageVersion` subscription, `loading`/`error` state, and
 * discarding stale async responses on unmount or rapid switching.
 *
 * **When NOT to use:** For one-off reads in event handlers or non-Svelte `.ts`
 * logic (prompt generation, triggers, commands) — call `await sql.*` directly.
 *
 * **Gotcha:** Read reactive values (like `activeSelection.chaId`) synchronously
 * before the first `await` inside `query`, or Svelte will not track them.
 *
 * 전역 캐시 없이 Svelte 컴포넌트의 화면을 DB 변경과 자동 동기화하기 위한
 * 비동기 SQL 조회 바인딩.
 *
 * **사용 시점:** DB 데이터(캐릭터 설정, 채팅 목록, 로어북 등)를 화면에
 * 표시하면서, 다른 컴포넌트·플러그인·실시간 동기화로 DB가 바뀌었을 때 자동으로
 * 다시 그려야 하는 Svelte 컴포넌트 초기화 시점에 사용함. `storageVersion`
 * 구독, `loading`/`error` 상태, 언마운트·빠른 전환 시 오래된 응답 폐기를 대신
 * 처리함.
 *
 * **비권장 시점:** 클릭 핸들러나 일반 `.ts` 로직(프롬프트 생성, 트리거,
 * 커맨드 등)에서 단발성으로 읽을 때는 쓰지 말고 `await sql.*`를 직접 호출함.
 *
 * **주의:** `activeSelection.chaId` 같은 반응형 값은 `query` 안의 첫 `await`
 * 이전에 동기적으로 읽어야 Svelte가 변경을 추적함.
 *
 * @example
 * ```svelte
 * <script lang="ts">
 *   const char = createSqlQuery({
 *     domains: ["character"],
 *     query: async () => {
 *       const chaId = activeSelection.chaId;
 *       if (!chaId) return null;
 *       const sql = await getSqlStorage();
 *       return sql.character.read(chaId, "name", "image");
 *     },
 *   });
 * </script>
 * ```
 *
 * @typeParam T - Unwrapped value type of `data` (the `query` return type without `Promise<>`). For example, `createSqlQuery<SqlChatListItem[]>({ ... })` makes `result.data` have type `SqlChatListItem[] | undefined`. `data`에 담길 실제 값의 타입(`query` 반환 타입에서 `Promise<>`를 뺀 타입). 예를 들어 `createSqlQuery<SqlChatListItem[]>({ ... })`처럼 지정하면 `result.data`의 타입이 `SqlChatListItem[] | undefined`가 됨.
 * @param options - Query function and watched storage domains. 조회 함수와 감시할 저장소 도메인.
 * @returns Reactive handle exposing `data`, `loading`, `error`, and `refresh`. `data`, `loading`, `error`, `refresh`를 제공하는 반응형 핸들.
 */
export function createSqlQuery<T>(options: SqlQueryOptions<T>): SqlQuery<T> {
  const { query, domains = [] } = options;

  let data = $state<T | undefined>(undefined);
  let loading = $state(false);
  let error = $state<Error | null>(null);

  let sequence = 0;
  let generation = 0;
  let manualTrigger = $state(0);

  const run = (capturedGeneration: number): void => {
    const seq = ++sequence;
    loading = true;
    error = null;

    void (async () => {
      try {
        const value = options.cache
          ? await options.cache.store.get(options.cache.key(), {
              tags: typeof options.cache.tags === "function"
                ? options.cache.tags()
                : options.cache.tags,
              load: query,
            })
          : await query();
        if (capturedGeneration !== generation || seq !== sequence) return;
        data = value;
        loading = false;
      } catch (reason) {
        if (capturedGeneration !== generation || seq !== sequence) return;
        error = toBoundaryError(reason);
        loading = false;
      }
    })();
  };

  $effect(() => {
    void manualTrigger;
    for (const domain of domains) {
      void storageVersion[domain];
    }
    const capturedGeneration = generation;
    run(capturedGeneration);
    return () => {
      generation += 1;
    };
  });

  return {
    get data(): T | undefined {
      return data;
    },
    get loading(): boolean {
      return loading;
    },
    get error(): Error | null {
      return error;
    },
    refresh(): void {
      manualTrigger += 1;
    },
  };
}

/**
 * Subscribes a Svelte component to a subset of persisted SQL settings keys.
 * Re-runs automatically only when one of the tracked keys changes, reusing the
 * underlying storage read cache without creating an extra cache layer.
 * Svelte 컴포넌트가 지정된 SQL 설정 키 부분집합을 구독하도록 함.
 * 추적 중인 키가 변경될 때만 자동으로 다시 실행되며, 별도 캐시 계층 없이
 * 하위 저장소 읽기 캐시를 그대로 재사용함.
 *
 * @typeParam K - Setting key union to read. 조회할 설정 키 유니온.
 * @param keys - Setting keys to track and load. 추적하고 불러올 설정 키 목록.
 * @returns Reactive `SqlQuery` handle for the requested settings subset. 요청한 설정 부분집합용 반응형 `SqlQuery` 핸들.
 */
export function createSettingsQuery<const K extends keyof SettingFields>(
  keys: readonly K[],
): SqlQuery<Partial<Pick<SettingFields, K>>> {
  return createSqlQuery({
    query: async () => {
      trackSettingKeys(keys);
      const sql = await getSqlStorage();
      return sql.setting.getMany(keys);
    },
  });
}
