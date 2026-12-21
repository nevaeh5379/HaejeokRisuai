import {
  batchStorageNotifications,
  onStorageChanged,
  storageVersion,
  type StorageDomain,
} from "src/ts/storage/sql/storageEvents.svelte";

/**
 * Standard contract for reading and syncing a Plugin V3 legacy collection
 * against {@link ISqlStorage}.
 *
 * 플러그인 V3 레거시 컬렉션을 {@link ISqlStorage}와 읽고 동기화하기 위한
 * 표준 인터페이스입니다.
 */
export interface ILegacyCollectionSync<TLegacy> {
  readonly domain: StorageDomain;
  loadAll(): Promise<TLegacy[]>;
  syncAll(incoming: readonly TLegacy[]): Promise<void>;
  invalidate(): void;
}

/**
 * Configuration options for {@link LegacyCollectionSync}.
 * {@link LegacyCollectionSync}의 설정 옵션입니다.
 */
export interface LegacyCollectionSyncOptions {
  /**
   * Optional idle eviction timeout in milliseconds for memory reclamation.
   * Consistency is always enforced immediately via `onStorageChanged`; set to
   * `null` to disable idle eviction.
   *
   * 메모리 회수를 위한 선택적 유휴 만료 시간(밀리초)입니다. 데이터 정합성은
   * 항상 `onStorageChanged`로 즉시 보장되며, `null`로 두면 유휴 회수를 끕니다.
   */
  idleTtlMs?: number | null;
}

const DEFAULT_IDLE_TTL_MS = 60_000;

/**
 * Performs structural deep equality comparison, treating missing object keys
 * and keys explicitly set to `undefined` as equivalent.
 *
 * 구조적 깊은 동등성을 비교합니다. 객체에서 키가 누락된 경우와 값이
 * `undefined`인 경우는 동일한 것으로 취급합니다.
 *
 * @param a - First value to compare. 비교할 첫 번째 값입니다.
 * @param b - Second value to compare. 비교할 두 번째 값입니다.
 * @returns `true` if structurally equal. 구조적으로 같으면 `true`입니다.
 */
/**
 * Compares two array values element by element.
 * 두 배열 값을 요소별로 비교합니다.
 *
 * @param a - First value. 첫 번째 값입니다.
 * @param b - Second value. 두 번째 값입니다.
 * @returns `true` when both are arrays of the same length with deep-equal
 * elements. 길이가 같고 요소가 깊이 같으면 `true`입니다.
 */
function deepEqualArrays(a: unknown, b: unknown): boolean {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (!deepEqual(a[i], b[i])) return false;
  }
  return true;
}

/**
 * Compares two typed array views byte by byte.
 * 두 타이프드 배열 뷰를 바이트 단위로 비교합니다.
 *
 * @param a - First value. 첫 번째 값입니다.
 * @param b - Second value. 두 번째 값입니다.
 * @returns `true` when both are views with identical bytes. 둘 다 뷰이고
 * 바이트가 동일하면 `true`입니다.
 */
function deepEqualViews(a: unknown, b: unknown): boolean {
  if (!ArrayBuffer.isView(a) || !ArrayBuffer.isView(b)) return false;
  if (a.byteLength !== b.byteLength) return false;
  const viewA = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const viewB = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 0; i < viewA.length; i++) {
    if (viewA[i] !== viewB[i]) return false;
  }
  return true;
}

/**
 * Compares two plain records, treating missing keys and keys set to
 * `undefined` as equivalent.
 * 두 일반 레코드를 비교하며, 키가 누락된 경우와 `undefined`인 경우를
 * 동일하게 취급합니다.
 *
 * @param a - First record. 첫 번째 레코드입니다.
 * @param b - Second record. 두 번째 레코드입니다.
 * @returns `true` when the records are structurally equal. 구조적으로 같으면
 * `true`입니다.
 */
function deepEqualRecords(a: object, b: object): boolean {
  const entriesA: [string, unknown][] = Object.entries(a);
  const entriesB: [string, unknown][] = Object.entries(b);
  const valuesB = new Map(entriesB);
  for (const [key, valueA] of entriesA) {
    if (!deepEqual(valueA, valuesB.get(key))) return false;
  }
  const keysA = new Set(entriesA.map(([key]) => key));
  for (const [key, valueB] of entriesB) {
    if (!keysA.has(key) && valueB !== undefined) return false;
  }
  return true;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (
    typeof a !== "object" ||
    typeof b !== "object" ||
    a === null ||
    b === null
  ) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) return deepEqualArrays(a, b);
  if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) {
    return deepEqualViews(a, b);
  }
  return deepEqualRecords(a, b);
}

