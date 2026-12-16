import { v4 } from "uuid";
import type {
  ModuleFolder,
  ModuleSandboxGroup,
  RisuModule,
} from "@risuai/protocol/domain/modules.ts";
import type { ModuleUpdate } from "@risuai/protocol/domain/module.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { getSqlStorage, hasSqlStorage } from "./sqlStorageFactory";
import {
  batchStorageNotifications,
  onStorageChanged,
} from "./storageEvents.svelte";

/**
 * Display-only projection of an installed module for management UI listings.
 * 관리 UI 목록용 설치 모듈 표시 전용 프로젝션입니다.
 *
 * Catalog entries never carry heavy generation payloads (triggers, lorebooks,
 * scripts, assets); full definitions live exclusively in {@link moduleState.list}
 * for active modules. This keeps the summary/full duality out of the state tree.
 * 카탈로그 항목은 무거운 생성 페이로드(트리거, 로어북, 스크립트, 에셋)를 담지
 * 않으며, 전체 정의는 활성 모듈의 {@link moduleState.list}에만 존재합니다.
 * 이를 통해 상태 트리에 요약본/풀버전 이원화를 없앱니다.
 */
export type ModuleCatalogEntry = Pick<
  RisuModule,
  | "id"
  | "name"
  | "description"
  | "namespace"
  | "folderId"
  | "hideIcon"
  | "icon"
  | "mcp"
  | "subModel"
  | "lowLevelAccess"
  | "subModelRequestRules"
>;

export type ModuleRootItem =
  | {
      type: "folder";
      folder: ModuleFolder;
      modules: ModuleCatalogEntry[];
    }
  | { type: "module"; module: ModuleCatalogEntry };

/**
 * Reactive read view of installed modules and their root organization settings.
 * All mutations persist directly through {@link ISqlStorage.module} and
 * {@link ISqlStorage.setting}.
 *
 * 설치된 모듈과 루트 정리 설정의 반응형 읽기 뷰입니다. 모든 변경은
 * {@link ISqlStorage.module}과 {@link ISqlStorage.setting}을 통해 직접 영속화됩니다.
 *
 * `list` holds only fully loaded active modules (globally enabled, enabled
 * sandbox members, and modules referenced by the active chat, character, or
 * preset). `catalog` holds display-only metadata for every installed module
 * so management screens can list them without loading heavy fields.
 * `list`는 완전히 로드된 활성 모듈(전역 활성화, 활성 샌드박스 멤버, 활성
 * 채팅·캐릭터·프리셋이 참조하는 모듈)만 보유합니다. `catalog`는 관리 화면이
 * 무거운 필드 없이 전체 모듈을 나열할 수 있도록 모든 설치 모듈의 표시 전용
 * 메타데이터를 보유합니다.
 */
export const moduleState = $state<{
  list: RisuModule[];
  catalog: ModuleCatalogEntry[];
  enabledModules: string[];
  folders: ModuleFolder[];
  order: string[];
  sandboxGroups: ModuleSandboxGroup[];
  loaded: boolean;
}>({
  list: [],
  catalog: [],
  enabledModules: [],
  folders: [],
  order: [],
  sandboxGroups: [],
  loaded: false,
});

/**
 * Module fields projected for catalog rows; never includes generation payloads.
 * 카탈로그 행에 프로젝션할 모듈 필드이며, 생성 페이로드는 절대 포함하지 않습니다.
 */
const CATALOG_KEYS = [
  "name",
  "description",
  "namespace",
  "folderId",
  "hideIcon",
  "icon",
  "mcp",
  "subModel",
  "lowLevelAccess",
  "subModelRequestRules",
] as const;

type ModuleIndexEntry = {
  id: string;
  namespace: string;
  position: number;
};

/**
 * Non-reactive positional index (id, namespace, position) of every installed
 * module, rebuilt on each storage refresh. Used to resolve ID/namespace
 * references and to keep {@link moduleState.list} in position order without
 * holding module payloads in memory.
 *
 * 모든 설치 모듈의 비반응형 위치 인덱스(id, namespace, position)로, 저장소
 * 새로고침 때마다 재빌드됩니다. ID/네임스페이스 참조를 해석하고
 * {@link moduleState.list}를 위치 순서로 유지하되 모듈 페이로드를 메모리에
 * 두지 않는 데 사용됩니다.
 */
let moduleIndex: ModuleIndexEntry[] = [];

/** Last context references (chat, character, preset) passed to {@link syncActiveModules}. */
let contextActiveRefs: string[] = [];

/**
 * Monotonic counter identifying the newest active-module sync.
 * 최신 활성 모듈 동기화를 식별하는 단조 증가 카운터입니다.
 *
 * Every {@link applyActiveModuleSync} call claims the next generation before
 * hydrating, and local setting mutations bump it before writing state, so
 * overlapping context switches, mutations, and storage refreshes stay ordered
 * and stale passes discard their results.
 * 모든 {@link applyActiveModuleSync} 호출은 로드 전 다음 세대를 선점하고,
 * 로컬 설정 변경도 상태 기록 전에 세대를 올립니다. 이로 인해 중복 실행되는
 * 컨텍스트 전환·변경·저장소 새로고침이 순서를 유지하며 오래된 패스는 결과를
 * 폐기합니다.
 */
let syncGeneration = 0;

/**
 * IDs of active modules whose in-memory copies in {@link moduleState.list}
 * may no longer match SQL storage. {@link loadModuleStateFromStorage} marks
 * every listed module when persisted rows may have changed, and only the
 * winning {@link applyActiveModuleSync} rebuild clears the set.
 *
 * {@link moduleState.list}의 메모리 사본이 더 이상 SQL 저장소와 일치하지
 * 않을 수 있는 활성 모듈 ID입니다. 영속 행이 변경되었을 수 있는
 * {@link loadModuleStateFromStorage}가 목록의 모든 모듈을 표시하며, 최종
 * 승리한 {@link applyActiveModuleSync} 재빌드만 이 집합을 비웁니다.
 */
let staleActiveIds = new Set<string>();

