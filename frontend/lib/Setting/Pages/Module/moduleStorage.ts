import { batchStorageNotifications } from "src/ts/storage/sql/storageEvents.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { v4 } from "uuid";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import type { ModuleFields, ModuleUpdate } from "@risuai/protocol/domain/module.ts";
import type { ModuleFolder, RisuModule } from "@risuai/protocol/domain/modules.ts";
import { MODULE_CATALOG_KEYS, type ModuleCatalogEntry } from "./moduleRootItems";

/**
 * Returns whether a module entry represents an MCP server rather than a regular module.
 * 모듈 항목이 일반 모듈이 아니라 MCP 서버를 나타내는지 반환함.
 *
 * @param entry - Module entry containing an optional `mcp` descriptor. 선택적 `mcp` 설명자를 포함한 모듈 항목.
 * @returns True when the entry is an MCP server. 항목이 MCP 서버이면 true.
 */
export function isMcpModule(entry: Pick<RisuModule, "mcp">): boolean {
    return Boolean(entry.mcp);
}

/**
 * Lists all modules with only the catalog fields used by the settings UI.
 * 설정 UI에서 사용하는 카탈로그 필드만으로 모든 모듈을 조회함.
 *
 * @param storage - Optional SQL storage handle. 선택적 SQL 저장소 핸들.
 * @returns Catalog entries in storage order. 저장소 순서의 카탈로그 항목.
 */