/**
 * Extracts only the keys whose values changed between `existing` and `incoming`.
 * Omitting unchanged and non-legacy keys lets the storage driver's partial
 * `update(id, patch)` preserve Haejeok-only fields on the server.
 *
 * `existing`과 `incoming` 사이에서 값이 달라진 키만 추출합니다. 변경되지 않은
 * 키와 비레거시 키를 생략하므로 저장소 드라이버의 부분 `update(id, patch)`가
 * 서버 측 해적리스 전용 필드를 자동으로 보존합니다.
 *
 * @param existing - Current legacy projection. 현재 레거시 프로젝션입니다.
 * @param incoming - Incoming legacy payload from a plugin. 플러그인에서 전달된 레거시 페이로드입니다.
 * @param keys - Legacy keys eligible for patching. 패치 대상 레거시 키 목록입니다.
 * @returns Partial patch object and whether any key changed. 부분 패치 객체와 변경 여부입니다.
 */
export function buildPartialPatch<
  TLegacy extends object,
  K extends keyof TLegacy,
>(
  existing: TLegacy,
  incoming: TLegacy,
  keys: readonly K[],
): { patch: Partial<Pick<TLegacy, K>>; changed: boolean } {
  const patch: Partial<Pick<TLegacy, K>> = {};
  let changed = false;
  for (const key of keys) {
    if (!deepEqual(existing[key], incoming[key])) {
      patch[key] = incoming[key];
      changed = true;
    }
  }
  return { patch, changed };
}

/**
 * Abstract base class unifying Plugin V3 legacy collection loading and syncing:
 * - Event- and version-driven baseline cache subscribed to `onStorageChanged`
 *   (with optional idle TTL for memory reclamation)
 * - Field-level diffing via {@link buildPartialPatch} so unchanged items and
 *   unchanged keys are skipped
 * - Automatic {@link batchStorageNotifications} wrapping so N writes emit one
 *   coalesced refresh per domain
 *
 * 플러그인 V3 레거시 컬렉션의 조회와 동기화를 통합하는 추상 부모 클래스입니다:
 * - `onStorageChanged` 구독 및 버전 카운터 기반 즉시 무효화(메모리 회수용
 *   선택적 유휴 TTL 지원)
 * - {@link buildPartialPatch}를 통한 필드 단위 diff로 미변경 항목·키 생략
 * - {@link batchStorageNotifications} 자동 래핑으로 N건 쓰기를 도메인당 1회
 *   알림으로 병합
 */
export abstract class LegacyCollectionSync<
  TLegacy extends object,
  TExisting extends object = TLegacy,
  TPatch extends object = Partial<TLegacy>,
