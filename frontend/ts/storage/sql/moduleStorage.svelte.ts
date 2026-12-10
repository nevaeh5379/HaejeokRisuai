import { v4 } from "uuid";
import type {
  ModuleFolder,
  ModuleSandboxGroup,
  RisuModule,
} from "@risuai/protocol/domain/modules.ts";
import type { ModuleUpdate } from "@risuai/protocol/domain/module.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { getSqlStorage, hasSqlStorage } from "./sqlStorageFactory";
import { notifyStorageChanged, onStorageChanged } from "./storageEvents.svelte";

export type ModuleRootItem =
  | { type: "folder"; folder: ModuleFolder; modules: RisuModule[] }
  | { type: "module"; module: RisuModule };

/**
 * Reactive read view of installed modules and their root organization settings.
 * All mutations persist directly through {@link ISqlStorage.module} and
 * {@link ISqlStorage.setting}.
 */
export const moduleState = $state<{
  list: RisuModule[];
  enabledModules: string[];
  folders: ModuleFolder[];
  order: string[];
  sandboxGroups: ModuleSandboxGroup[];
  loaded: boolean;
}>({
  list: [],
  enabledModules: [],
  folders: [],
  order: [],
  sandboxGroups: [],
  loaded: false,
});

function toModuleUpdate(module: RisuModule): ModuleUpdate {
  const { id: _id, ...rest } = module;
  return rest;
}

const MODULE_SUMMARY_KEYS = [
  "name",
  "description",
  "namespace",
  "folderId",
  "hideIcon",
  "icon",
  "mcp",
  "subModel",
  "lowLevelAccess",
] as const;

const loadedDetailIds = new Set<string>();
const inFlightLoads = new Map<string, Promise<RisuModule | undefined>>();
let contextActiveRefs: string[] = [];

function resolveModuleIdsFromList(
  list: RisuModule[],
  refs: Iterable<string>,
): string[] {
  const refSet = new Set<string>();
  for (const ref of refs) {
    if (ref) refSet.add(ref);
  }
  if (refSet.size === 0) return [];
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const mod of list) {
    if (
      !seen.has(mod.id) &&
      (refSet.has(mod.id) || (mod.namespace && refSet.has(mod.namespace)))
    ) {
      seen.add(mod.id);
      ids.push(mod.id);
    }
  }
  return ids;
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

function toSummaryModule(mod: RisuModule): RisuModule {
  return {
    id: mod.id,
    name: mod.name,
    description: mod.description,
    namespace: mod.namespace,
    folderId: mod.folderId,
    hideIcon: mod.hideIcon,
    icon: mod.icon,
    mcp: mod.mcp,
    subModel: mod.subModel,
    lowLevelAccess: mod.lowLevelAccess,
  };
}

/**
 * Checks whether full details for a module are currently loaded in memory.
 *
 * 모듈의 전체 상세 데이터가 현재 메모리에 로드되어 있는지 확인합니다.
 *
 * @param id - Module identifier. 모듈 식별자입니다.
 */
export function isModuleDetailLoaded(id: string): boolean {
  return loadedDetailIds.has(id);
}

/**
 * Loads full fields for a single module on demand via {@link ISqlStorage.module.read}
 * and caches the hydrated record in {@link moduleState.list}.
 *
 * {@link ISqlStorage.module.read}를 통해 단일 모듈의 전체 필드를 온디맨드로
 * 불러오고 {@link moduleState.list}에 캐시합니다.
 *
 * @param id - Module ID to hydrate. 상세 정보를 불러올 모듈 ID입니다.
 * @param storage - Optional SQL storage instance; resolves singleton if omitted.
 *   선택적 SQL 저장소 인스턴스이며 생략 시 싱글톤을 사용합니다.
 * @returns Hydrated module, or `undefined` if not found.
 *   상세 로드된 모듈이며 존재하지 않으면 `undefined`를 반환합니다.
 */
export async function loadModuleById(
  id: string,
  storage?: ISqlStorage,
): Promise<RisuModule | undefined> {
  if (!id) return undefined;
  if (loadedDetailIds.has(id)) {
    return getModuleById(id);
  }
  const existing = inFlightLoads.get(id);
  if (existing) return existing;

  const task = (async () => {
    const sql = storage ?? (hasSqlStorage() ? await getSqlStorage() : null);
    if (!sql) return getModuleById(id);
    try {
      const fields = await sql.module.read(id);
      const hydrated = { ...fields, id } as RisuModule;
      const idx = moduleState.list.findIndex((m) => m.id === id);
      if (idx >= 0) {
        moduleState.list[idx] = hydrated;
      }
      loadedDetailIds.add(id);
      return hydrated;
    } catch {
      return undefined;
    } finally {
      inFlightLoads.delete(id);
    }
  })();

  inFlightLoads.set(id, task);
  return task;
}

