import { v4 } from "uuid";
import type {
  ModuleFolder,
  ModuleSandboxGroup,
  RisuModule,
} from "@risuai/protocol/domain/modules.ts";
import type { ModuleUpdate } from "@risuai/protocol/domain/module.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { getSqlStorage } from "./sqlStorageFactory";
import { batchStorageNotifications } from "./storageEvents.svelte";

/**
 * Display-only projection of an installed module for management UI listings.
 * 관리 UI 목록용 설치 모듈 표시 전용 프로젝션입니다.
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

/**
 * Lists display-only catalog entries for all installed modules directly from SQL storage.
 * SQL 저장소에서 설치된 모든 모듈의 표시 전용 카탈로그 목록을 직접 조회합니다.
 *
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 * @returns Lightweight module catalog entries. 경량 모듈 카탈로그 항목 목록입니다.
 */
export async function listModuleCatalog(
  storage?: ISqlStorage,
): Promise<ModuleCatalogEntry[]> {
  const sql = storage ?? (await getSqlStorage());
  const total = await sql.module.count();
  if (total === 0) return [];
  const rows = await sql.module.list(
    { offset: 0, limit: total },
    ...CATALOG_KEYS,
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    namespace: row.namespace,
    folderId: row.folderId,
    hideIcon: row.hideIcon,
    icon: row.icon,
    mcp: row.mcp,
    subModel: row.subModel,
    lowLevelAccess: row.lowLevelAccess,
    subModelRequestRules: row.subModelRequestRules,
  }));
}

/**
 * Loads a single full module record by ID directly from SQL storage.
 * ID로 단일 모듈의 전체 레코드를 SQL 저장소에서 직접 로드합니다.
 *
 * @param id - Module ID to read. 조회할 모듈 ID입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 * @returns Full module or `null` if missing. 전체 모듈 객체이며 없으면 `null`입니다.
 */
export async function loadModuleById(
  id: string,
  storage?: ISqlStorage,
): Promise<RisuModule | null> {
  const sql = storage ?? (await getSqlStorage());
  try {
    const { position: _position, ...module } = await sql.module.read(id);
    return module;
  } catch {
    return null;
  }
}

/**
 * Loads full module records for the specified IDs directly from SQL storage.
 * 지정한 ID 목록의 전체 모듈 레코드를 SQL 저장소에서 직접 로드합니다.
 *
 * @param ids - Module IDs to load. 로드할 모듈 ID 목록입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 * @returns Loaded modules in input order (missing IDs omitted). 입력 순서대로 로드된 모듈 목록입니다(없는 ID 제외).
 */
export async function loadModulesByIds(
  ids: readonly string[],
  storage?: ISqlStorage,
): Promise<RisuModule[]> {
  const sql = storage ?? (await getSqlStorage());
  const uniqueIds = [...new Set(ids.filter(Boolean))];
  const result: RisuModule[] = [];
  for (const id of uniqueIds) {
    const mod = await loadModuleById(id, sql);
    if (mod) result.push(mod);
  }
  return result;
}

/**
 * Installs a new module into SQL storage and appends it to root module ordering.
 * 새 모듈을 SQL 저장소에 설치하고 루트 모듈 순서에 추가합니다.
 *
 * @param module - Module definition to install. 설치할 모듈 정의입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 * @returns Installed module ID. 설치된 모듈 ID입니다.
 */
export async function installModule(
  module: RisuModule,
  storage?: ISqlStorage,
): Promise<string> {
  const sql = storage ?? (await getSqlStorage());
  return batchStorageNotifications(async () => {
    const created = await sql.module.create(module.name || "Untitled Module");
    const { id: _ignoredId, ...patch } = module;
    await created.update(patch);
    const currentOrder = (await sql.setting.get("moduleOrder")) ?? [];
    if (!currentOrder.includes(created.id)) {
      await sql.setting.set("moduleOrder", [...currentOrder, created.id]);
    }
    return created.id;
  });
}

/**
 * Updates fields on an existing module in SQL storage.
 * SQL 저장소의 기존 모듈 필드를 업데이트합니다.
 *
 * @param id - Module ID to update. 업데이트할 모듈 ID입니다.
 * @param patch - Partial module fields to write. 저장할 부분 모듈 필드입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 */
