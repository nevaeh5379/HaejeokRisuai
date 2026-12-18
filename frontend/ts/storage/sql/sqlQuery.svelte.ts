import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import { getSqlStorage } from "./sqlStorageFactory";
import {
  settingKeyVersions,
  settingResetVersion,
  storageVersion,
  type StorageDomain,
} from "./storageEvents.svelte";

/**
 * @typeParam T - Unwrapped value type returned by `query` (without `Promise<>`), which becomes the type of `data` (`T | undefined`). For example, if `query` returns `Promise<SqlChatListItem[]>`, `T` is `SqlChatListItem[]`. `query`가 반환하는 실제 값의 타입(`Promise<>` 제외)이며, `data`의 타입(`T | undefined`)이 됩니다. 예를 들어 `query`가 `Promise<SqlChatListItem[]>`를 반환하면 `T`는 `SqlChatListItem[]`입니다.
 */
export type SqlQueryOptions<T> = {
  /** Async function that fetches the data. 데이터를 조회하는 비동기 함수입니다. */
  query: () => Promise<T>;
  /** Storage domains that trigger a re-run when mutated. 변경 시 쿼리를 다시 실행할 저장소 도메인 목록입니다. */
  domains?: readonly StorageDomain[];
  /** Specific root setting keys that trigger a re-run when mutated. 변경 시 쿼리를 다시 실행할 루트 설정 키 목록입니다. */
  settingKeys?: readonly (keyof SettingFields)[];
};

/**
 * @typeParam T - Unwrapped value type stored in `data` (`T | undefined` before first load). `data`에 담기는 조회 결과 값의 타입입니다(최초 로드 전에는 `T | undefined`).
 */
export type SqlQuery<T> = {
  /** Latest resolved result (`undefined` before the first load). 마지막으로 성공한 결과(최초 로드 전에는 `undefined`)입니다. */
  readonly data: T | undefined;
  /** `true` while a fetch is in flight. 조회가 진행 중이면 `true`입니다. */
  readonly loading: boolean;
  /** Last error (`null` after a successful load). 마지막 오류(성공 시 `null`)입니다. */
  readonly error: Error | null;
  /** Manually re-runs the query. 쿼리를 수동으로 다시 실행합니다. */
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
 * 비동기 SQL 조회 바인딩입니다.
 *
 * **언제 사용하나요:** DB 데이터(캐릭터 설정, 채팅 목록, 로어북 등)를 화면에
 * 표시하면서, 다른 컴포넌트·플러그인·실시간 동기화로 DB가 바뀌었을 때 자동으로
 * 다시 그려야 하는 Svelte 컴포넌트 초기화 시점에 사용합니다. `storageVersion`
 * 구독, `loading`/`error` 상태, 언마운트·빠른 전환 시 오래된 응답 폐기를 대신
 * 처리합니다.
 *
 * **언제 쓰지 않나요:** 클릭 핸들러나 일반 `.ts` 로직(프롬프트 생성, 트리거,
 * 커맨드 등)에서 단발성으로 읽을 때는 쓰지 말고 `await sql.*`를 직접 호출합니다.
 *
 * **주의:** `activeSelection.chaId` 같은 반응형 값은 `query` 안의 첫 `await`
 * 이전에 동기적으로 읽어야 Svelte가 변경을 추적합니다.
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
 * @typeParam T - Unwrapped value type of `data` (the `query` return type without `Promise<>`). For example, `createSqlQuery<SqlChatListItem[]>({ ... })` makes `result.data` have type `SqlChatListItem[] | undefined`. `data`에 담길 실제 값의 타입(`query` 반환 타입에서 `Promise<>`를 뺀 타입)입니다. 예를 들어 `createSqlQuery<SqlChatListItem[]>({ ... })`처럼 지정하면 `result.data`의 타입이 `SqlChatListItem[] | undefined`가 됩니다.
 * @param options - Query function and watched storage domains. 조회 함수와 감시할 저장소 도메인입니다.
 * @returns Reactive handle exposing `data`, `loading`, `error`, and `refresh`. `data`, `loading`, `error`, `refresh`를 제공하는 반응형 핸들입니다.
 */
export function createSqlQuery<T>(options: SqlQueryOptions<T>): SqlQuery<T> {
  const { query, domains = [], settingKeys = [] } = options;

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

    let promise: Promise<T>;
    try {
      promise = query();
    } catch (reason: unknown) {
      error = reason instanceof Error ? reason : new Error(String(reason));
      loading = false;
      return;
    }

    void promise.then(
      (value) => {
        if (capturedGeneration !== generation || seq !== sequence) return;
        data = value;
        loading = false;
      },
      (reason: unknown) => {
        if (capturedGeneration !== generation || seq !== sequence) return;
        error = reason instanceof Error ? reason : new Error(String(reason));
        loading = false;
      },
    );
  };

  $effect(() => {
    void manualTrigger;
    for (const domain of domains) {
      void storageVersion[domain];
    }
    if (settingKeys.length > 0) {
      void settingResetVersion.value;
      for (const key of settingKeys) {
        void settingKeyVersions[key];
      }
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
 * Binds a subset of root settings from {@link ISqlStorage.setting} to a Svelte
 * component using per-key reactive invalidation, merging defaults until loaded.
 *
 * {@link ISqlStorage.setting}의 루트 설정 일부를 키별 반응형 무효화로 Svelte
 * 컴포넌트에 바인딩하며, 로드 전이나 누락된 키에는 기본값을 병합합니다.
 *
 * @typeParam K - Subset of {@link SettingFields} keys to read. 조회할 {@link SettingFields} 키 집합입니다.
 * @param keys - Setting keys to read and watch. 조회하고 감시할 설정 키 목록입니다.
 * @param defaults - Default values used when a key is absent or before the first load. 키가 없거나 최초 로드 전 사용할 기본값입니다.
 * @param enabled - Optional reactive predicate; returns `null` when `false`. 선택적 반응형 활성화 조건이며 `false`이면 조회를 건너뜁니다.
 * @returns Reactive handle exposing `values`, `loaded`, `loading`, `error`, and `refresh`. `values`, `loaded`, `loading`, `error`, `refresh`를 제공하는 반응형 핸들입니다.
 */
export function createSettingsQuery<K extends keyof SettingFields>(
  keys: readonly K[],
  defaults: Pick<SettingFields, K>,
  enabled?: () => boolean,
): {
  readonly values: Pick<SettingFields, K>;
  readonly loaded: boolean;
  readonly loading: boolean;
  readonly error: Error | null;
  readonly refresh: () => void;
} {
  const query = createSqlQuery({
    settingKeys: keys,
    query: async () => {
      if (enabled && !enabled()) return null;
      const sql = await getSqlStorage();
      return sql.setting.getMany(keys);
    },
  });

  const values = $derived({
    ...defaults,
    ...(query.data ?? {}),
  } as Pick<SettingFields, K>);

  return {
    get values() {
      return values;
    },
    get loaded() {
      return query.data != null;
    },
    get loading() {
      return query.loading;
    },
    get error() {
      return query.error;
    },
    refresh() {
      query.refresh();
    },
  };
}