/**
 * Ensures full module details are loaded for all given module IDs or namespaces.
 *
 * 주어진 모듈 ID 또는 네임스페이스 목록에 대해 전체 모듈 상세 데이터가
 * 메모리에 로드되도록 보장합니다.
 *
 * @param refs - Module IDs or namespaces to hydrate.
 *   로드할 모듈 ID 또는 네임스페이스 목록입니다.
 * @param storage - Optional SQL storage instance.
 *   선택적 SQL 저장소 인스턴스입니다.
 */
export async function ensureModulesLoaded(
  refs: Iterable<string>,
  storage?: ISqlStorage,
): Promise<void> {
  const targetIds = resolveModuleIdsFromList(moduleState.list, refs).filter(
    (id) => !loadedDetailIds.has(id),
  );
  if (targetIds.length === 0) return;

  const sql = storage ?? (hasSqlStorage() ? await getSqlStorage() : null);
  if (!sql) return;

  await Promise.all(targetIds.map((id) => loadModuleById(id, sql)));
}

/**
 * Updates the active context module references (chat, character, preset) and
 * hydrates any newly active modules while evicting inactive heavy fields.
 *
 * 활성 컨텍스트(채팅·캐릭터·프리셋) 모듈 참조를 갱신하여 새로 활성화된
 * 모듈을 상세 로드하고, 비활성화된 모듈의 무거운 필드는 메모리에서 정리합니다.
 *
 * @param refs - Active context module IDs or namespaces.
 *   활성 컨텍스트의 모듈 ID 또는 네임스페이스 목록입니다.
 * @param storage - Optional SQL storage instance.
 *   선택적 SQL 저장소 인스턴스입니다.
 */
export async function syncActiveContextModules(
  refs: Iterable<string>,
  storage?: ISqlStorage,
): Promise<void> {
  contextActiveRefs = Array.from(new Set(Array.from(refs).filter(Boolean)));
  await ensureModulesLoaded(contextActiveRefs, storage);

  const keepIds = new Set(
    resolveModuleIdsFromList(moduleState.list, [
      ...moduleState.enabledModules,
      ...collectEnabledSandboxModuleIds(moduleState.sandboxGroups),
      ...contextActiveRefs,
    ]),
  );

  for (let i = 0; i < moduleState.list.length; i++) {
    const mod = moduleState.list[i];
    if (loadedDetailIds.has(mod.id) && !keepIds.has(mod.id)) {
      moduleState.list[i] = toSummaryModule(mod);
      loadedDetailIds.delete(mod.id);
    }
  }
}

/**
 * Loads lightweight module summaries and organization settings from SQL storage,
 * then hydrates full details only for currently active modules.
 *
 * Uses paged `module.list(options, ...MODULE_SUMMARY_KEYS)` for metadata and
 * `module.read(id)` only for active modules (globally enabled, enabled sandbox
 * members, and active context modules) to keep startup payload and RAM low.
 * SQL 저장소에서 경량 모듈 요약 목록과 정리 설정을 불러온 뒤, 현재 활성화된
 * 모듈에 대해서만 상세 필드를 로드합니다. 초기 페이로드와 메모리 점유를 줄이기
 * 위해 메타데이터는 페이지 단위 `module.list`로, 본문은 활성 모듈(전역 활성,
 * 활성 샌드박스 멤버, 활성 컨텍스트 모듈)에 한해 `module.read(id)`로 조회합니다.
 *
 * @param storage - Optional SQL storage instance; resolves singleton if omitted.
 *   선택적 SQL 저장소 인스턴스이며 생략 시 싱글톤을 사용합니다.
 */
