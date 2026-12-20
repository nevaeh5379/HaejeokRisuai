<script lang="ts">

  import { language } from "src/lang";

    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { batchStorageNotifications, trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { createCharacterFromLegacy } from "src/ts/plugins/legacyStorageBridge";
    import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
    import type { ModuleUpdate } from "@risuai/protocol/domain/module.ts";
    import { safeStructuredClone } from "src/ts/util/polyfill";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import ModuleMenu from "src/lib/Setting/Pages/Module/ModuleMenu.svelte";
    import ModuleSandboxGroups from "src/lib/Setting/Pages/Module/ModuleSandboxGroups.svelte";
import { exportModule, exportModuleLegacy, importModule, refreshModules } from "src/ts/process/modules/modules";
    import type { RisuModule, ModuleFolder } from "@risuai/protocol/domain/modules.ts";
    import { SquarePen, TrashIcon, Globe, Share2Icon, PlusIcon, HardDriveUpload, Waypoints, UserIcon, FolderPlus, FolderIcon, ChevronDown, ChevronRight, FolderInput, GripVertical } from "@lucide/svelte";
    import { v4 } from "uuid";
    import { tooltip } from "src/ts/gui/tooltip";
    import { alertConfirm, alertNormal, alertSelect, alertInput } from "src/ts/gui/alert";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import { onDestroy, tick } from "svelte";
    import { importMCPModule } from "src/ts/process/mcp/mcp";
    import { convertModuleToCharacter } from "src/ts/character/convert";
    import { checkCharOrder } from "src/ts/character/order";
    import { getModelInfo } from "src/ts/model/modellist";
    import { sortableOptions } from "src/ts/util/util";

    type ModuleCatalogEntry = Pick<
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

    type ModuleRootItem =
        | {
              type: "folder";
              folder: ModuleFolder;
              modules: ModuleCatalogEntry[];
          }
        | { type: "module"; module: ModuleCatalogEntry };

    const MODULE_CATALOG_KEYS = [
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

    async function listModuleCatalog(storage?: ISqlStorage): Promise<ModuleCatalogEntry[]> {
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

    async function loadModuleById(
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

    async function installModule(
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

    async function updateModule(
        id: string,
        patch: ModuleUpdate,
        storage?: ISqlStorage,
    ): Promise<void> {
        const sql = storage ?? (await getSqlStorage());
        await sql.module.update(id, patch);
    }

    async function removeModule(id: string, storage?: ISqlStorage): Promise<void> {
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

    async function toggleModule(id: string, storage?: ISqlStorage): Promise<boolean> {
        const sql = storage ?? (await getSqlStorage());
        const current = (await sql.setting.get("enabledModules")) ?? [];
        const exists = current.includes(id);
        const next = exists ? current.filter((x) => x !== id) : [...current, id];
        await sql.setting.set("enabledModules", next);
        return !exists;
    }

    function buildModuleRootItems(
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

    async function addModuleFolder(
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

    async function renameModuleFolder(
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

    async function removeModuleFolder(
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

    let tempModule:RisuModule = $state({
        name: '',
        description: '',
        id: v4(),
    })
    let mode = $state(0)
    let moduleTab = $state<'modules' | 'bundles'>('modules')
    let moduleSearch = $state('')
    let charConversionMode = $state(false)
    let openFolders = $state<Set<string>>(new Set())
    const appSettingsKeys = ["enableModuleSubModel"] as const;
    const appSettingsDefaults = { enableModuleSubModel: false };
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(appSettingsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(appSettingsKeys);
        },
    });
    const appSettings = $derived({ ...appSettingsDefaults, ...(settingsQuery.data ?? {}) });
    const moduleSettingKeys = ["enabledModules", "moduleFolders", "moduleOrder"] as const;
    const moduleQuery = createSqlQuery({
        domains: ["module"],
        query: async () => {
            trackSettingKeys(moduleSettingKeys);
            const sql = await getSqlStorage();
            const [catalog, settings] = await Promise.all([
                listModuleCatalog(sql),
                sql.setting.getMany(moduleSettingKeys),
            ]);
            return {
                catalog,
                enabledModules: settings.enabledModules ?? [],
                folders: settings.moduleFolders ?? [],
                order: settings.moduleOrder ?? [],
            };
        },
    });
    const presetQuery = createSqlQuery({
        domains: ["preset"],
        query: async () => {
            const sql = await getSqlStorage();
            const active = await sql.preset.active.get();
            if (active) {
                return { ...(await active.get("moduleIntergration")), id: active.id };
            }
            const first = await sql.preset.list({ offset: 0, limit: 1 });
            if (first.length === 0) return null;
            return {
                ...(await sql.preset.read(first[0].id, "moduleIntergration")),
                id: first[0].id,
            };
        },
    });
    let modules = $derived(moduleQuery.data?.catalog ?? [])
    let enabledModules = $derived(moduleQuery.data?.enabledModules ?? [])
    let moduleFolders = $derived(moduleQuery.data?.folders ?? [])
    let rootItems = $derived(buildModuleRootItems(modules, moduleFolders, moduleQuery.data?.order ?? []))
    let moduleIntergration = $derived(presetQuery.data?.moduleIntergration ?? "")

    /**
     * Persists a complete module position order by moving each record to its index.
     * 각 모듈 기록을 해당 인덱스로 이동해 전체 모듈 위치 순서를 저장합니다.
     *
     * @param orderedIds - Module IDs in desired position order. 원하는 위치 순서의 모듈 ID 목록입니다.
     */
    async function reorderModulePositions(orderedIds: string[]): Promise<void> {
        const sql = await getSqlStorage();
        for (let i = 0; i < orderedIds.length; i += 1) {
            await sql.module.move(orderedIds[i], i);
        }
    }

    /**
     * Reorders root-level module and folder items in the module order setting.
     * 모듈 순서 설정에서 루트 수준 모듈과 폴더 항목을 재정렬합니다.
     *
     * @param oldIndex - Current display index. 현재 표시 인덱스입니다.
     * @param newIndex - Target display index. 대상 표시 인덱스입니다.
     */
    async function moveModuleRootItem(oldIndex: number, newIndex: number): Promise<void> {
        const sql = await getSqlStorage();
        const order = rootItems.map((item) =>
            item.type === "folder" ? item.folder.id : item.module.id,
        );
        const [moved] = order.splice(oldIndex, 1);
        if (moved === undefined) return;
        order.splice(newIndex, 0, moved);
        await sql.setting.set("moduleOrder", order);
    }

    /**
     * Reorders modules within one folder while preserving other module positions.
     * 다른 모듈 위치를 유지하며 한 폴더 안의 모듈 순서를 재정렬합니다.
     *
     * @param folderId - Folder whose modules are reordered. 모듈 순서를 바꿀 폴더입니다.
     * @param orderedIds - Folder module IDs in desired order. 원하는 순서의 폴더 모듈 ID 목록입니다.
     */
    async function reorderFolderModules(folderId: string, orderedIds: string[]): Promise<void> {
        const allIds = modules.map((module) => module.id);
        const folderIds = new Set(
            modules.filter((module) => module.folderId === folderId).map((module) => module.id),
        );
        const slots = allIds
            .map((id, index) => (folderIds.has(id) ? index : -1))
            .filter((index) => index >= 0);
        const next = [...allIds];
        slots.forEach((slot, index) => {
            const id = orderedIds[index];
            if (id !== undefined) next[slot] = id;
        });
        await reorderModulePositions(next);
    }

    /**
     * Moves a module into a folder, out to the root, or to a new indexed position.
     * 모듈을 폴더로, 루트로, 또는 새 인덱스 위치로 이동합니다.
     *
     * @param moduleId - Module ID to move. 이동할 모듈 ID입니다.
     * @param folderId - Target folder ID, or undefined for root. 대상 폴더 ID이며 루트는 undefined입니다.
     * @param targetIndex - Optional target index. 선택적 대상 인덱스입니다.
     */
    async function moveModule(moduleId: string, folderId?: string, targetIndex?: number): Promise<void> {
        const sql = await getSqlStorage();
        const catalog = await listModuleCatalog(sql);
        const folderById = new Map(catalog.map((module) => [module.id, module.folderId]));
        const remainingIds = catalog
            .map((module) => module.id)
            .filter((id) => id !== moduleId);
        let desiredIds: string[];
        if (folderId) {
            const targetFolderIds = remainingIds.filter(
                (id) => folderById.get(id) === folderId,
            );
            const insertIndex = targetIndex === undefined
                ? targetFolderIds.length
                : Math.max(0, Math.min(targetIndex, targetFolderIds.length));
            let globalIndex: number;
            if (targetFolderIds.length === 0) {
                globalIndex = remainingIds.length;
            } else if (insertIndex === 0) {
                globalIndex = remainingIds.indexOf(targetFolderIds[0]);
            } else if (insertIndex >= targetFolderIds.length) {
                globalIndex =
                    remainingIds.indexOf(targetFolderIds[targetFolderIds.length - 1]) + 1;
            } else {
                globalIndex = remainingIds.indexOf(targetFolderIds[insertIndex]);
            }
            desiredIds = [...remainingIds];
            desiredIds.splice(globalIndex, 0, moduleId);
        } else {
            desiredIds = [...remainingIds, moduleId];
        }
        await sql.module.update(moduleId, { folderId });
        for (let i = 0; i < desiredIds.length; i += 1) {
            await sql.module.move(desiredIds[i], i);
        }
        const order = [...((await sql.setting.get("moduleOrder")) ?? [])].filter(
            (id) => id !== moduleId,
        );
        if (folderId) {
            await sql.setting.set("moduleOrder", order);
        } else {
            const insertAt = targetIndex === undefined
                ? order.length
                : Math.max(0, Math.min(targetIndex, order.length));
            order.splice(insertAt, 0, moduleId);
            await sql.setting.set("moduleOrder", order);
        }
    }

    let rootEle: HTMLDivElement | undefined = $state()
    let sorted = $state(0)
    let rootStb: any = null
    let folderStbMap = new Map<string, any>()
    let hoverFolderId: string | null = null
    let hoverFolderTimer: any = null
    let scrollPos = 0

    let displayItems = $derived.by(() => {
        const q = moduleSearch.trim().toLowerCase()
        if (!q) return rootItems
        const result: ModuleRootItem[] = []
        for (const item of rootItems) {
            if (item.type === 'folder') {
                const matchingModules = item.modules.filter((m) =>
                    m.name.toLowerCase().includes(q) ||
                    (m.description && m.description.toLowerCase().includes(q))
                )
                if (matchingModules.length > 0 || item.folder.name.toLowerCase().includes(q)) {
                    result.push({
                        type: 'folder',
                        folder: item.folder,
                        modules: matchingModules,
                    })
                }
            } else {
                if (
                    item.module.name.toLowerCase().includes(q) ||
                    (item.module.description && item.module.description.toLowerCase().includes(q))
                ) {
                    result.push(item)
                }
            }
        }
        return result
    })

    function toggleFolder(id: string) {
        const next = new Set(openFolders)
        if (next.has(id)) {
            next.delete(id)
        } else {
            next.add(id)
        }
        openFolders = next
    }

    async function createFolder() {
        const name = await alertInput(language.folderName)
        if (!name || name.trim() === '') return
        await addModuleFolder(name.trim())
    }

    async function renameFolder(folder: ModuleFolder) {
        const name = await alertInput(language.changeFolderName, undefined, folder.name)
        if (!name || name.trim() === '') return
        await renameModuleFolder(folder.id, name.trim())
    }

    async function removeFolder(folder: ModuleFolder) {
        const d = await alertConfirm(language.removeFolderConfirm)
        if (!d) return
        await removeModuleFolder(folder.id)
    }

    async function moveModuleToFolder(module: ModuleCatalogEntry) {
        const folders = moduleFolders
        if (folders.length === 0) {
            alertNormal(language.noFolder)
            return
        }
        const isInsideFolder = module.folderId !== undefined
        const options = isInsideFolder
            ? [language.removeFromFolder || language.noFolder, ...folders.map((f) => f.name)]
            : folders.map((f) => f.name)
        const sel = parseInt(await alertSelect(options))
        if (Number.isNaN(sel)) return
        if (isInsideFolder) {
            if (sel === 0) {
                await moveModule(module.id, undefined)
            } else {
                const folder = folders[sel - 1]
                if (folder) {
                    await moveModule(module.id, folder.id)
                }
            }
        } else {
            const folder = folders[sel]
            if (folder) {
                await moveModule(module.id, folder.id)
            }
        }
    }

    let isDragging = false
    let autoScrollRaf: number | null = null
    let autoScrollSpeed = 0
    let scrollTargetEl: HTMLElement | null = null
    let lastTouchX = 0
    let lastTouchY = 0

    function findScrollParent(el: HTMLElement | null | undefined): HTMLElement | null {
        let node = el?.parentElement ?? null
        while (node && node !== document.body && node !== document.documentElement) {
            const style = window.getComputedStyle(node)
            const overflowY = style.overflowY
            if (
                (overflowY === 'auto' || overflowY === 'scroll') &&
                node.scrollHeight > node.clientHeight
            ) {
                return node
            }
            node = node.parentElement
        }
        return (document.scrollingElement as HTMLElement) || document.documentElement
    }

    function autoScrollTick() {
        if (!isDragging || autoScrollSpeed === 0) {
            autoScrollRaf = null
            return
        }

        let scrolled = false
        if (rootEle && rootEle.scrollHeight > rootEle.clientHeight + 4) {
            if (autoScrollSpeed > 0 && rootEle.scrollTop + rootEle.clientHeight < rootEle.scrollHeight - 2) {
                rootEle.scrollTop += autoScrollSpeed
                scrolled = true
            } else if (autoScrollSpeed < 0 && rootEle.scrollTop > 2) {
                rootEle.scrollTop += autoScrollSpeed
                scrolled = true
            }
        }

        if (!scrolled) {
            if (!scrollTargetEl || !scrollTargetEl.isConnected) {
                scrollTargetEl = findScrollParent(rootEle)
            }
            if (scrollTargetEl) {
                scrollTargetEl.scrollTop += autoScrollSpeed
            }
        }

        try {
            const target = document.elementFromPoint(lastTouchX, lastTouchY)
            if (target) {
                target.dispatchEvent(new PointerEvent('pointermove', {
                    bubbles: true,
                    cancelable: true,
                    clientX: lastTouchX,
                    clientY: lastTouchY,
                }))
            }
        } catch {}

        autoScrollRaf = requestAnimationFrame(autoScrollTick)
    }

    function handlePointerMoveForScroll(e: PointerEvent | TouchEvent) {
        if (!isDragging) {
            stopAutoScroll()
            return
        }

        const touch = 'touches' in e && e.touches.length > 0 ? e.touches[0] : (e as PointerEvent)
        if (!touch || touch.clientY === undefined) return

        lastTouchX = touch.clientX
        lastTouchY = touch.clientY

        const clientY = touch.clientY
        const vh = window.innerHeight
        const threshold = 120

        let speed = 0

        // 1. Check relative to rootEle if rootEle has internal scroll
        if (rootEle && rootEle.scrollHeight > rootEle.clientHeight + 4) {
            const rect = rootEle.getBoundingClientRect()
            if (clientY > rect.bottom - 80 && clientY < rect.bottom + 60) {
                const ratio = Math.min(1, Math.max(0, (clientY - (rect.bottom - 80)) / 80))
                speed = Math.round(4 + ratio * 20)
            } else if (clientY < rect.top + 80 && clientY > rect.top - 60) {
                const ratio = Math.min(1, Math.max(0, (rect.top + 80 - clientY) / 80))
                speed = -Math.round(4 + ratio * 20)
            }
        }

        // 2. If not scrolling rootEle or rootEle is near edge, check viewport edges (for outer container)
        if (speed === 0) {
            if (clientY > vh - threshold) {
                const ratio = Math.min(1, Math.max(0, (clientY - (vh - threshold)) / threshold))
                speed = Math.round(4 + ratio * 20)
            } else if (clientY < threshold) {
                const ratio = Math.min(1, Math.max(0, (threshold - clientY) / threshold))
                speed = -Math.round(4 + ratio * 20)
            }
        }

        autoScrollSpeed = speed

        if (autoScrollSpeed !== 0 && !autoScrollRaf) {
            autoScrollRaf = requestAnimationFrame(autoScrollTick)
        }
    }

    function startAutoScroll() {
        stopAutoScroll()
        scrollTargetEl = findScrollParent(rootEle)
        window.addEventListener('pointermove', handlePointerMoveForScroll, { passive: true })
        window.addEventListener('touchmove', handlePointerMoveForScroll, { passive: true })
    }

    function stopAutoScroll() {
        if (autoScrollRaf) {
            cancelAnimationFrame(autoScrollRaf)
            autoScrollRaf = null
        }
        autoScrollSpeed = 0
        window.removeEventListener('pointermove', handlePointerMoveForScroll)
        window.removeEventListener('touchmove', handlePointerMoveForScroll)
    }

    const sortableMergedOptions = {
        ...sortableOptions,
        delay: 0,
        delayOnTouchOnly: false,
        touchStartThreshold: 3,
        scroll: true,
        scrollSensitivity: 100,
        scrollSpeed: 20,
        bubbleScroll: true,
        forceAutoScrollFallback: true,
    }

    function destroyRootSortable() {
        if (isDragging) return
        if (rootStb) {
            try { rootStb.destroy() } catch {}
            rootStb = null
        }
    }

    function destroySortable() {
        if (hoverFolderTimer) {
            clearTimeout(hoverFolderTimer)
            hoverFolderTimer = null
        }
        hoverFolderId = null
        if (isDragging) return
        destroyRootSortable()
        for (const stb of folderStbMap.values()) {
            try { stb.destroy() } catch {}
        }
        folderStbMap.clear()
    }

    const checkFolderHover = (event: any) => {
        if (event.related?.className?.indexOf?.('no-sort') !== -1) return false
        const folderEl = event.related?.closest?.('[data-folder-id]')
        if (folderEl) {
            const fId = folderEl.getAttribute('data-folder-id')
            if (fId && !openFolders.has(fId)) {
                if (hoverFolderId !== fId) {
                    if (hoverFolderTimer) clearTimeout(hoverFolderTimer)
                    hoverFolderId = fId
                    hoverFolderTimer = setTimeout(() => {
                        if (hoverFolderId === fId) {
                            const next = new Set(openFolders)
                            next.add(fId)
                            openFolders = next
                        }
                    }, 500)
                }
            }
        } else {
            if (hoverFolderTimer) {
                clearTimeout(hoverFolderTimer)
                hoverFolderTimer = null
            }
            hoverFolderId = null
        }
        return true
    }

    const handleSortEnd = async (evt: any) => {
        isDragging = false
        stopAutoScroll()
        if (hoverFolderTimer) {
            clearTimeout(hoverFolderTimer)
            hoverFolderTimer = null
        }
        hoverFolderId = null

        const fromEl: HTMLElement = evt.from
        const toEl: HTMLElement = evt.to
        const itemEl: HTMLElement = evt.item
        const oldIndex: number | undefined = evt.oldIndex
        const newIndex: number | undefined = evt.newIndex

        if (oldIndex === undefined || newIndex === undefined) return
        if (fromEl === toEl && oldIndex === newIndex) return

        scrollPos = rootEle?.scrollTop ?? 0

        if (fromEl === toEl) {
            if (fromEl === rootEle) {
                await moveModuleRootItem(oldIndex, newIndex)
            } else {
                const folderId = fromEl.getAttribute('data-folder-container-id')
                if (folderId) {
                    const fModules = modules.filter((module) => module.folderId === folderId)
                    const copy = fModules.map((m) => m.id)
                    const [moved] = copy.splice(oldIndex, 1)
                    if (moved !== undefined) {
                        copy.splice(newIndex, 0, moved)
                    }
                    await reorderFolderModules(folderId, copy)
                }
            }
        } else {
            const moduleId = itemEl.getAttribute('data-module-id')
            if (itemEl.parentNode) {
                itemEl.remove()
            }
            if (!moduleId) return

            if (toEl === rootEle) {
                await moveModule(moduleId, undefined, newIndex)
            } else {
                const targetFolderId = toEl.getAttribute('data-folder-container-id')
                if (targetFolderId) {
                    await moveModule(moduleId, targetFolderId, newIndex)
                }
            }
        }
        sorted += 1
    }

    function folderSortable(node: HTMLElement, folderId: string) {
        let stb: any = null
        let cancelled = false

        import('sortablejs').then(({ default: Sortable }) => {
            if (cancelled || !node) return
            stb = Sortable.create(node, {
                ...sortableMergedOptions,
                handle: '.module-drag-handle',
                draggable: '.sortable-item',
                animation: 150,
                group: {
                    name: 'modules-group',
                    pull: true,
                    put: (to: any, from: any, dragEl: HTMLElement) => {
                        return dragEl.getAttribute('data-item-type') !== 'folder'
                    },
                },
                onStart: () => {
                    isDragging = true
                    startAutoScroll()
                },
                onMove: checkFolderHover,
                onEnd: handleSortEnd,
            })
            folderStbMap.set(folderId, stb)
        })

        return {
            destroy() {
                cancelled = true
                if (stb) {
                    try { stb.destroy() } catch {}
                }
                folderStbMap.delete(folderId)
            }
        }
    }

    $effect(() => {
        const _search = moduleSearch
        const _sorted = sorted
        const _ele = rootEle

        if (!_ele || _search !== '') {
            if (!isDragging) destroySortable()
            return
        }

        let cancelled = false
        tick().then(async () => {
            if (cancelled || !_ele || moduleSearch !== '' || isDragging) return
            destroyRootSortable()
            const { default: Sortable } = await import('sortablejs')
            if (cancelled || !_ele || moduleSearch !== '' || isDragging) return

            if (scrollPos > 0) {
                _ele.scrollTop = scrollPos
            }

            rootStb = Sortable.create(_ele, {
                ...sortableMergedOptions,
                handle: '.root-drag-handle',
                draggable: '.sortable-item',
                animation: 150,
                group: {
                    name: 'modules-group',
                    pull: (to: any, from: any, dragEl: HTMLElement) => {
                        if (dragEl.getAttribute('data-item-type') === 'folder') {
                            return to.el === _ele
                        }
                        return true
                    },
                    put: (to: any, from: any, dragEl: HTMLElement) => {
                        return true
                    },
                },
                onStart: () => {
                    isDragging = true
                    startAutoScroll()
                },
                onMove: checkFolderHover,
                onEnd: handleSortEnd,
            })
        })

        return () => {
            cancelled = true
            if (!isDragging) destroyRootSortable()
        }
    })

    onDestroy(() => {
        stopAutoScroll()
        destroySortable()
        refreshModules()
    })
</script>
{#if mode === 0}
    <h2 class="sr-only">{language.modules}</h2>
    <div class="mt-2 mb-4 flex border-b border-darkborderc">
        <button
            type="button"
            class="px-4 py-2 border-b-2 cursor-pointer {moduleTab === 'modules' ? 'border-blue-500 text-textcolor' : 'border-transparent text-textcolor2 hover:text-textcolor'}"
            onclick={() => moduleTab = 'modules'}
        >{language.modules}</button>
        <button
            type="button"
            class="px-4 py-2 border-b-2 cursor-pointer {moduleTab === 'bundles' ? 'border-blue-500 text-textcolor' : 'border-transparent text-textcolor2 hover:text-textcolor'}"
            onclick={() => moduleTab = 'bundles'}
        >{language.moduleSandboxGroups.tab}</button>
    </div>

    {#if moduleTab === 'modules'}
    <TextInput placeholder={language.search} bind:value={moduleSearch} />

    <div bind:this={rootEle} class="contain w-full max-w-full mt-4 flex flex-col border-selected border-1 rounded-md flex-1 overflow-y-auto">
        {#if modules.length === 0 && moduleFolders.length === 0}
            <div class="text-textcolor2 p-3">{language.noModules}</div>
        {:else if displayItems.length === 0}
            <div class="text-textcolor2 p-3">{language.noModules}</div>
        {:else}
            {#each displayItems as item, i (item.type === 'folder' ? 'folder:' + item.folder.id : item.module.id)}
                {#if item.type === 'folder'}
                    <div
                        class="root-sort-item sortable-item flex flex-col {i !== 0 ? 'border-t-1 border-selected' : ''}"
                        data-item-type="folder"
                        data-folder-id={item.folder.id}
                    >
                        <div class="w-full flex items-center pl-3 pr-3 py-1.5 text-left">
                            {#if moduleSearch === ''}
                                <div
                                    class="root-drag-handle w-10 h-10 -ml-2 mr-1 flex items-center justify-center cursor-grab active:cursor-grabbing text-textcolor2 hover:text-textcolor shrink-0 touch-none select-none rounded hover:bg-textcolor/5 active:bg-textcolor/10"
                                    title="Drag to reorder"
                                >
                                    <GripVertical size={18} />
                                </div>
                            {/if}
                            <button
                                class="grow flex items-center text-left hover:bg-textcolor/5 cursor-pointer pl-1 py-1"
                                onclick={() => toggleFolder(item.folder.id)}
                            >
                                {#if openFolders.has(item.folder.id)}
                                    <ChevronDown size={18} class="mr-2 text-textcolor2 shrink-0" />
                                {:else}
                                    <ChevronRight size={18} class="mr-2 text-textcolor2 shrink-0" />
                                {/if}
                                <FolderIcon size={18} class="mr-2 text-textcolor2 shrink-0" />
                                <span class="text-lg font-semibold truncate">{item.folder.name}</span>
                                <span class="ml-2 text-sm text-textcolor2 shrink-0">({item.modules.length})</span>
                            </button>
                            <button
                                class="text-textcolor2 hover:text-green-500 mr-2 cursor-pointer"
                                use:tooltip={language.renameFolder}
                                onclick={async (e) => {
                                    e.stopPropagation()
                                    await renameFolder(item.folder)
                                }}
                            >
                                <SquarePen size={16} />
                            </button>
                            <button
                                class="text-textcolor2 hover:text-red-500 ml-1 cursor-pointer"
                                use:tooltip={language.removeFolder}
                                onclick={async (e) => {
                                    e.stopPropagation()
                                    await removeFolder(item.folder)
                                }}
                            >
                                <TrashIcon size={16} />
                            </button>
                        </div>
                        {#if openFolders.has(item.folder.id)}
                            <div
                                data-folder-container-id={item.folder.id}
                                use:folderSortable={item.folder.id}
                                class="flex flex-col pl-4 border-t-1 border-selected/50 bg-textcolor/2 min-h-[44px]"
                            >
                                {#if item.modules.length === 0}
                                    <div class="empty-placeholder text-textcolor2/60 text-xs py-3 text-center italic pointer-events-none">
                                        {language.noModules}
                                    </div>
                                {/if}
                                {#each item.modules as fmodule, mIdx (fmodule.id)}
                                    <div
                                        class="folder-module-item sortable-item flex flex-col"
                                        data-item-type="module"
                                        data-module-id={fmodule.id}
                                    >
                                        {@render moduleRow(fmodule, false, mIdx, item.modules.length, mIdx !== 0)}
                                    </div>
                                {/each}
                            </div>
                        {/if}
                    </div>
                {:else}
                    <div
                        class="root-sort-item sortable-item flex flex-col {i !== 0 ? 'border-t-1 border-selected' : ''}"
                        data-item-type="module"
                        data-module-id={item.module.id}
                    >
                        {@render moduleRow(item.module, true, i, displayItems.length, false)}
                    </div>
                {/if}
            {/each}
        {/if}
    </div>

    <div class="flex mr-2 mt-4">
        <button class="text-textcolor2 hover:text-blue-500 mr-2 cursor-pointer" use:tooltip={language.createModule} onclick={async () => {
            tempModule = {
                name: '',
                description: '',
                id: v4(),
            }
            mode = 1
        }}>
            <PlusIcon />
        </button>
        <button class="text-textcolor2 hover:text-blue-500 mr-2 cursor-pointer" use:tooltip={language.createFolder} onclick={createFolder}>
            <FolderPlus />
        </button>
        <button class="text-textcolor2 hover:text-blue-500 mr-2 cursor-pointer" onclick={async () => {
            charConversionMode = !charConversionMode
        }}>
            <UserIcon />
        </button>
        <button class="text-textcolor2 hover:text-blue-500 mr-2 cursor-pointer" use:tooltip={language.importModule} onclick={async () => {
            importMCPModule()
        }}>
            <Waypoints />
        </button>
        <button class="text-textcolor2 hover:text-blue-500 mr-2 cursor-pointer" use:tooltip={language.importModule} onclick={async () => {
            importModule()
        }}>
            <HardDriveUpload  />
        </button>
    </div>
    {:else}
        <ModuleSandboxGroups />
    {/if}
{:else if mode === 1}
    <h2 class="mb-2 text-2xl font-bold mt-2">{language.createModule}</h2>
    <ModuleMenu bind:currentModule={tempModule}/>
    <Button className="mt-6" onclick={async () => {
        await installModule(tempModule)
        mode = 0
    }}>{language.createModule}</Button>
{:else if mode === 2}
    <h2 class="mb-2 text-2xl font-bold mt-2">{language.editModule}</h2>
    <ModuleMenu bind:currentModule={tempModule}/>
    {#if tempModule.name !== ''}
        <Button className="mt-6" onclick={async () => {
            await updateModule(tempModule.id, tempModule)
            mode = 0
        }}>{language.editModule}</Button>
    {/if}
{/if}

{#snippet moduleRow(rmodule: ModuleCatalogEntry, isRoot: boolean, index: number, totalCount: number, showDivider: boolean)}
    {#if showDivider}
        <div class="border-t-1 border-selected/50"></div>
    {/if}

    <div data-module-id={rmodule.id} class="pl-3 pt-2.5 pr-3 text-left flex items-center">
        {#if moduleSearch === ''}
            <div
                class="{isRoot ? 'root-drag-handle' : 'module-drag-handle'} w-10 h-10 -ml-2 mr-1 flex items-center justify-center cursor-grab active:cursor-grabbing text-textcolor2 hover:text-textcolor shrink-0 touch-none select-none rounded hover:bg-textcolor/5 active:bg-textcolor/10"
                title="Drag to reorder"
            >
                <GripVertical size={18} />
            </div>
        {/if}
        {#if rmodule.mcp}
            <Waypoints size={18} class="mr-2 shrink-0" />
        {/if}
        <span class="text-lg truncate">{rmodule.name}</span>
        <div class="grow flex justify-end items-center">
            {#if charConversionMode}
                <button class="cursor-pointer text-violet-500 mr-2" onclick={async (e) => {
                    e.stopPropagation()
                    const module = await loadModuleById(rmodule.id)
                    if (!module) return
                    const char = convertModuleToCharacter(module)
                    await createCharacterFromLegacy(char)
                    alertNormal(language.successfullyConverted)
                    checkCharOrder()
                }}>
                    <UserIcon size={18}/>
                </button>
            {:else}
                <button class={(enabledModules.includes(rmodule.id)) ?
                        "mr-2 cursor-pointer text-blue-500" :
                        rmodule.namespace &&
                        moduleIntergration.split(',').map((s: string) => s.trim()).includes(rmodule.namespace) ?
                        "text-amber-500 hover:text-green-500 mr-2 cursor-pointer" :
                        "text-textcolor2 hover:text-green-500 mr-2 cursor-pointer"
                    } use:tooltip={language.enableGlobal} onclick={async (e) => {
                    e.stopPropagation()
                    await toggleModule(rmodule.id)
                    charConversionMode = false
                }}>
                    <Globe size={18}/>
                </button>
                {#if !rmodule.mcp}
                    <button class="text-textcolor2 hover:text-green-500 mr-2 cursor-pointer" use:tooltip={language.download} onclick={async (e) => {
                        e.stopPropagation()
                        const sel = parseInt(await alertSelect([`CharX (${language.recommended})`, `RisuM (Legacy)`]))
                        const loaded = await loadModuleById(rmodule.id)
                        if (!loaded) return
                        if(sel === 0){
                            exportModule(loaded)
                        }
                        else{
                            exportModuleLegacy(loaded)
                        }
                        charConversionMode = false
                    }}>
                        <Share2Icon size={18}/>
                    </button>
                    <button data-testid="edit-module" aria-label={`${language.edit}: ${rmodule.name}`} class="text-textcolor2 hover:text-green-500 mr-2 cursor-pointer" use:tooltip={language.edit} onclick={async (e) => {
                        e.stopPropagation()
                        const loaded = await loadModuleById(rmodule.id)
                        if (!loaded) return
                        tempModule = safeStructuredClone(loaded)
                        mode = 2
                    }}>
                        <SquarePen size={18}/>
                    </button>
                {:else}
                    <button class="text-textcolor2 mr-2 cursor-not-allowed">
                        <Share2Icon size={18}/>
                    </button>
                    <button class="text-textcolor2 mr-2 cursor-not-allowed">
                        <SquarePen size={18}/>
                    </button>
                {/if}
                <button class="text-textcolor2 hover:text-green-500 mr-2 cursor-pointer" use:tooltip={language.moveToFolder} onclick={async (e) => {
                    e.stopPropagation()
                    await moveModuleToFolder(rmodule)
                }}>
                    <FolderInput size={18}/>
                </button>
                <button class="text-textcolor2 hover:text-green-500 mr-2 cursor-pointer" use:tooltip={language.remove} onclick={async (e) => {
                    e.stopPropagation()
                    const d = await alertConfirm(`${language.removeConfirm}` + rmodule.name)
                    if(d){
                        await removeModule(rmodule.id)
                    }
                }}>
                    <TrashIcon size={18}/>
                </button>
            {/if}

        </div>
    </div>
    <div class="mt-1 mb-3 pl-3 pr-3 flex flex-wrap items-center gap-2">
        <span class="text-sm text-textcolor2">{rmodule.description || 'No description provided'}</span>
        {#if appSettings.enableModuleSubModel && rmodule.subModel}
            <span class="text-xs px-2 py-0.5 rounded-md bg-selected/50 text-textcolor border border-darkborderc flex items-center gap-1">
                <span class="text-textcolor2">{language.submodel}:</span>
                {getModelInfo(rmodule.subModel)?.fullName || rmodule.subModel}
            </span>
        {/if}
    </div>
{/snippet}