/**
 * Read epoch bumped by {@link loadModuleStateFromStorage} whenever SQL module
 * rows may have changed. In-flight reads are only joined by callers at the
 * same epoch, preventing post-write refreshes from reusing pre-write reads.
 *
 * {@link loadModuleStateFromStorage}가 SQL 모듈 행이 변경되었을 수 있을
 * 때마다 올리는 read 세대입니다. 진행 중인 read는 같은 세대의 호출자에게만
 * 재사용되어, 쓰기 이후 새로고침이 쓰기 이전 read를 재사용하지 않습니다.
 */
let moduleReadEpoch = 0;

const inFlightReads = new Map<
  string,
  { epoch: number; promise: Promise<RisuModule | undefined> }
>();

function toModuleUpdate(module: RisuModule): ModuleUpdate {
  const { id: _id, ...rest } = module;
  return rest;
}

function collectEnabledSandboxModuleIds(
  groups: ModuleSandboxGroup[],
): string[] {
  const ids: string[] = [];
  for (const group of groups) {
    for (const member of group.members) {
      if (member.enabled !== false && member.moduleId) {
        ids.push(member.moduleId);
      }
    }
  }
  return ids;
}

/**
 * Resolves module references (IDs or namespaces) to installed module IDs,
 * ordered by stored position.
 *
 * 모듈 참조(ID 또는 네임스페이스)를 설치된 모듈 ID로 해석하며, 저장된
 * 위치 순서로 정렬합니다.
 *
 * @param refs - Module IDs or namespaces to resolve. 해석할 모듈 ID 또는 네임스페이스입니다.
 * @returns Resolved module IDs in position order. 위치 순서의 모듈 ID 목록입니다.
 */
function resolveModuleIds(refs: Iterable<string>): string[] {
  const refSet = new Set<string>();
  for (const ref of refs) {
    if (ref) refSet.add(ref);
  }
  if (refSet.size === 0) return [];
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const entry of moduleIndex) {
    if (seen.has(entry.id)) continue;
    if (
      refSet.has(entry.id) ||
      (entry.namespace && refSet.has(entry.namespace))
    ) {
      seen.add(entry.id);
      ids.push(entry.id);
    }
  }
  return ids;
}

/**
 * Reads full module fields from storage, deduplicating concurrent reads for
 * the same ID within the same read epoch. Never mutates {@link moduleState.list}.
 *
 * 저장소에서 모듈의 전체 필드를 read하며, 같은 read 세대 내 같은 ID에 대한
 * 동시 read는 통합합니다. {@link moduleState.list}를 변경하지 않습니다.
 *
 * @param id - Module ID to read. read할 모듈 ID입니다.
 * @param sql - Resolved SQL storage instance. 해석된 SQL 저장소 인스턴스입니다.
 * @returns Hydrated module, or `undefined` when the read fails.
 *   로드된 모듈이며, read 실패 시 `undefined`입니다.
 */
function readModuleFields(
  id: string,
  sql: ISqlStorage,
): Promise<RisuModule | undefined> {
  const existing = inFlightReads.get(id);
  if (existing && existing.epoch === moduleReadEpoch) return existing.promise;
  const epoch = moduleReadEpoch;
  const promise = (async (): Promise<RisuModule | undefined> => {
    try {
      const fields = await sql.module.read(id);
      return { ...fields, id } as RisuModule;
    } catch {
      return undefined;
    }
  })();
  const entry = { epoch, promise };
  inFlightReads.set(id, entry);
  void promise.finally(() => {
    if (inFlightReads.get(id) === entry) {
      inFlightReads.delete(id);
    }
  });
  return promise;
}

/**
 * Loads the full definition of a single module without affecting the active
 * list. Active modules are served from {@link moduleState.list}; everything
 * else is read on demand from {@link ISqlStorage.module.read}.
 *
 * 활성 목록에 영향을 주지 않고 단일 모듈의 전체 정의를 load합니다. 활성
 * 모듈은 {@link moduleState.list}에서 제공하고, 그 외에는
 * {@link ISqlStorage.module.read}로 온디맨드 조회합니다.
 *
 * @param id - Module ID to hydrate. 상세 정보를 불러올 모듈 ID입니다.
 * @param storage - Optional SQL storage instance; resolves singleton if omitted.
 *   선택적 SQL 저장소 인스턴스이며 생략 시 싱글톤을 사용합니다.
 * @returns Hydrated module, or `undefined` if not found.
 *   로드된 모듈이며 존재하지 않으면 `undefined`를 반환합니다.
 */
export async function loadModuleById(
  id: string,
  storage?: ISqlStorage,
): Promise<RisuModule | undefined> {
  if (!id) return undefined;
  const active = getModuleById(id);
  if (active) return active;
  const sql = storage ?? (hasSqlStorage() ? await getSqlStorage() : null);
  if (!sql) return undefined;
  return readModuleFields(id, sql);
}

/**
 * Rebuilds {@link moduleState.list} from the positional index, keeping only
 * modules accepted by `keep` and preferring freshly hydrated records.
 * List entries missing from the index are appended in their current order as
 * a stale-index safety net.
 *
 * 위치 인덱스로부터 {@link moduleState.list}를 재빌드하여 `keep`이
 * 허용한 모듈만 남기고 새로 로드된 레코드를 우선합니다. 인덱스에
 * 없는 목록 항목은 인덱스 갱신 지연 안전망으로 현재 순서 그대로 뒤에
 * 추가합니다.
 *
 * @param hydratedById - Freshly read modules keyed by ID. ID별 새로 읽은 모듈입니다.
 * @param keep - Predicate deciding whether an ID stays in the list.
 *   목록 유지 여부를 결정하는 ID 판별 함수입니다.
 * @param refreshed - Optional IDs attempted in this pass; a failed read drops
 *   the stale in-memory copy instead of keeping it.
 *   이번 패스에서 read를 시도한 선택적 ID 집합이며, read 실패 시 오래된
 *   메모리 사본을 유지하지 않고 제거합니다.
 * @returns The rebuilt active list in position order.
 *   위치 순서로 재빌드된 활성 목록입니다.
 */