export async function updateModule(
  id: string,
  patch: ModuleUpdate,
  storage?: ISqlStorage,
): Promise<void> {
  const sql = storage ?? (await getSqlStorage());
  await sql.module.update(id, patch);
}

/**
 * Removes a module from SQL storage and cleans up enabled/order/sandbox references.
 * SQL 저장소에서 모듈을 삭제하고 활성화 목록·순서·샌드박스 참조를 정리합니다.
 *
 * @param id - Module ID to remove. 삭제할 모듈 ID입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 */
export async function removeModule(
  id: string,
  storage?: ISqlStorage,
): Promise<void> {
  const sql = storage ?? (await getSqlStorage());
  await batchStorageNotifications(async () => {
    await sql.module.delete(id);
    const settings = await sql.setting.getMany([
      "enabledModules",
      "moduleOrder",
      "moduleSandboxGroups",
    ]);
    const enabled = (settings.enabledModules ?? []).filter((x) => x !== id);
    await sql.setting.set("enabledModules", enabled);
    if (settings.moduleOrder) {
      await sql.setting.set(
        "moduleOrder",
        settings.moduleOrder.filter((x) => x !== id),
      );
    }
    if (settings.moduleSandboxGroups) {
      const nextGroups = settings.moduleSandboxGroups.map((group) => ({
        ...group,
        members: group.members.filter((member) => member.moduleId !== id),
      }));
      await sql.setting.set("moduleSandboxGroups", nextGroups);
    }
  });
}

/**
 * Replaces the globally enabled module ID list in SQL storage.
 * SQL 저장소의 전역 활성화 모듈 ID 목록을 교체합니다.
 *
 * @param ids - Module IDs to enable globally. 전역으로 활성화할 모듈 ID 목록입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 */
export async function setEnabledModules(
  ids: string[],
  storage?: ISqlStorage,
): Promise<void> {
  const sql = storage ?? (await getSqlStorage());
  await sql.setting.set("enabledModules", [...new Set(ids)]);
}

/**
 * Toggles global enablement for a single module ID in SQL storage.
 * SQL 저장소에서 단일 모듈 ID의 전역 활성화 상태를 토글합니다.
 *
 * @param id - Module ID to toggle. 토글할 모듈 ID입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 * @returns Whether the module is now enabled. 토글 후 활성화 여부입니다.
 */
export async function toggleModule(
  id: string,
  storage?: ISqlStorage,
): Promise<boolean> {
  const sql = storage ?? (await getSqlStorage());
  const current = (await sql.setting.get("enabledModules")) ?? [];
  const exists = current.includes(id);
  const next = exists ? current.filter((x) => x !== id) : [...current, id];
  await sql.setting.set("enabledModules", next);
  return !exists;
}

/**
 * Builds ordered root-level module/folder items from catalog, folders, and order settings.
 * 카탈로그, 폴더, 정렬 순서 설정으로부터 루트 레벨 모듈/폴더 목록을 구성합니다.
 *
 * @param catalog - Installed module catalog entries. 설치된 모듈 카탈로그 항목 목록입니다.
 * @param folders - Module folders. 모듈 폴더 목록입니다.
 * @param order - Root item ordering array (folder IDs and ungrouped module IDs). 루트 항목 순서 배열입니다.
 * @returns Ordered root items for rendering. 렌더링용 정렬된 루트 항목 목록입니다.
 */
export function buildModuleRootItems(
  catalog: readonly ModuleCatalogEntry[],
  folders: readonly ModuleFolder[],
  order: readonly string[],
): ModuleRootItem[] {
  const folderMap = new Map<string, ModuleFolder>();
  for (const folder of folders) {
    folderMap.set(folder.id, folder);
  }
  const modulesByFolder = new Map<string, ModuleCatalogEntry[]>();
  const rootModules = new Map<string, ModuleCatalogEntry>();
  for (const mod of catalog) {
    if (mod.folderId && folderMap.has(mod.folderId)) {
      const list = modulesByFolder.get(mod.folderId) ?? [];
      list.push(mod);
      modulesByFolder.set(mod.folderId, list);
    } else {
      rootModules.set(mod.id, mod);
    }
  }

  const items: ModuleRootItem[] = [];
  const seen = new Set<string>();
  for (const id of order) {
    if (seen.has(id)) continue;
    const folder = folderMap.get(id);
    if (folder) {
      seen.add(id);
      items.push({
        type: "folder",
        folder,
        modules: modulesByFolder.get(folder.id) ?? [],
      });
      continue;
    }
    const mod = rootModules.get(id);
    if (mod) {
      seen.add(id);
      items.push({ type: "module", module: mod });
    }
  }
  for (const folder of folders) {
    if (!seen.has(folder.id)) {
      items.push({
        type: "folder",
        folder,
        modules: modulesByFolder.get(folder.id) ?? [],
      });
    }
  }
  for (const mod of rootModules.values()) {
    if (!seen.has(mod.id)) {
      items.push({ type: "module", module: mod });
    }
  }
  return items;
}