export async function listModuleCatalog(storage?: ISqlStorage): Promise<ModuleCatalogEntry[]> {
    const sql = storage ?? (await getSqlStorage());
    const total = await sql.module.count();
    if (total === 0) return [];
    const rows = await sql.module.list(
        { offset: 0, limit: total },
        ...MODULE_CATALOG_KEYS,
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
 * Lists regular (non-MCP) modules with only the catalog fields used by the settings UI.
 * 설정 UI에서 사용하는 카탈로그 필드만으로 일반(비-MCP) 모듈을 조회함.
 *
 * @param storage - Optional SQL storage handle. 선택적 SQL 저장소 핸들.
 * @returns Non-MCP catalog entries in storage order. 저장소 순서의 비-MCP 카탈로그 항목.
 */
export async function listStandardModuleCatalog(
    storage?: ISqlStorage,
): Promise<ModuleCatalogEntry[]> {
    const catalog = await listModuleCatalog(storage);
    return catalog.filter((entry) => !isMcpModule(entry));
}

/**
 * Lists MCP server entries with only the catalog fields used by the settings UI.
 * 설정 UI에서 사용하는 카탈로그 필드만으로 MCP 서버 항목을 조회함.
 *
 * @param storage - Optional SQL storage handle. 선택적 SQL 저장소 핸들.
 * @returns MCP catalog entries in storage order. 저장소 순서의 MCP 카탈로그 항목.
 */
export async function listMcpModuleCatalog(
    storage?: ISqlStorage,
): Promise<ModuleCatalogEntry[]> {
    const catalog = await listModuleCatalog(storage);
    return catalog.filter(isMcpModule);
}

/**
 * Copies a stored module row into a plain RisuModule without the list position.
 * 저장된 모듈 행을 목록 위치 필드 없는 일반 RisuModule로 복사함.
 *
 * @param fields - Full stored module fields. 저장된 전체 모듈 필드.
 * @returns A plain module value. 일반 모듈 값.
 */
export function toRisuModule(fields: ModuleFields): RisuModule {
    return {
        name: fields.name,
        description: fields.description,
        lorebook: fields.lorebook,
        regex: fields.regex,
        cjs: fields.cjs,
        trigger: fields.trigger,
        id: fields.id,
        lowLevelAccess: fields.lowLevelAccess,
        hideIcon: fields.hideIcon,
        backgroundEmbedding: fields.backgroundEmbedding,
        assets: fields.assets,
        namespace: fields.namespace,
        customModuleToggle: fields.customModuleToggle,
        mcp: fields.mcp,
        icon: fields.icon,
        folderId: fields.folderId,
        subModel: fields.subModel,
        subModelRequestRules: fields.subModelRequestRules
    };
}

/**
 * Reads one module by ID, returning null when it cannot be loaded.
 * ID로 모듈 하나를 읽으며, 불러올 수 없으면 null을 반환함.
 *
 * @param id - Module ID. 모듈 ID.
 * @param storage - Optional SQL storage handle. 선택적 SQL 저장소 핸들.
 * @returns The module without position, or null. 위치가 제거된 모듈, 실패 시 null.
 */
export async function loadModuleById(
    id: string,
    storage?: ISqlStorage,
): Promise<RisuModule | null> {
    const sql = storage ?? (await getSqlStorage());
    try {
        const fields = await sql.module.read(id);
        return toRisuModule(fields);
    } catch {
        return null;
    }
}

/**
 * Builds the update patch for a module value, excluding the ID field.
 * ID 필드를 제외한 모듈 값의 업데이트 패치를 생성함.
 *
 * @param module - Module value to patch. 패치할 모듈 값.
 * @returns The update patch. 업데이트 패치.
 */
export function toModuleUpdate(module: RisuModule): ModuleUpdate {
    return {
        name: module.name,
        description: module.description,
        lorebook: module.lorebook,
        regex: module.regex,
        cjs: module.cjs,
        trigger: module.trigger,
        lowLevelAccess: module.lowLevelAccess,
        hideIcon: module.hideIcon,
        backgroundEmbedding: module.backgroundEmbedding,
        assets: module.assets,
        namespace: module.namespace,
        customModuleToggle: module.customModuleToggle,
        mcp: module.mcp,
        icon: module.icon,
        folderId: module.folderId,
        subModel: module.subModel,
        subModelRequestRules: module.subModelRequestRules
    };
}

/**
 * Installs a module record and appends it to the module order setting.
 * 모듈 기록을 설치하고 모듈 순서 설정에 추가함.
 *
 * @param module - Module value to install. 설치할 모듈 값.
 * @param storage - Optional SQL storage handle. 선택적 SQL 저장소 핸들.
 * @returns The new module ID. 새 모듈 ID.
 */
export async function installModule(
    module: RisuModule,
    storage?: ISqlStorage,
): Promise<string> {
    const sql = storage ?? (await getSqlStorage());
    return batchStorageNotifications(async () => {
        const created = await sql.module.create(module.name || "Untitled Module");
        await created.update(toModuleUpdate(module));
        const currentOrder = (await sql.setting.get("moduleOrder")) ?? [];
        if (!currentOrder.includes(created.id)) {
            await sql.setting.set("moduleOrder", [...currentOrder, created.id]);
        }
        return created.id;
    });
}

/**
 * Updates one module record.
 * 모듈 기록 하나를 업데이트함.
 *
 * @param id - Module ID. 모듈 ID.
 * @param patch - Fields to update. 업데이트할 필드.
 * @param storage - Optional SQL storage handle. 선택적 SQL 저장소 핸들.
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
 * Deletes a module and cleans it from enabled, order, and sandbox settings.
 * 모듈을 삭제하고 활성화, 순서, 샌드박스 설정에서 정리함.
 *
 * @param id - Module ID. 모듈 ID.
 * @param storage - Optional SQL storage handle. 선택적 SQL 저장소 핸들.
 */
export async function removeModule(id: string, storage?: ISqlStorage): Promise<void> {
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
 * Toggles a module ID in the enabled-modules setting.
 * 활성화된 모듈 설정에서 모듈 ID를 토글함.
 *
 * @param id - Module ID. 모듈 ID.
 * @param storage - Optional SQL storage handle. 선택적 SQL 저장소 핸들.
 * @returns True when the module became enabled. 활성화 전환 시 true.
 */
export async function toggleModule(id: string, storage?: ISqlStorage): Promise<boolean> {
    const sql = storage ?? (await getSqlStorage());
    const current = (await sql.setting.get("enabledModules")) ?? [];
    const exists = current.includes(id);
    const next = exists ? current.filter((x) => x !== id) : [...current, id];
    await sql.setting.set("enabledModules", next);
    return !exists;
}

/**
 * Persists a complete module position order by moving each record to its index.
 * 각 모듈 기록을 해당 인덱스로 이동해 전체 모듈 위치 순서를 저장함.
 *
 * @param orderedIds - Module IDs in desired position order. 원하는 위치 순서의 모듈 ID 목록.
 */
export async function reorderModulePositions(orderedIds: string[]): Promise<void> {
    const sql = await getSqlStorage();
    for (let i = 0; i < orderedIds.length; i += 1) {
        await sql.module.move(orderedIds[i], i);
    }
}

/**
 * Creates a module folder and appends it to the folder and order settings.
 * 모듈 폴더를 생성하고 폴더 및 순서 설정에 추가함.
 *
 * @param name - Folder display name. 폴더 표시 이름.
 * @param storage - Optional SQL storage handle. 선택적 SQL 저장소 핸들.
 * @returns The created folder. 생성된 폴더.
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
 * Renames one module folder.
 * 모듈 폴더 하나의 이름을 변경함.
 *
 * @param folderId - Folder ID. 폴더 ID.
 * @param name - New display name. 새 표시 이름.
 * @param storage - Optional SQL storage handle. 선택적 SQL 저장소 핸들.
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
 * Removes a module folder and moves its modules back to the root.
 * 모듈 폴더를 제거하고 소속 모듈을 루트로 이동함.
 *
 * @param folderId - Folder ID. 폴더 ID.
 * @param storage - Optional SQL storage handle. 선택적 SQL 저장소 핸들.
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