export async function refreshModulesFromStorage(
  storage?: ISqlStorage,
): Promise<void> {
  const sql = storage ?? (hasSqlStorage() ? await getSqlStorage() : null);
  if (!sql) return;

  const PAGE_SIZE = 100;
  const [settings, firstPage] = await Promise.all([
    sql.setting.getMany([
      "enabledModules",
      "moduleFolders",
      "moduleOrder",
      "moduleSandboxGroups",
    ]),
    sql.module.list({ offset: 0, limit: PAGE_SIZE }, ...MODULE_SUMMARY_KEYS),
  ]);

  const loadedModules: RisuModule[] = [];
  let page = firstPage;
  let offset = 0;
  for (;;) {
    for (const item of page) {
      const { position: _pos, ...mod } = item;
      loadedModules.push(mod as RisuModule);
    }
    if (page.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
    page = await sql.module.list(
      { offset, limit: PAGE_SIZE },
      ...MODULE_SUMMARY_KEYS,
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

  const activeIds = resolveModuleIdsFromList(loadedModules, [
    ...enabledModules,
    ...collectEnabledSandboxModuleIds(sandboxGroups),
    ...contextActiveRefs,
  ]);

  const nextLoadedDetailIds = new Set<string>();
  if (activeIds.length > 0) {
    const hydratedEntries = await Promise.all(
      activeIds.map(async (id) => {
        try {
          const fields = await sql.module.read(id);
          return [id, { ...fields, id } as RisuModule] as const;
        } catch {
          return null;
        }
      }),
    );
    const hydratedById = new Map<string, RisuModule>();
    for (const entry of hydratedEntries) {
      if (entry) {
        hydratedById.set(entry[0], entry[1]);
        nextLoadedDetailIds.add(entry[0]);
      }
    }
    for (let i = 0; i < loadedModules.length; i++) {
      const hydrated = hydratedById.get(loadedModules[i].id);
      if (hydrated) {
        loadedModules[i] = hydrated;
      }
    }
  }

  loadedDetailIds.clear();
  for (const id of nextLoadedDetailIds) {
    loadedDetailIds.add(id);
  }

  moduleState.list = loadedModules;
  moduleState.enabledModules = enabledModules;
  moduleState.folders = folders;
  moduleState.order = order;
  moduleState.sandboxGroups = sandboxGroups;
  moduleState.loaded = true;
}

/**
 * Looks up a module by ID from the current module list.
 *
 * @param id - Module identifier.
 */
export function getModuleById(id: string): RisuModule | undefined {
  return moduleState.list.find((m) => m.id === id);
}

/**
 * Returns modules belonging to a specific folder.
 *
 * @param folderId - Folder identifier.
 */
export function getModulesInFolder(folderId: string): RisuModule[] {
  return moduleState.list.filter((m) => m.folderId === folderId);
}

/**
 * Returns sanitized root ordering keys combining folders and ungrouped modules.
 *
 * @param rawOrder - Raw order list to sanitize.
 */
export function sanitizeModuleRootOrder(rawOrder: string[]): string[] {
  const validFolders = new Set(moduleState.folders.map((f) => f.id));
  const validUngrouped = new Set(
    moduleState.list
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

  for (const mod of moduleState.list) {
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
 * Builds the ordered root display items (folders with children + ungrouped modules).
 */
export function getModuleRootItems(): ModuleRootItem[] {
  const sanitized = sanitizeModuleRootOrder(moduleState.order);
  const folderMap = new Map(moduleState.folders.map((f) => [f.id, f]));
  const moduleMap = new Map(moduleState.list.map((m) => [m.id, m]));
  const items: ModuleRootItem[] = [];

  for (const key of sanitized) {
    if (key.startsWith("folder:")) {
      const folder = folderMap.get(key.slice("folder:".length));
      if (folder) {
        items.push({
          type: "folder",
          folder,
          modules: getModulesInFolder(folder.id),
        });
      }
    } else {
      const mod = moduleMap.get(key);
      if (mod) items.push({ type: "module", module: mod });
    }
  }
  return items;
}

async function persistModulePositions(
  sql: ISqlStorage,
  orderedModules: RisuModule[],
): Promise<void> {
  for (let pos = 0; pos < orderedModules.length; pos++) {
    await sql.module.move(orderedModules[pos].id, pos);
  }
}

function buildOrderedModulesFromRoot(order: string[]): RisuModule[] {
  const moduleMap = new Map(moduleState.list.map((m) => [m.id, m]));
  const added = new Set<string>();
  const next: RisuModule[] = [];

  for (const key of order) {
    if (key.startsWith("folder:")) {
      const folderId = key.slice("folder:".length);
      for (const mod of getModulesInFolder(folderId)) {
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
  for (const mod of moduleState.list) {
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
 * @param module - Module definition to install.
 */
export async function installModule(module: RisuModule): Promise<void> {
  const sql = await getSqlStorage();
  const existing = moduleState.list.find((m) => m.id === module.id);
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
 * @param modules - Modules to upsert.
 */
export async function upsertModules(modules: RisuModule[]): Promise<void> {
  const sql = await getSqlStorage();
  const existingIds = new Set(moduleState.list.map((m) => m.id));
  for (const mod of modules) {
    if (existingIds.has(mod.id)) {
      await sql.module.update(mod.id, toModuleUpdate(mod));
    } else {
      const created = await sql.module.create(mod.name);
      mod.id = created.id;
      await created.update(toModuleUpdate(mod));
    }
  }
  await refreshModulesFromStorage(sql);
}

/**
 * Updates an existing module directly in {@link ISqlStorage.module}.
 *
 * @param id - Target module ID.
 * @param module - Updated module contents.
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
 * @param id - Module ID to remove.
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
 * @param id - Module ID.
 * @param forceEnabled - Optional explicit enabled state.
 * @returns Resulting enabled state.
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
 * Replaces the list of globally enabled module IDs in SQL storage.
 *
 * @param ids - Enabled module IDs.
 */
export async function setEnabledModules(ids: string[]): Promise<void> {
  const next = [...ids];
  const sql = await getSqlStorage();
  await ensureModulesLoaded(next, sql);
  moduleState.enabledModules = next;
  await sql.setting.set("enabledModules", next);
  notifyStorageChanged("module");
}

/**
 * Moves a root item (folder or ungrouped module) to a new index.
 *
 * @param fromIndex - Source index.
 * @param toIndex - Target index.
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
 * Reorders modules inside a folder and persists positions to SQL storage.
 *
 * @param folderId - Owning folder ID.
 * @param moduleIds - Desired order of module IDs inside the folder.
 */
export async function reorderFolderModules(
  folderId: string,
  moduleIds: string[],
): Promise<void> {
  const folderModules = getModulesInFolder(folderId);
  const moduleMap = new Map(folderModules.map((m) => [m.id, m]));
  const remaining = new Set(folderModules.map((m) => m.id));
  const ordered: RisuModule[] = [];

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
  const nextModules = moduleState.list.map((m) =>
    m.folderId === folderId ? ordered[insertIdx++] : m,
  );
  const sql = await getSqlStorage();
  await persistModulePositions(sql, nextModules);
  await refreshModulesFromStorage(sql);
}

/**
 * Moves a module into a folder or back to root, optionally at a specific index.
 *
 * @param moduleId - Module ID to move.
 * @param targetFolderId - Target folder ID, or `undefined` for root.
 * @param targetIndex - Optional position index within the target container.
 */
export async function moveModule(
  moduleId: string,
  targetFolderId: string | undefined,
  targetIndex?: number,
): Promise<void> {
  const mod = getModuleById(moduleId);
  if (!mod) throw new Error(`Module not found: ${moduleId}`);
  if (
    targetFolderId !== undefined &&
    !moduleState.folders.some((f) => f.id === targetFolderId)
  ) {
    throw new Error(`Module folder not found: ${targetFolderId}`);
  }

  const sql = await getSqlStorage();
  const previousFolderId = mod.folderId;
  mod.folderId = targetFolderId;
  await sql.module.update(moduleId, { folderId: targetFolderId });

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
    await persistModulePositions(sql, buildOrderedModulesFromRoot(order));
    await refreshModulesFromStorage(sql);
  } else {
    const order = moduleState.order.filter((k) => k !== moduleId);
    await sql.setting.set("moduleOrder", order);
    if (targetIndex !== undefined) {
      const folderIds = getModulesInFolder(targetFolderId)
        .filter((m) => m.id !== moduleId)
        .map((m) => m.id);
      const bounded = Math.max(0, Math.min(targetIndex, folderIds.length));
      folderIds.splice(bounded, 0, moduleId);
      await reorderFolderModules(targetFolderId, folderIds);
      return;
    }
    await persistModulePositions(sql, buildOrderedModulesFromRoot(order));
    await refreshModulesFromStorage(sql);
  }
}

/**
 * Creates a new module folder and persists to SQL storage.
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
 * Updates properties of an existing sandbox group.
 */
export async function updateModuleSandboxGroup(
  id: string,
  patch: Partial<Omit<ModuleSandboxGroup, "id">>,
): Promise<void> {
  const nextGroups = moduleState.sandboxGroups.map((g) =>
    g.id === id ? { ...g, ...patch } : g,
  );
  const sql = await getSqlStorage();
  await sql.setting.set("moduleSandboxGroups", nextGroups);
  moduleState.sandboxGroups = nextGroups;
  await ensureModulesLoaded(collectEnabledSandboxModuleIds(nextGroups), sql);
}

/**
 * Deletes a sandbox group.
 */
export async function removeModuleSandboxGroup(id: string): Promise<void> {
  const nextGroups = moduleState.sandboxGroups.filter((g) => g.id !== id);
  const sql = await getSqlStorage();
  await sql.setting.set("moduleSandboxGroups", nextGroups);
  moduleState.sandboxGroups = nextGroups;
}

/**
 * Adds a module to a sandbox group.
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
  await sql.setting.set("moduleSandboxGroups", nextGroups);
  moduleState.sandboxGroups = nextGroups;
  await ensureModulesLoaded([moduleId], sql);
}

/**
 * Removes a member instance or module ID from a sandbox group.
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
  await sql.setting.set("moduleSandboxGroups", nextGroups);
  moduleState.sandboxGroups = nextGroups;
}

onStorageChanged("module", () => {
  void refreshModulesFromStorage();
});