function rebuildActiveList(
  hydratedById: Map<string, RisuModule>,
  keep: (id: string) => boolean,
  refreshed?: ReadonlySet<string>,
): RisuModule[] {
  const existing = new Map(moduleState.list.map((m) => [m.id, m]));
  const next: RisuModule[] = [];
  const emitted = new Set<string>();
  for (const entry of moduleIndex) {
    if (emitted.has(entry.id) || !keep(entry.id)) continue;
    const mod =
      hydratedById.get(entry.id) ??
      (refreshed?.has(entry.id) ? undefined : existing.get(entry.id));
    if (mod) {
      emitted.add(entry.id);
      next.push(mod);
    }
  }
  for (const mod of moduleState.list) {
    if (!emitted.has(mod.id) && keep(mod.id) && !refreshed?.has(mod.id)) {
      emitted.add(mod.id);
      next.push(mod);
    }
  }
  return next;
}

/**
 * Hydrates target modules that are missing from {@link moduleState.list} or
 * marked stale by a storage refresh.
 *
 * {@link moduleState.list}에 없거나 저장소 새로고침으로 stale 표시된 대상
 * 모듈을 로드합니다.
 *
 * @param ids - Target module IDs in position order. 위치 순서의 대상 모듈 ID입니다.
 * @param sql - Resolved SQL storage instance. 해석된 SQL 저장소 인스턴스입니다.
 * @returns Hydrated modules keyed by ID plus every attempted ID.
 *   ID별 로드된 모듈과 read를 시도한 ID 집합입니다.
 */
async function hydrateMissingModules(
  ids: string[],
  sql: ISqlStorage,
): Promise<{ hydrated: Map<string, RisuModule>; attempted: Set<string> }> {
  const existing = new Set(moduleState.list.map((m) => m.id));
  const missing = ids.filter(
    (id) => !existing.has(id) || staleActiveIds.has(id),
  );
  const attempted = new Set(missing);
  const results = await Promise.all(
    missing.map((id) => readModuleFields(id, sql)),
  );
  const hydrated = new Map<string, RisuModule>();
  for (const mod of results) {
    if (mod) hydrated.set(mod.id, mod);
  }
  return { hydrated, attempted };
}

/**
 * Recomputes the active module set (globally enabled modules, enabled sandbox
 * members, and the last synced context references), hydrates missing or stale
 * modules with full fields, and evicts every module that is no longer active.
 *
 * Every call claims the newest sync generation before hydrating and discards
 * its result if a newer sync started in the meantime.
 *
 * 활성 모듈 집합(전역 활성화 모듈, 활성 샌드박스 멤버, 마지막으로 동기화한
 * 컨텍스트 참조)을 재계산하고, 없거나 stale 표시된 모듈을 전체 필드로
 * 로드하며, 더 이상 활성이 아닌 모듈은 모두 메모리에서 제거합니다.
 *
 * 모든 호출은 로드 시작 전 최신 동기화 세대를 선점하고, 그 사이에 더 최신
 * 동기화가 시작되면 자신의 결과를 폐기합니다.
 *
 * @param storage - Optional SQL storage instance; resolves singleton if omitted.
 *   선택적 SQL 저장소 인스턴스이며 생략 시 싱글톤을 사용합니다.
 */
async function applyActiveModuleSync(storage?: ISqlStorage): Promise<void> {
  const generation = ++syncGeneration;
  const sql = storage ?? (hasSqlStorage() ? await getSqlStorage() : null);
  if (!sql || generation !== syncGeneration) return;
  const targetIds = resolveModuleIds([
    ...moduleState.enabledModules,
    ...collectEnabledSandboxModuleIds(moduleState.sandboxGroups),
    ...contextActiveRefs,
  ]);
  const { hydrated, attempted } = await hydrateMissingModules(targetIds, sql);
  if (generation !== syncGeneration) return;
  const targetSet = new Set(targetIds);
  moduleState.list = rebuildActiveList(
    hydrated,
    (id) => targetSet.has(id),
    attempted,
  );
  staleActiveIds.clear();
}

/**
 * Ensures full definitions for the given module references are present in
 * {@link moduleState.list} without evicting anything else. Used as an
 * add-only safety net before generation and by auxiliary flows (BTW sessions,
 * plugin database writes) that need modules beyond the current context.
 *
 * 지정된 모듈 참조의 전체 정의가 {@link moduleState.list}에 존재하도록
 * 보장하되 다른 항목은 제거하지 않습니다. 생성 전 안전망이자, 현재
 * 컨텍스트 밖의 모듈이 필요한 보조 흐름(BTW 세션, 플러그인 DB 쓰기)에서
 * 추가 전용으로 사용됩니다.
 *
 * @param refs - Module IDs or namespaces to hydrate.
 *   로드할 모듈 ID 또는 네임스페이스 목록입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 */
export async function ensureModulesLoaded(
  refs: Iterable<string>,
  storage?: ISqlStorage,
): Promise<void> {
  if (!moduleState.loaded) {
    await refreshModulesFromStorage(storage);
    if (!moduleState.loaded) return;
  }
  const sql = storage ?? (hasSqlStorage() ? await getSqlStorage() : null);
  if (!sql) return;
  const targetIds = resolveModuleIds(refs);
  const existing = new Set(moduleState.list.map((m) => m.id));
  if (targetIds.every((id) => existing.has(id) && !staleActiveIds.has(id))) {
    return;
  }
  const { hydrated } = await hydrateMissingModules(targetIds, sql);
  // Re-read the live list after awaiting hydration so concurrent syncActiveModules
  // additions or evictions are not clobbered by a pre-await snapshot.
  // 하이드레이션 대기 후 실시간 목록을 다시 읽어, 동시 실행된 syncActiveModules의
  // 추가·제거 결과가 await 이전 스냅샷에 덮어써지지 않도록 합니다.
  const keep = new Set(moduleState.list.map((m) => m.id));
  for (const id of hydrated.keys()) keep.add(id);
  moduleState.list = rebuildActiveList(hydrated, (id) => keep.has(id));
}

