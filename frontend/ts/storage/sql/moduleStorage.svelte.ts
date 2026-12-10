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

const MODULE_LIST_KEYS = [
  "name",
  "description",
  "lorebook",
  "regex",
  "cjs",
  "trigger",
  "lowLevelAccess",
  "hideIcon",
  "backgroundEmbedding",
  "assets",
  "namespace",
  "customModuleToggle",
  "mcp",
  "icon",
  "folderId",
  "subModel",
  "subModelRequestRules",
] as const;

/**
 * Loads all modules and module-organization settings directly from SQL storage.
 *
 * Uses paged `module.list(options, ...keys)` reads instead of per-module
 * `module.read(id)` calls to avoid N+1 RPC storms on startup and refresh.
 * SQL 저장소에서 전체 모듈 목록과 모듈 정리 설정을 직접 불러옵니다. 시작 및
 * 갱신 시 N+1 RPC 폭주를 막기 위해 개별 `module.read(id)` 대신 페이지 단위
 * `module.list(options, ...keys)` 호출을 사용합니다.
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
    sql.module.list({ offset: 0, limit: PAGE_SIZE }, ...MODULE_LIST_KEYS),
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
      ...MODULE_LIST_KEYS,
    );
  }

  moduleState.list = loadedModules;
  moduleState.enabledModules = Array.isArray(settings.get("enabledModules"))
    ? (settings.get("enabledModules") as string[])
    : [];
  moduleState.folders = Array.isArray(settings.get("moduleFolders"))
    ? (settings.get("moduleFolders") as ModuleFolder[])
    : [];
  moduleState.order = Array.isArray(settings.get("moduleOrder"))
    ? (settings.get("moduleOrder") as string[])
    : [];
  moduleState.sandboxGroups = Array.isArray(settings.get("moduleSandboxGroups"))
    ? (settings.get("moduleSandboxGroups") as ModuleSandboxGroup[])
    : [];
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
  moduleState.enabledModules = next;
  const sql = await getSqlStorage();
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
  await refreshModulesFromStorage(sql);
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
  await refreshModulesFromStorage(sql);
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
  await refreshModulesFromStorage(sql);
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
  await refreshModulesFromStorage(sql);
}

/**
 * Deletes a sandbox group.
 */
export async function removeModuleSandboxGroup(id: string): Promise<void> {
  const nextGroups = moduleState.sandboxGroups.filter((g) => g.id !== id);
  const sql = await getSqlStorage();
  await sql.setting.set("moduleSandboxGroups", nextGroups);
  await refreshModulesFromStorage(sql);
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
  await refreshModulesFromStorage(sql);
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
  await refreshModulesFromStorage(sql);
}

onStorageChanged("module", () => {
  void refreshModulesFromStorage();
});