/**
 * Adds a new module folder and appends it to root ordering.
 * 새 모듈 폴더를 생성하고 루트 순서에 추가합니다.
 *
 * @param name - Display name for the new folder. 새 폴더의 표시 이름입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 * @returns Created folder object. 생성된 폴더 객체입니다.
 */
export async function addModuleFolder(
  name: string,
  storage?: ISqlStorage,
): Promise<ModuleFolder> {
  const sql = storage ?? (await getSqlStorage());
  const folder: ModuleFolder = { id: v4(), name, color: "" };
  await batchStorageNotifications(async () => {
    const settings = await sql.setting.getMany(["moduleFolders", "moduleOrder"]);
    await sql.setting.set("moduleFolders", [
      ...(settings.moduleFolders ?? []),
      folder,
    ]);
    await sql.setting.set("moduleOrder", [
      ...(settings.moduleOrder ?? []),
      folder.id,
    ]);
  });
  return folder;
}

/**
 * Renames an existing module folder.
 * 기존 모듈 폴더의 이름을 변경합니다.
 *
 * @param folderId - Folder ID to rename. 이름을 바꿀 폴더 ID입니다.
 * @param name - New folder name. 새 폴더 이름입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 */
export async function renameModuleFolder(
  folderId: string,
  name: string,
  storage?: ISqlStorage,
): Promise<void> {
  const sql = storage ?? (await getSqlStorage());
  const folders = (await sql.setting.get("moduleFolders")) ?? [];
  await sql.setting.set(
    "moduleFolders",
    folders.map((f) => (f.id === folderId ? { ...f, name } : f)),
  );
}

/**
 * Removes a module folder and clears `folderId` on modules inside it.
 * 모듈 폴더를 삭제하고 해당 폴더에 속한 모듈의 `folderId`를 해제합니다.
 *
 * @param folderId - Folder ID to delete. 삭제할 폴더 ID입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 */
export async function removeModuleFolder(
  folderId: string,
  storage?: ISqlStorage,
): Promise<void> {
  const sql = storage ?? (await getSqlStorage());
  await batchStorageNotifications(async () => {
    const catalog = await listModuleCatalog(sql);
    for (const mod of catalog) {
      if (mod.folderId === folderId) {
        await sql.module.update(mod.id, { folderId: undefined });
      }
    }
    const settings = await sql.setting.getMany(["moduleFolders", "moduleOrder"]);
    await sql.setting.set(
      "moduleFolders",
      (settings.moduleFolders ?? []).filter((f) => f.id !== folderId),
    );
    await sql.setting.set(
      "moduleOrder",
      (settings.moduleOrder ?? []).filter((id) => id !== folderId),
    );
  });
}

/**
 * Adds a new module sandbox group to root settings.
 * 루트 설정에 새 모듈 샌드박스 그룹을 추가합니다.
 *
 * @param name - Display name for the sandbox group. 샌드박스 그룹 표시 이름입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 * @returns Created sandbox group. 생성된 샌드박스 그룹입니다.
 */
export async function addModuleSandboxGroup(
  name: string,
  storage?: ISqlStorage,
): Promise<ModuleSandboxGroup> {
  const sql = storage ?? (await getSqlStorage());
  const group: ModuleSandboxGroup = {
    id: v4(),
    name,
    members: [],
  };
  const current = (await sql.setting.get("moduleSandboxGroups")) ?? [];
  await sql.setting.set("moduleSandboxGroups", [...current, group]);
  return group;
}