/**
 * Updates the active context module references (chat, character, preset) and
 * synchronizes {@link moduleState.list}: newly referenced modules are loaded
 * with full fields, and modules that are no longer active are removed from
 * memory. Globally enabled modules and enabled sandbox members always stay.
 *
 * 활성 컨텍스트(채팅, 캐릭터, 프리셋) 모듈 참조를 갱신하고
 * {@link moduleState.list}를 동기화합니다: 새로 참조된 모듈은 전체 필드로
 * 로드되고, 더 이상 활성이 아닌 모듈은 메모리에서 제거됩니다. 전역 활성화
 * 모듈과 활성 샌드박스 멤버는 항상 유지됩니다.
 *
 * @param refs - Active context module IDs or namespaces.
 *   활성 컨텍스트의 모듈 ID 또는 네임스페이스 목록입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 */
export async function syncActiveModules(
  refs: Iterable<string>,
  storage?: ISqlStorage,
): Promise<void> {
  contextActiveRefs = Array.from(new Set(Array.from(refs).filter(Boolean)));
  if (!moduleState.loaded) {
    await refreshModulesFromStorage(storage);
    return;
  }
  await applyActiveModuleSync(storage);
}

let refreshPass: Promise<void> | null = null;
let pendingRefreshRequested = false;
let pendingRefreshStorage: ISqlStorage | undefined;

/**
 * Reads the display-only catalog, positional index, module settings, and
 * active modules from SQL storage once. Call {@link refreshModulesFromStorage}
 * to coalesce concurrent refreshes.
 *
 * SQL 저장소에서 표시 전용 카탈로그, 위치 인덱스, 모듈 설정, 활성 모듈을
 * 한 번 불러옵니다. 동시 새로고침 병합을 위해 {@link refreshModulesFromStorage}를
 * 호출합니다.
 *
 * @param storage - Optional SQL storage instance; resolves singleton if omitted.
 *   선택적 SQL 저장소 인스턴스이며 생략 시 싱글톤을 사용합니다.
 */
