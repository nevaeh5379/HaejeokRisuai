import type { ModuleFolder, RisuModule } from "@risuai/protocol/domain/modules.ts";

/** Fields of a module that the settings list UI needs. 설정 목록 UI에 필요한 모듈 필드입니다. */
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

/** One row of the module list root: either a folder with its modules or a loose module. 모듈 목록 루트의 한 행: 모듈 목록이 있는 폴더 또는 루트 모듈입니다. */
export type ModuleRootItem =
    | {
          type: "folder";
          folder: ModuleFolder;
          modules: ModuleCatalogEntry[];
      }
    | { type: "module"; module: ModuleCatalogEntry };

/** Column keys read from the module catalog. 모듈 카탈로그에서 읽는 열 키입니다. */
export const MODULE_CATALOG_KEYS = [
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
 * Groups catalog modules into folder buckets and root-level modules.
 * 카탈로그 모듈을 폴더 그룹과 루트 수준 모듈로 분류합니다.
 *
 * @param catalog - All modules to group. 분류할 전체 모듈입니다.
 * @param folders - Known folders. 알려진 폴더입니다.
 * @returns Folder map, per-folder module lists, and root modules. 폴더 맵, 폴더별 모듈 목록, 루트 모듈입니다.
 */
function groupCatalog(
    catalog: readonly ModuleCatalogEntry[],
    folders: readonly ModuleFolder[],
): {
    folderMap: Map<string, ModuleFolder>;
    modulesByFolder: Map<string, ModuleCatalogEntry[]>;
    rootModules: Map<string, ModuleCatalogEntry>;
} {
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
    return { folderMap, modulesByFolder, rootModules };
}

type GroupedCatalog = ReturnType<typeof groupCatalog>;

/**
 * Creates the root-list item for one folder.
 * 폴더 하나의 루트 목록 항목을 생성합니다.
 *
 * @param folder - Folder to wrap. 감쌀 폴더입니다.
 * @param modulesByFolder - Per-folder module lists. 폴더별 모듈 목록입니다.
 * @returns A folder root item. 폴더 루트 항목입니다.
 */
function folderItem(
    folder: ModuleFolder,
    modulesByFolder: Map<string, ModuleCatalogEntry[]>,
): ModuleRootItem {
    return {
        type: "folder",
        folder,
        modules: modulesByFolder.get(folder.id) ?? [],
    };
}

/**
 * Appends folders and modules in the stored display order.
 * 저장된 표시 순서대로 폴더와 모듈을 추가합니다.
 *
 * @param items - Output list. 출력 목록입니다.
 * @param order - Stored display order. 저장된 표시 순서입니다.
 * @param grouped - Grouped catalog. 분류된 카탈로그입니다.
 * @param seen - Ids already appended. 이미 추가된 ID입니다.
 */
function appendInOrder(
    items: ModuleRootItem[],
    order: readonly string[],
    grouped: GroupedCatalog,
    seen: Set<string>,
): void {
    for (const id of order) {
        if (seen.has(id)) continue;
        const folder = grouped.folderMap.get(id);
        if (folder) {
            seen.add(id);
            items.push(folderItem(folder, grouped.modulesByFolder));
            continue;
        }
        const mod = grouped.rootModules.get(id);
        if (mod) {
            seen.add(id);
            items.push({ type: "module", module: mod });
        }
    }
}

/**
 * Appends folders that are missing from the stored display order.
 * 저장된 표시 순서에 없는 폴더를 추가합니다.
 *
 * @param items - Output list. 출력 목록입니다.
 * @param folders - Known folders. 알려진 폴더입니다.
 * @param grouped - Grouped catalog. 분류된 카탈로그입니다.
 * @param seen - Ids already appended. 이미 추가된 ID입니다.
 */
function appendRemainingFolders(
    items: ModuleRootItem[],
    folders: readonly ModuleFolder[],
    grouped: GroupedCatalog,
    seen: Set<string>,
): void {
    for (const folder of folders) {
        if (!seen.has(folder.id)) {
            items.push(folderItem(folder, grouped.modulesByFolder));
        }
    }
}

/**
 * Appends modules that are missing from the stored display order.
 * 저장된 표시 순서에 없는 모듈을 추가합니다.
 *
 * @param items - Output list. 출력 목록입니다.
 * @param grouped - Grouped catalog. 분류된 카탈로그입니다.
 * @param seen - Ids already appended. 이미 추가된 ID입니다.
 */
function appendRemainingModules(
    items: ModuleRootItem[],
    grouped: GroupedCatalog,
    seen: Set<string>,
): void {
    for (const mod of grouped.rootModules.values()) {
        if (!seen.has(mod.id)) {
            items.push({ type: "module", module: mod });
        }
    }
}

/**
 * Builds the root-level module list items from catalog, folders, and order.
 * 카탈로그, 폴더, 순서로부터 루트 수준 모듈 목록 항목을 조립합니다.
 *
 * @param catalog - All modules. 전체 모듈입니다.
 * @param folders - Known folders. 알려진 폴더입니다.
 * @param order - Stored display order. 저장된 표시 순서입니다.
 * @returns Root list items. 루트 목록 항목입니다.
 */
export function buildModuleRootItems(
    catalog: readonly ModuleCatalogEntry[],
    folders: readonly ModuleFolder[],
    order: readonly string[],
): ModuleRootItem[] {
    const grouped = groupCatalog(catalog, folders);
    const seen = new Set<string>();
    const items: ModuleRootItem[] = [];
    appendInOrder(items, order, grouped, seen);
    appendRemainingFolders(items, folders, grouped, seen);
    appendRemainingModules(items, grouped, seen);
    return items;
}

/**
 * Checks whether one catalog entry matches the lowercased search query.
 * 카탈로그 항목 하나가 소문자 변환된 검색어와 일치하는지 확인합니다.
 *
 * @param entry - Catalog entry. 카탈로그 항목입니다.
 * @param query - Lowercased query. 소문자 변환된 검색어입니다.
 * @returns True when the entry matches. 일치하면 true입니다.
 */
function matchesQuery(entry: ModuleCatalogEntry, query: string): boolean {
    if (entry.name.toLowerCase().includes(query)) return true;
    return Boolean(entry.description) && entry.description.toLowerCase().includes(query);
}

/**
 * Filters root items by the lowercased search query, keeping folder context.
 * 소문자 변환된 검색어로 루트 항목을 필터링하고 폴더 컨텍스트를 유지합니다.
 *
 * @param items - Root list items. 루트 목록 항목입니다.
 * @param query - Lowercased query; empty disables filtering. 소문자 변환된 검색어이며, 비어 있으면 필터링 비활성화입니다.
 * @returns Filtered root list items. 필터링된 루트 목록 항목입니다.
 */
export function filterModuleRootItems(
    items: readonly ModuleRootItem[],
    query: string,
): ModuleRootItem[] {
    if (!query) return [...items];
    const result: ModuleRootItem[] = [];
    for (const item of items) {
        if (item.type === "folder") {
            const matchingModules = item.modules.filter((m) => matchesQuery(m, query));
            if (matchingModules.length > 0 || item.folder.name.toLowerCase().includes(query)) {
                result.push({
                    type: "folder",
                    folder: item.folder,
                    modules: matchingModules,
                });
            }
        } else if (matchesQuery(item.module, query)) {
            result.push(item);
        }
    }
    return result;
}