> implements ILegacyCollectionSync<TLegacy> {
  readonly domain: StorageDomain;
  protected abstract readonly patchKeys: readonly (keyof TPatch &
    keyof TLegacy)[];

  private readonly idleTtlMs: number | null;
  private baseline: TExisting[] | null = null;
  private baselineVersion: number | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    domain: StorageDomain,
    options: LegacyCollectionSyncOptions = {},
  ) {
    this.domain = domain;
    this.idleTtlMs =
      options.idleTtlMs === undefined ? DEFAULT_IDLE_TTL_MS : options.idleTtlMs;
    onStorageChanged(domain, () => {
      this.invalidate();
    });
  }

  /**
   * Returns the stable ID of a legacy or stored record.
   * 레거시 또는 저장된 레코드의 고유 ID를 반환합니다.
   */
  protected abstract getId(item: TLegacy | TExisting): string | undefined;

  /**
   * Loads all stored records for this domain in batched queries.
   * 이 도메인의 모든 저장 레코드를 배치 쿼리로 불러옵니다.
   */
  protected abstract loadExisting(): Promise<TExisting[]>;

  /**
   * Converts a stored record into its Plugin V3 legacy representation.
   * 저장 레코드를 플러그인 V3 레거시 표현으로 변환합니다.
   */
  protected abstract toLegacy(existing: TExisting): TLegacy;

  /**
   * Applies a minimal partial patch to an existing record.
   * 기존 레코드에 최소 부분 패치를 적용합니다.
   */
  protected abstract updateItem(
    id: string,
    patch: Partial<Pick<TLegacy, keyof TPatch & keyof TLegacy>>,
    incoming: TLegacy,
    existing: TExisting,
  ): Promise<void>;

  /**
   * Creates a new record from a legacy payload and returns its assigned ID.
   * 레거시 페이로드로 새 레코드를 생성하고 부여된 ID를 반환합니다.
   */
  protected abstract createItem(
    incoming: TLegacy,
    index: number,
  ): Promise<string>;

  /**
   * Optional predicate determining whether an existing record must be moved to
   * match its incoming index.
   * 기존 레코드를 들어온 인덱스로 이동해야 하는지 판별하는 선택적 메서드입니다.
   */
  protected shouldMove?(existing: TExisting, index: number): boolean;

  /**
   * Optional hook to reorder an existing record to `index`.
   * 기존 레코드의 순서를 `index`로 변경하는 선택적 훅입니다.
   */
  protected moveItem?(
    id: string,
    index: number,
    existing: TExisting,
  ): Promise<void>;

  /**
   * Optional hook to delete records omitted from the incoming array.
   * 들어온 배열에서 빠진 레코드를 삭제하는 선택적 훅입니다.
   */
  protected deleteItem?(id: string): Promise<void>;

  /**
   * Drops the in-memory baseline immediately and cancels any pending idle timer.
   * 메모리 내 baseline을 즉시 비우고 예약된 유휴 타이머를 취소합니다.
   */
  invalidate(): void {
    this.baseline = null;
    this.baselineVersion = null;
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private touchIdleTimer(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.idleTtlMs !== null && this.idleTtlMs > 0) {
      this.idleTimer = setTimeout(() => {
        this.invalidate();
      }, this.idleTtlMs);
    }
  }

  private getValidBaseline(): TExisting[] | null {
    if (
      this.baseline !== null &&
      this.baselineVersion === storageVersion[this.domain]
    ) {
      this.touchIdleTimer();
      return this.baseline;
    }
    if (this.baseline !== null) {
      this.invalidate();
    }
    return null;
  }

  private async loadOrReuseExisting(): Promise<TExisting[]> {
    const cached = this.getValidBaseline();
    if (cached) return cached;

    const versionBefore = storageVersion[this.domain];
    const items = await this.loadExisting();
    if (storageVersion[this.domain] === versionBefore) {
      this.baseline = items;
      this.baselineVersion = versionBefore;
      this.touchIdleTimer();
    }
    return items;
  }

  /**
   * Loads all items in Plugin V3 legacy format, caching the underlying baseline
   * until the domain changes or the idle TTL expires.
   *
   * 모든 항목을 플러그인 V3 레거시 형식으로 불러오며, 도메인이 변경되거나 유휴
   * TTL이 만료될 때까지 기반 baseline을 캐시합니다.
   *
   * @returns Cloned legacy item array. 복제된 레거시 항목 배열입니다.
   */
  async loadAll(): Promise<TLegacy[]> {
    const items = await this.loadOrReuseExisting();
    return items.map((item) => structuredClone(this.toLegacy(item)));
  }

  /**
   * Diffs `incoming` against the current stored collection and applies only the
   * minimal creates, partial updates, moves, and deletes inside a single
   * notification batch.
   *
   * `incoming`을 현재 저장된 컬렉션과 비교해 단일 알림 배치 안에서 최소한의
   * 생성·부분 업데이트·이동·삭제만 적용합니다.
   *
   * @param incoming - Full incoming legacy array from `setDatabase`. `setDatabase`로 전달된 전체 레거시 배열입니다.
   */
  /**
   * Applies field-level updates and a possible move for one existing record.
   * 기존 레코드 하나에 필드 단위 업데이트와 가능한 이동을 적용합니다.
   *
   * @param id - Record ID. 레코드 ID입니다.
   * @param item - Incoming legacy item. 전달된 레거시 항목입니다.
   * @param current - Stored record. 저장된 레코드입니다.
   * @param index - Target index. 대상 인덱스입니다.
   * @returns `true` when anything changed. 변경이 있었으면 `true`입니다.
   */
  private async syncExistingItem(
    id: string,
    item: TLegacy,
    current: TExisting,
    index: number,
  ): Promise<boolean> {
    let changed = false;
    const { patch, changed: fieldsChanged } = buildPartialPatch(
      this.toLegacy(current),
      item,
      this.patchKeys,
    );
    if (fieldsChanged) {
      await this.updateItem(id, patch, item, current);
      changed = true;
    }
    if (this.moveItem && this.shouldMove && this.shouldMove(current, index)) {
      await this.moveItem(id, index, current);
      changed = true;
    }
    return changed;
  }

  /**
   * Deletes stored records that were omitted from the incoming array.
   * 전달된 배열에서 빠진 저장된 레코드를 삭제합니다.
   *
   * @param existing - Stored records. 저장된 레코드들입니다.
   * @param keptIds - IDs retained by the incoming array. 전달된 배열이 유지한 ID들입니다.
   * @returns `true` when any record was deleted. 레코드가 삭제되었으면 `true`입니다.
   */
  private async deleteMissingItems(
    existing: TExisting[],
    keptIds: ReadonlySet<string>,
  ): Promise<boolean> {
    if (!this.deleteItem) return false;
    let changed = false;
    for (const item of existing) {
      const existingId = this.getId(item);
      if (existingId && !keptIds.has(existingId)) {
        await this.deleteItem(existingId);
        changed = true;
      }
    }
    return changed;
  }

  async syncAll(incoming: readonly TLegacy[]): Promise<void> {
    await batchStorageNotifications(async () => {
      const existing = await this.loadOrReuseExisting();
      const existingById = new Map<string, TExisting>();
      for (const item of existing) {
        const id = this.getId(item);
        if (id) existingById.set(id, item);
      }
      const keptIds = new Set<string>();
      let changed = false;
      for (let index = 0; index < incoming.length; index++) {
        const item = incoming[index];
        const id = this.getId(item);
        const current = id ? existingById.get(id) : undefined;
        if (current && id) {
          keptIds.add(id);
          changed =
            (await this.syncExistingItem(id, item, current, index)) ||
            changed;
        } else {
          keptIds.add(await this.createItem(item, index));
          changed = true;
        }
      }
      changed =
        (await this.deleteMissingItems(existing, keptIds)) || changed;
      if (changed) this.invalidate();
    });
  }
}