async function loadModuleStateFromStorage(
  storage?: ISqlStorage,
): Promise<void> {
  const sql = storage ?? (hasSqlStorage() ? await getSqlStorage() : null);
  if (!sql) return;

  // Persisted module rows may have changed: advance the read epoch so field
  // reads below never join in-flight reads started before the change.
  // 영속 모듈 행이 변경되었을 수 있으므로 read 세대를 올려, 아래 필드 read가
  // 변경 이전에 시작된 진행 중 read에 합류하지 않도록 합니다.
  moduleReadEpoch += 1;
  const settingsGeneration = syncGeneration;

  const PAGE_SIZE = 100;
  const [settings, firstPage] = await Promise.all([
    sql.setting.getMany([
      "enabledModules",
      "moduleFolders",
      "moduleOrder",
      "moduleSandboxGroups",
    ]),
    sql.module.list({ offset: 0, limit: PAGE_SIZE }, ...CATALOG_KEYS),
  ]);

  const catalog: ModuleCatalogEntry[] = [];
  const index: ModuleIndexEntry[] = [];
  let page = firstPage;
  let offset = 0;
  for (;;) {
    for (const item of page) {
      const { position, ...fields } = item;
      const { id, namespace } = fields;
      catalog.push(fields as ModuleCatalogEntry);
      index.push({ id, namespace: namespace ?? "", position: Number(position) });
    }
    if (page.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
    page = await sql.module.list(
      { offset, limit: PAGE_SIZE },
      ...CATALOG_KEYS,
    );
  }

  const enabledModules = Array.isArray(settings.get("enabledModules"))
    ? (settings.get("enabledModules") as string[])
    : [];
  const folders = Array.isArray(settings.get("moduleFolders"))
    ? (settings.get("moduleFolders") as ModuleFolder[])
    : [];
  const order = Array.isArray(settings.get("moduleOrder"))
    ? (settings.get("moduleOrder") as string[])
    : [];
  const sandboxGroups = Array.isArray(settings.get("moduleSandboxGroups"))
    ? (settings.get("moduleSandboxGroups") as ModuleSandboxGroup[])
    : [];

  moduleIndex = index;
  moduleState.catalog = catalog;
  if (settingsGeneration === syncGeneration) {
    moduleState.enabledModules = enabledModules;
    moduleState.folders = folders;
    moduleState.order = order;
    moduleState.sandboxGroups = sandboxGroups;
  }
  moduleState.loaded = true;

  // Mark every in-memory active module stale so applyActiveModuleSync re-reads
  // active rows from SQL instead of keeping stale copies after updates.
  // 업데이트 이후 오래된 사본이 남지 않도록 메모리의 모든 활성 모듈을 stale로
  // 표시해 applyActiveModuleSync가 SQL에서 다시 읽게 합니다.
  for (const mod of moduleState.list) {
    staleActiveIds.add(mod.id);
  }
  await applyActiveModuleSync(sql);
}

/**
 * Loads the display-only catalog and positional index of every installed
 * module from SQL storage, then synchronizes the active module list.
 *
 * Uses paged `module.list(options, ...CATALOG_KEYS)` for lightweight metadata
 * (no triggers, lorebooks, scripts, or assets) and `module.read(id)` only for
 * active modules, keeping startup payload and RAM low on 4GB-RAM devices.
 * Concurrent calls are serialized and coalesced into a single trailing pass.
 *
 * SQL 저장소에서 모든 설치 모듈의 표시 전용 카탈로그와 위치 인덱스를
 * 불러온 뒤 활성 모듈 목록을 동기화합니다. 경량 메타데이터(트리거, 로어북,
 * 스크립트, 에셋 제외)는 페이지 단위 `module.list(options, ...CATALOG_KEYS)`로,
 * 활성 모듈에 대해서만 `module.read(id)`를 사용해 4GB RAM 기기에서도
 * 시작 페이로드와 메모리 점유를 낮게 유지합니다. 동시 호출은 직렬화되어
 * 하나의 후속 패스로 병합됩니다.
 *
 * @param storage - Optional SQL storage instance; resolves singleton if omitted.
 *   선택적 SQL 저장소 인스턴스이며 생략 시 싱글톤을 사용합니다.
 */
export function refreshModulesFromStorage(
  storage?: ISqlStorage,
): Promise<void> {
  if (refreshPass) {
    pendingRefreshRequested = true;
    pendingRefreshStorage ??= storage;
    return refreshPass;
  }
  let activePass: Promise<void> | undefined;
  const pass = (async () => {
    let current = storage;
    try {
      for (;;) {
        pendingRefreshRequested = false;
        await loadModuleStateFromStorage(current);
        if (!pendingRefreshRequested) return;
        current = pendingRefreshStorage ?? current;
        pendingRefreshStorage = undefined;
      }
    } finally {
      if (refreshPass === activePass) {
        refreshPass = null;
        pendingRefreshRequested = false;
        pendingRefreshStorage = undefined;
      }
    }
  })();
  activePass = pass;
  refreshPass = pass;
  return pass;
}

/**
 * Looks up an active module by ID from the current active list.
 *
 * 활성 목록에서 ID로 활성 모듈을 조회합니다.
 *
 * @param id - Module identifier. 모듈 식별자입니다.
 */
export function getModuleById(id: string): RisuModule | undefined {
  return moduleState.list.find((m) => m.id === id);
}

/**
 * Returns catalog entries belonging to a specific folder.
 *
 * 특정 폴더에 속한 카탈로그 항목을 반환합니다.
 *
 * @param folderId - Folder identifier. 폴더 식별자입니다.
 * @param items - Catalog to search; defaults to the full catalog.
 *   조회할 카탈로그이며 기본값은 전체 카탈로그입니다.
 */
export function getModulesInFolder(
  folderId: string,
  items: ModuleCatalogEntry[] = moduleState.catalog,
): ModuleCatalogEntry[] {
  return items.filter((m) => m.folderId === folderId);
}

/**
 * Returns sanitized root ordering keys combining folders and ungrouped modules.
 *
 * 폴더와 그룹 없는 모듈을 결합한 정리된 루트 정렬 키를 반환합니다.
 *
 * @param rawOrder - Raw order list to sanitize. 정리할 원본 순서 목록입니다.
 * @param items - Catalog to validate against; defaults to the full catalog.
 *   검증에 사용할 카탈로그이며 기본값은 전체 카탈로그입니다.
 */
export function sanitizeModuleRootOrder(
  rawOrder: string[],
  items: ModuleCatalogEntry[] = moduleState.catalog,
): string[] {
  const validFolders = new Set(moduleState.folders.map((f) => f.id));
  const validUngrouped = new Set(
    items
      .filter((m) => !m.folderId || !validFolders.has(m.folderId))
      .map((m) => m.id),
  );
  const seen = new Set<string>();
  const result: string[] = [];

  for (const item of rawOrder) {
    if (typeof item !== "string") continue;
    if (item.startsWith("folder:")) {
      const folderId = item.slice("folder:".length);
      if (validFolders.has(folderId) && !seen.has(item)) {
        seen.add(item);
        result.push(item);
      }
    } else if (validUngrouped.has(item) && !seen.has(item)) {
      seen.add(item);
      result.push(item);
    }
  }

  for (const mod of items) {
    if (validUngrouped.has(mod.id) && !seen.has(mod.id)) {
      seen.add(mod.id);
      result.push(mod.id);
    }
  }
  for (const folder of moduleState.folders) {
    const key = `folder:${folder.id}`;
    if (!seen.has(key)) {
      seen.add(key);
      result.push(key);
    }
  }
  return result;
}

/**
 * Builds the ordered root display items (folders with children + ungrouped
 * modules) from the module catalog.
 *
 * 모듈 카탈로그에서 정렬된 루트 표시 항목(하위 모듈 포함 폴더 +
 * 그룹 없는 모듈)을 생성합니다.
 *
 * @param items - Catalog to list; defaults to the full catalog.
 *   나열할 카탈로그이며 기본값은 전체 카탈로그입니다.
 */
export function getModuleRootItems(
  items: ModuleCatalogEntry[] = moduleState.catalog,
): ModuleRootItem[] {
  const sanitized = sanitizeModuleRootOrder(moduleState.order, items);
  const folderMap = new Map(moduleState.folders.map((f) => [f.id, f]));
  const moduleMap = new Map(items.map((m) => [m.id, m]));
  const rootItems: ModuleRootItem[] = [];

  for (const key of sanitized) {
    if (key.startsWith("folder:")) {
      const folder = folderMap.get(key.slice("folder:".length));
      if (folder) {
        rootItems.push({
          type: "folder",
          folder,
          modules: getModulesInFolder(folder.id, items),
        });
      }
    } else {
      const mod = moduleMap.get(key);
      if (mod) rootItems.push({ type: "module", module: mod });
    }
  }
  return rootItems;
}

async function persistModulePositions(
  sql: ISqlStorage,
  orderedModules: Array<{ id: string }>,
): Promise<void> {
  for (let pos = 0; pos < orderedModules.length; pos++) {
    await sql.module.move(orderedModules[pos].id, pos);
  }
}

function buildOrderedModulesFromRoot(
  order: string[],
  items: ModuleCatalogEntry[] = moduleState.catalog,
): Array<{ id: string }> {
  const moduleMap = new Map(items.map((m) => [m.id, m]));
  const added = new Set<string>();
  const next: Array<{ id: string }> = [];

  for (const key of order) {
    if (key.startsWith("folder:")) {
      const folderId = key.slice("folder:".length);
      for (const mod of getModulesInFolder(folderId, items)) {
        if (!added.has(mod.id)) {
          added.add(mod.id);
          next.push(mod);
        }
      }
    } else {
      const mod = moduleMap.get(key);
      if (mod && !added.has(mod.id)) {
        added.add(mod.id);
        next.push(mod);
      }
    }
  }
  for (const mod of items) {
    if (!added.has(mod.id)) {
      added.add(mod.id);
      next.push(mod);
    }
  }
  return next;
}

/**
 * Installs or updates a module directly in {@link ISqlStorage.module}.
 *
 * {@link ISqlStorage.module}에 모듈을 직접 설치하거나 업데이트합니다.
 *
 * @param module - Module definition to install. 설치할 모듈 정의입니다.
 */
export async function installModule(module: RisuModule): Promise<void> {
  const sql = await getSqlStorage();
  const existing = moduleState.catalog.find((m) => m.id === module.id);
  if (existing) {
    await sql.module.update(module.id, toModuleUpdate(module));
  } else {
    const created = await sql.module.create(module.name);
    module.id = created.id;
    await created.update(toModuleUpdate(module));
  }
  if (!module.folderId && !moduleState.order.includes(module.id)) {
    const nextOrder = sanitizeModuleRootOrder([...moduleState.order, module.id]);
    await sql.setting.set("moduleOrder", nextOrder);
  }
  await refreshModulesFromStorage(sql);
}

/**
 * Upserts a list of modules directly in {@link ISqlStorage.module}.
 *
 * {@link ISqlStorage.module}에 모듈 목록을 upsert합니다.
 *
 * @param modules - Modules to upsert. upsert할 모듈 목록입니다.
 */
export async function upsertModules(modules: RisuModule[]): Promise<void> {
  if (modules.length === 0) return;
  const sql = await getSqlStorage();
  const existingIds = new Set(moduleState.catalog.map((m) => m.id));
  await batchStorageNotifications(async () => {
    for (const mod of modules) {
      if (existingIds.has(mod.id)) {
        await sql.module.update(mod.id, toModuleUpdate(mod));
      } else {
        const created = await sql.module.create(mod.name);
        mod.id = created.id;
        await created.update(toModuleUpdate(mod));
      }
    }
  });
}

/**
 * Updates an existing module directly in {@link ISqlStorage.module}.
 *
 * {@link ISqlStorage.module}의 기존 모듈을 업데이트합니다.
 *
 * @param id - Target module ID. 대상 모듈 ID입니다.
 * @param module - Updated module contents. 업데이트할 모듈 내용입니다.
 */
export async function updateModule(
  id: string,
  module: RisuModule,
): Promise<void> {
  const sql = await getSqlStorage();
  await sql.module.update(id, toModuleUpdate(module));
  await refreshModulesFromStorage(sql);
}

/**
 * Deletes a module and cleans up enabled/order/sandbox references in SQL storage.
 *
 * 모듈을 삭제하고 SQL 저장소의 enabled/order/sandbox 참조를 정리합니다.
 *
 * @param id - Module ID to remove. 삭제할 모듈 ID입니다.
 */
export async function removeModule(id: string): Promise<void> {
  const sql = await getSqlStorage();
  await sql.module.delete(id);
  const nextEnabled = moduleState.enabledModules.filter((m) => m !== id);
  const nextOrder = moduleState.order.filter((k) => k !== id);
  const nextGroups = moduleState.sandboxGroups.map((g) => ({
    ...g,
    members: g.members.filter((m) => m.moduleId !== id),
  }));
  await sql.setting.set("enabledModules", nextEnabled);
  await sql.setting.set("moduleOrder", nextOrder);
  await sql.setting.set("moduleSandboxGroups", nextGroups);
  await refreshModulesFromStorage(sql);
}

/**
 * Toggles whether a module is globally enabled and persists to `enabledModules`.
 *
 * 모듈의 전역 활성화 여부를 토글하고 `enabledModules`에 영속화합니다.
 *
 * @param id - Module ID. 모듈 ID입니다.
 * @param forceEnabled - Optional explicit enabled state. 선택적 명시적 활성화 상태입니다.
 * @returns Resulting enabled state. 최종 활성화 상태입니다.
 */
export async function toggleModule(
  id: string,
  forceEnabled?: boolean,
): Promise<boolean> {
  const currentlyEnabled = moduleState.enabledModules.includes(id);
  const nextState = forceEnabled ?? !currentlyEnabled;
  const nextEnabled = nextState
    ? Array.from(new Set([...moduleState.enabledModules, id]))
    : moduleState.enabledModules.filter((m) => m !== id);
  await setEnabledModules(nextEnabled);
  return nextState;
}

/**
 * Replaces the list of globally enabled module IDs in SQL storage and
 * synchronizes the active module list.
 *
 * SQL 저장소의 전역 활성화 모듈 ID 목록을 교체하고 활성 모듈 목록을
 * 동기화합니다.
 *
 * @param ids - Enabled module IDs. 활성화할 모듈 ID 목록입니다.
 */
export async function setEnabledModules(ids: string[]): Promise<void> {
  const next = [...ids];
  const sql = await getSqlStorage();
  syncGeneration += 1;
  moduleState.enabledModules = next;
  await sql.setting.set("enabledModules", next);
  await applyActiveModuleSync(sql);
}

/**
 * Moves a root item (folder or ungrouped module) to a new index.
 *
 * 루트 항목(폴더 또는 그룹 없는 모듈)을 새 인덱스로 이동합니다.
 *
 * @param fromIndex - Source index. 출발 인덱스입니다.
 * @param toIndex - Target index. 도착 인덱스입니다.
 */
export async function moveModuleRootItem(
  fromIndex: number,
  toIndex: number,
): Promise<void> {
  const current = [...sanitizeModuleRootOrder(moduleState.order)];
  if (
    fromIndex < 0 ||
    fromIndex >= current.length ||
    toIndex < 0 ||
    toIndex >= current.length ||
    fromIndex === toIndex
  ) {
    return;
  }
  const [moved] = current.splice(fromIndex, 1);
  current.splice(toIndex, 0, moved);
  const sql = await getSqlStorage();
  await sql.setting.set("moduleOrder", current);
  await persistModulePositions(sql, buildOrderedModulesFromRoot(current));
  await refreshModulesFromStorage(sql);
}

/**
 * Persists a folder's internal ordering by rewriting module positions against
 * the provided catalog view.
 *
 * 전달된 카탈로그 뷰를 기준으로 모듈 위치를 다시 기록하여 폴더 내부 순서를
 * 영속화합니다.
 *
 * @param sql - Resolved SQL storage instance. 해석된 SQL 저장소 인스턴스입니다.
 * @param folderId - Owning folder ID. 소유 폴더 ID입니다.
 * @param moduleIds - Desired order of module IDs inside the folder.
 *   폴더 내 원하는 모듈 ID 순서입니다.
 * @param items - Catalog view used to compute positions.
 *   위치 계산에 사용할 카탈로그 뷰입니다.
 */
async function persistFolderOrder(
  sql: ISqlStorage,
  folderId: string,
  moduleIds: string[],
  items: ModuleCatalogEntry[],
): Promise<void> {
  const folderModules = getModulesInFolder(folderId, items);
  const moduleMap = new Map(folderModules.map((m) => [m.id, m]));
  const remaining = new Set(folderModules.map((m) => m.id));
  const ordered: ModuleCatalogEntry[] = [];

  for (const id of moduleIds) {
    const mod = moduleMap.get(id);
    if (mod) {
      ordered.push(mod);
      remaining.delete(id);
    }
  }
  for (const id of remaining) {
    const mod = moduleMap.get(id);
    if (mod) ordered.push(mod);
  }

  let insertIdx = 0;
  const nextModules = items.map((m) =>
    m.folderId === folderId ? ordered[insertIdx++] : m,
  );
  await persistModulePositions(sql, nextModules);
}

/**
 * Reorders modules inside a folder and persists positions to SQL storage.
 *
 * 폴더 내 모듈 순서를 재배열하고 위치를 SQL 저장소에 영속화합니다.
 *
 * @param folderId - Owning folder ID. 소유 폴더 ID입니다.
 * @param moduleIds - Desired order of module IDs inside the folder.
 *   폴더 내 원하는 모듈 ID 순서입니다.
 */
export async function reorderFolderModules(
  folderId: string,
  moduleIds: string[],
): Promise<void> {
  const sql = await getSqlStorage();
  await persistFolderOrder(sql, folderId, moduleIds, moduleState.catalog);
  await refreshModulesFromStorage(sql);
}

/**
 * Moves a module into a folder or back to root, optionally at a specific index.
 *
 * 모듈을 폴더로 이동하거나 루트로 되돌리며, 선택적으로 특정 인덱스에
 * 배치합니다.
 *
 * @param moduleId - Module ID to move. 이동할 모듈 ID입니다.
 * @param targetFolderId - Target folder ID, or `undefined` for root.
 *   대상 폴더 ID 또는 루트의 경우 `undefined`입니다.
 * @param targetIndex - Optional position index within the target container.
 *   대상 컨테이너 내 선택적 위치 인덱스입니다.
 */
export async function moveModule(
  moduleId: string,
  targetFolderId: string | undefined,
  targetIndex?: number,
): Promise<void> {
  const entry = moduleState.catalog.find((m) => m.id === moduleId);
  if (!entry) throw new Error(`Module not found: ${moduleId}`);
  if (
    targetFolderId !== undefined &&
    !moduleState.folders.some((f) => f.id === targetFolderId)
  ) {
    throw new Error(`Module folder not found: ${targetFolderId}`);
  }

  const sql = await getSqlStorage();
  const previousFolderId = entry.folderId;
  await sql.module.update(moduleId, { folderId: targetFolderId });

  // Reflect the persisted folderId in an explicit catalog view so ordering
  // helpers below see the move even before the next storage refresh settles.
  // 다음 저장소 새로고침이 끝나기 전에도 아래 정렬 헬퍼가 이동 결과를 보도록
  // 영속화된 folderId를 명시적 카탈로그 뷰에 반영합니다.
  const catalog: ModuleCatalogEntry[] = moduleState.catalog.map((m) =>
    m.id === moduleId ? { ...m, folderId: targetFolderId } : m,
  );
  moduleState.catalog = catalog;

  if (targetFolderId === undefined) {
    const order = moduleState.order.filter((k) => k !== moduleId);
    if (
      targetIndex !== undefined &&
      targetIndex >= 0 &&
      targetIndex <= order.length
    ) {
      order.splice(targetIndex, 0, moduleId);
    } else if (previousFolderId) {
      const folderIdx = order.indexOf(`folder:${previousFolderId}`);
      if (folderIdx >= 0) order.splice(folderIdx + 1, 0, moduleId);
      else order.push(moduleId);
    } else {
      order.push(moduleId);
    }
    await sql.setting.set("moduleOrder", order);
    await persistModulePositions(sql, buildOrderedModulesFromRoot(order, catalog));
    await refreshModulesFromStorage(sql);
  } else {
    const order = moduleState.order.filter((k) => k !== moduleId);
    await sql.setting.set("moduleOrder", order);
    if (targetIndex !== undefined) {
      const folderIds = getModulesInFolder(targetFolderId, catalog)
        .filter((m) => m.id !== moduleId)
        .map((m) => m.id);
      const bounded = Math.max(0, Math.min(targetIndex, folderIds.length));
      folderIds.splice(bounded, 0, moduleId);
      await persistFolderOrder(sql, targetFolderId, folderIds, catalog);
      await refreshModulesFromStorage(sql);
      return;
    }
    await persistModulePositions(sql, buildOrderedModulesFromRoot(order, catalog));
    await refreshModulesFromStorage(sql);
  }
}

/**
 * Creates a new module folder and persists to SQL storage.
 *
 * 새 모듈 폴더를 생성하고 SQL 저장소에 영속화합니다.
 */
export async function addModuleFolder(
  name: string,
  color = "",
): Promise<ModuleFolder> {
  const folder: ModuleFolder = { id: v4(), name, color };
  const nextFolders = [...moduleState.folders, folder];
  const nextOrder = sanitizeModuleRootOrder([
    ...moduleState.order,
    `folder:${folder.id}`,
  ]);
  const sql = await getSqlStorage();
  await sql.setting.set("moduleFolders", nextFolders);
  await sql.setting.set("moduleOrder", nextOrder);
  moduleState.folders = nextFolders;
  moduleState.order = nextOrder;
  return folder;
}

/**
 * Renames an existing module folder.
 *
 * 기존 모듈 폴더의 이름을 변경합니다.
 */
export async function renameModuleFolder(
  id: string,
  name: string,
): Promise<void> {
  const nextFolders = moduleState.folders.map((f) =>
    f.id === id ? { ...f, name } : f,
  );
  const sql = await getSqlStorage();
  await sql.setting.set("moduleFolders", nextFolders);
  moduleState.folders = nextFolders;
}

/**
 * Removes a module folder and ungroups any modules inside it.
 *
 * 모듈 폴더를 삭제하고 안의 모듈들을 그룹 해제합니다.
 */
export async function removeModuleFolder(id: string): Promise<void> {
  const sql = await getSqlStorage();
  for (const mod of getModulesInFolder(id)) {
    await sql.module.update(mod.id, { folderId: undefined });
  }
  const nextFolders = moduleState.folders.filter((f) => f.id !== id);
  const nextOrder = moduleState.order.filter((k) => k !== `folder:${id}`);
  await sql.setting.set("moduleFolders", nextFolders);
  await sql.setting.set("moduleOrder", nextOrder);
  await refreshModulesFromStorage(sql);
}

/**
 * Creates a new module sandbox group.
 *
 * 새 모듈 샌드박스 그룹을 생성합니다.
 */
export async function addModuleSandboxGroup(
  name: string,
  options?: { subModel?: string; position?: { x: number; y: number } },
): Promise<ModuleSandboxGroup> {
  const group: ModuleSandboxGroup = {
    id: v4(),
    name,
    members: [],
    subModel: options?.subModel,
    position: options?.position,
  };
  const nextGroups = [...moduleState.sandboxGroups, group];
  const sql = await getSqlStorage();
  await sql.setting.set("moduleSandboxGroups", nextGroups);
  moduleState.sandboxGroups = nextGroups;
  return group;
}

/**
 * Updates properties of an existing sandbox group and resynchronizes the
 * active module list so enabled members stay hydrated.
 *
 * 기존 샌드박스 그룹의 속성을 업데이트하고 활성 모듈 목록을 재동기화하여
 * 활성 멤버가 로드된 상태를 유지합니다.
 */
export async function updateModuleSandboxGroup(
  id: string,
  patch: Partial<Omit<ModuleSandboxGroup, "id">>,
): Promise<void> {
  const nextGroups = moduleState.sandboxGroups.map((g) =>
    g.id === id ? { ...g, ...patch } : g,
  );
  const sql = await getSqlStorage();
  syncGeneration += 1;
  moduleState.sandboxGroups = nextGroups;
  await sql.setting.set("moduleSandboxGroups", nextGroups);
  await applyActiveModuleSync(sql);
}

/**
 * Deletes a sandbox group.
 *
 * 샌드박스 그룹을 삭제합니다.
 */
export async function removeModuleSandboxGroup(id: string): Promise<void> {
  const nextGroups = moduleState.sandboxGroups.filter((g) => g.id !== id);
  const sql = await getSqlStorage();
  syncGeneration += 1;
  moduleState.sandboxGroups = nextGroups;
  await sql.setting.set("moduleSandboxGroups", nextGroups);
  await applyActiveModuleSync(sql);
}

/**
 * Adds a module to a sandbox group and synchronizes the active module list so
 * the new enabled member is fully loaded.
 *
 * 모듈을 샌드박스 그룹에 추가하고 활성 모듈 목록을 동기화하여 새로
 * 추가된 활성 멤버가 완전히 로드되도록 합니다.
 */
export async function addModuleToSandbox(
  groupId: string,
  moduleId: string,
): Promise<void> {
  const nextGroups = moduleState.sandboxGroups.map((g) =>
    g.id === groupId
      ? {
          ...g,
          members: [
            ...g.members,
            { instanceId: v4(), moduleId, enabled: true },
          ],
        }
      : g,
  );
  const sql = await getSqlStorage();
  syncGeneration += 1;
  moduleState.sandboxGroups = nextGroups;
  await sql.setting.set("moduleSandboxGroups", nextGroups);
  await applyActiveModuleSync(sql);
}

/**
 * Removes a member instance or module ID from a sandbox group and
 * resynchronizes the active module list.
 *
 * 샌드박스 그룹에서 멤버 인스턴스 또는 모듈 ID를 제거하고 활성 모듈
 * 목록을 재동기화합니다.
 */
export async function removeModuleFromSandbox(
  groupId: string,
  instanceOrModuleId: string,
): Promise<void> {
  const nextGroups = moduleState.sandboxGroups.map((g) =>
    g.id === groupId
      ? {
          ...g,
          members: g.members.filter(
            (m) =>
              m.instanceId !== instanceOrModuleId &&
              m.moduleId !== instanceOrModuleId,
          ),
        }
      : g,
  );
  const sql = await getSqlStorage();
  syncGeneration += 1;
  moduleState.sandboxGroups = nextGroups;
  await sql.setting.set("moduleSandboxGroups", nextGroups);
  await applyActiveModuleSync(sql);
}

/**
 * Sets whether a sandbox group member is marked as a dependency-only lorebook
 * provider and persists the updated sandbox groups.
 *
 * 샌드박스 그룹 멤버의 의존성 전용(로어북 제공 전용) 여부를 설정하고
 * 갱신된 샌드박스 그룹을 저장합니다.
 *
 * @param groupId - Sandbox group identifier. / 샌드박스 그룹 식별자.
 * @param instanceId - Member instance identifier. / 멤버 인스턴스 식별자.
 * @param dependency - Whether the member acts only as a dependency. / 의존성 전용 여부.
 */
export async function setSandboxMemberDependency(
  groupId: string,
  instanceId: string,
  dependency: boolean,
): Promise<void> {
  const nextGroups = moduleState.sandboxGroups.map((g) => {
    if (g.id !== groupId) {
      return g;
    }
    return {
      ...g,
      members: g.members.map((m) => {
        if (m.instanceId !== instanceId) {
          return m;
        }
        if (dependency) {
          return { ...m, dependency: true };
        }
        const { dependency: _removed, ...rest } = m;
        return rest;
      }),
    };
  });
  const sql = await getSqlStorage();
  syncGeneration += 1;
  moduleState.sandboxGroups = nextGroups;
  await sql.setting.set("moduleSandboxGroups", nextGroups);
  await applyActiveModuleSync(sql);
}

onStorageChanged("module", () => {
  return refreshModulesFromStorage();
});