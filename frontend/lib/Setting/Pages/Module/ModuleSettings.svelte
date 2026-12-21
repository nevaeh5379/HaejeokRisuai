<script lang="ts">

  import * as m from "src/paraglide/messages";

    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { createCharacterFromLegacy } from "src/ts/plugins/legacyStorageBridge";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import ModuleMenu from "src/lib/Setting/Pages/Module/ModuleMenu.svelte";
    import ModuleSandboxGroups from "src/lib/Setting/Pages/Module/ModuleSandboxGroups.svelte";
import { exportModule, exportModuleLegacy, importModule, refreshModules } from "src/ts/process/modules/modules";
    import type { RisuModule, ModuleFolder } from "@risuai/protocol/domain/modules.ts";
    import { SquarePen, TrashIcon, Globe, Share2Icon, PlusIcon, HardDriveUpload, Waypoints, UserIcon, FolderPlus, FolderIcon, ChevronDown, ChevronRight, FolderInput, GripVertical } from "@lucide/svelte";
    import { v4 } from "uuid";
    import { safeStructuredClone } from "src/ts/util/polyfill";
    import { tooltip } from "src/ts/gui/tooltip";
    import { alertConfirm, alertNormal, alertSelect, alertInput } from "src/ts/gui/alert";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import { SvelteSet } from "svelte/reactivity";
    import { onDestroy } from "svelte";
    import { importMCPModule } from "src/ts/process/mcp/mcp";
    import { convertModuleToCharacter } from "src/ts/character/convert";
    import { checkCharOrder } from "src/ts/character/order";
    import { getModelInfo } from "src/ts/model/modellist";
    import { createModuleSortableController } from "./moduleSortable";
    import { buildModuleRootItems, filterModuleRootItems, type ModuleCatalogEntry } from "./moduleRootItems";
    import {
        addModuleFolder,
        installModule,
        listModuleCatalog,
        loadModuleById,
        removeModule,
        removeModuleFolder,
        renameModuleFolder,
        reorderModulePositions,
        toggleModule,
        updateModule
    } from "./moduleStorage";

    let tempModule:RisuModule = $state({
        name: '',
        description: '',
        id: v4(),
    })
    let mode = $state(0)
    let moduleTab = $state<'modules' | 'bundles'>('modules')
    let moduleSearch = $state('')
    let charConversionMode = $state(false)
    let openFolders = new SvelteSet<string>()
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

    let rootEle: HTMLDivElement | undefined = $state()
    let sorted = $state(0)

    let displayItems = $derived(filterModuleRootItems(rootItems, moduleSearch.trim().toLowerCase()))

    /**
     * Toggles the expanded state of one folder in the module list.
     * 모듈 목록에서 폴더 하나의 확장 상태를 토글합니다.
     *
     * @param id - Folder ID to toggle. 토글할 폴더 ID입니다.
     */
    function toggleFolder(id: string) {
        if (openFolders.has(id)) {
            openFolders.delete(id)
        } else {
            openFolders.add(id)
        }
    }

    /**
     * Opens one folder by ID without closing the others.
     * 다른 폴더를 닫지 않고 폴더 하나를 엽니다.
     *
     * @param id - Folder ID to open. 열 폴더 ID입니다.
     */
    function openFolderById(id: string) {
        openFolders.add(id)
    }

    async function createFolder() {
        const name = await alertInput(m.folderName())
        if (!name || name.trim() === '') return
        await addModuleFolder(name.trim())
    }

    async function renameFolder(folder: ModuleFolder) {
        const name = await alertInput(m.changeFolderName(), undefined, folder.name)
        if (!name || name.trim() === '') return
        await renameModuleFolder(folder.id, name.trim())
    }

    async function removeFolder(folder: ModuleFolder) {
        const d = await alertConfirm(m.removeFolderConfirm())
        if (!d) return
        await removeModuleFolder(folder.id)
    }

    /**
     * Asks the user which folder to move a module into, or out to the root.
     * 모듈을 이동할 폴더를 사용자에게 질문하고 루트로의 이동도 선택하게 합니다.
     *
     * @param module - Module to move. 이동할 모듈입니다.
     */
    async function moveModuleToFolder(module: ModuleCatalogEntry) {
        const folders = moduleFolders
        if (folders.length === 0) {
            alertNormal(m.noFolder())
            return
        }
        const isInsideFolder = module.folderId !== undefined
        const options = isInsideFolder
            ? [m.removeFromFolder() || m.noFolder(), ...folders.map((f) => f.name)]
            : folders.map((f) => f.name)
        const sel = parseInt(await alertSelect(options))
        if (Number.isNaN(sel)) return
        if (isInsideFolder) {
            if (sel === 0) {
                await moveModule(module.id, undefined)
            } else {
                await moveModule(module.id, folders[sel - 1].id)
            }
        } else {
            await moveModule(module.id, folders[sel].id)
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
        const removed = order.splice(oldIndex, 1);
        if (removed.length === 0) return;
        order.splice(newIndex, 0, ...removed);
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
        const folderIds = new SvelteSet(
            modules.filter((module) => module.folderId === folderId).map((module) => module.id),
        );
        const slots = allIds
            .map((id, index) => (folderIds.has(id) ? index : -1))
            .filter((index) => index >= 0);
        const next = [...allIds];
        slots.forEach((slot, index) => {
            next[slot] = orderedIds[index];
        });
        await reorderModulePositions(next);
    }

    /**
     * Resolves the global insertion index for a folder-targeted module move.
     * 폴더 대상 모듈 이동에 대한 전역 삽입 인덱스를 계산합니다.
     *
     * @param remainingIds - IDs excluding the moved module. 이동 모듈을 제외한 ID 목록입니다.
     * @param targetFolderIds - IDs of modules already in the target folder. 대상 폴더에 이미 있는 모듈 ID 목록입니다.
     * @param insertIndex - Desired index inside the target folder. 대상 폴더 내 원하는 인덱스입니다.
     * @returns Global index in remainingIds. remainingIds 내 전역 인덱스입니다.
     */
    function resolveGlobalIndex(remainingIds: string[], targetFolderIds: string[], insertIndex: number): number {
        if (targetFolderIds.length === 0) return remainingIds.length;
        if (insertIndex === 0) return remainingIds.indexOf(targetFolderIds[0]);
        if (insertIndex >= targetFolderIds.length) {
            return remainingIds.indexOf(targetFolderIds[targetFolderIds.length - 1]) + 1;
        }
        return remainingIds.indexOf(targetFolderIds[insertIndex]);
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
            desiredIds = [...remainingIds];
            desiredIds.splice(resolveGlobalIndex(remainingIds, targetFolderIds, insertIndex), 0, moduleId);
        } else {
            desiredIds = [...remainingIds, moduleId];
        }
        await sql.module.update(moduleId, { folderId });
        await reorderModulePositions(desiredIds);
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

    const rootSortable = createModuleSortableController({
        getRootEle: () => rootEle,
        getModules: () => modules,
        getOpenFolders: () => openFolders,
        getSorted: () => sorted,
        isSearchActive: () => moduleSearch !== '',
        onRootItemMoved: moveModuleRootItem,
        onFolderModulesReordered: reorderFolderModules,
        onModuleMoved: moveModule,
        onSortFinished: () => { sorted += 1 },
        openFolder: openFolderById
    })

    /**
     * Svelte action wiring one folder container into the shared sortable controller.
     * 폴더 컨테이너 하나를 공유 sortable 컨트롤러에 연결하는 Svelte 액션입니다.
     *
     * @param node - Folder container element. 폴더 컨테이너 요소입니다.
     * @param folderId - Folder ID. 폴더 ID입니다.
     * @returns Action cleanup handle. 액션 정리 핸들입니다.
     */
    function folderSortable(node: HTMLElement, folderId: string) {
        return rootSortable.folderSortable(node, folderId)
    }

    $effect(() => {
        const search = moduleSearch
        const sortedVersion = sorted
        const ele = rootEle

        if (!ele || search !== '') {
            if (!rootSortable.isDragging()) rootSortable.destroyAll()
            return
        }

        return rootSortable.refreshRootSortable(ele, sortedVersion)
    })

    onDestroy(() => {
        rootSortable.stopAutoScroll()
        rootSortable.destroyAll()
        refreshModules()
    })

    /**
     * Picks the CSS class for the enable/disable globe button.
     * 활성화/비활성화 글로브 버튼의 CSS 클래스를 선택합니다.
     *
     * @param enabled - Whether the module is enabled. 모듈이 활성화되었는지 여부입니다.
     * @param integrated - Whether the module namespace is in the preset integration list. 모듈 네임스페이스가 프리셋 통합 목록에 있는지 여부입니다.
     * @returns Button class string. 버튼 클래스 문자열입니다.
     */
    function enableButtonClass(enabled: boolean, integrated: boolean): string {
        if (enabled) return "mr-2 cursor-pointer text-blue-500"
        if (integrated) return "text-amber-500 hover:text-green-500 mr-2 cursor-pointer"
        return "text-textcolor2 hover:text-green-500 mr-2 cursor-pointer"
    }

    /**
     * Checks whether a module namespace is listed in the preset integration list.
     * 모듈 네임스페이스가 프리셋 통합 목록에 나열되어 있는지 확인합니다.
     *
     * @param namespace - Module namespace, if any. 모듈 네임스페이스(있는 경우).
     * @returns True when integrated. 통합되어 있으면 true입니다.
     */
    function isNamespaceIntegrated(namespace: string | undefined): boolean {
        if (!namespace) return false
        return moduleIntergration.split(',').map((s) => s.trim()).includes(namespace)
    }
</script>
{#if mode === 0}
    <h2 class="sr-only">{m.modules()}</h2>
    <div class="mt-2 mb-4 flex border-b border-darkborderc">
        <button
            type="button"
            class="px-4 py-2 border-b-2 cursor-pointer {moduleTab === 'modules' ? 'border-blue-500 text-textcolor' : 'border-transparent text-textcolor2 hover:text-textcolor'}"
            onclick={() => moduleTab = 'modules'}
        >{m.modules()}</button>
        <button
            type="button"
            class="px-4 py-2 border-b-2 cursor-pointer {moduleTab === 'bundles' ? 'border-blue-500 text-textcolor' : 'border-transparent text-textcolor2 hover:text-textcolor'}"
            onclick={() => moduleTab = 'bundles'}
        >{m.moduleSandboxGroups_tab()}</button>
    </div>


    {#if moduleTab === 'modules'}
    <TextInput placeholder={m.search()} bind:value={moduleSearch} />

    <div bind:this={rootEle} class="contain w-full max-w-full mt-4 flex flex-col border-selected border-1 rounded-md flex-1 overflow-y-auto">
        {#if modules.length === 0 && moduleFolders.length === 0}
            <div class="text-textcolor2 p-3">{m.noModules()}</div>
        {:else if displayItems.length === 0}
            <div class="text-textcolor2 p-3">{m.noModules()}</div>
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
                                use:tooltip={m.renameFolder()}
                                onclick={async (e) => {
                                    e.stopPropagation()
                                    await renameFolder(item.folder)
                                }}
                            >
                                <SquarePen size={16} />
                            </button>
                            <button
                                class="text-textcolor2 hover:text-red-500 ml-1 cursor-pointer"
                                use:tooltip={m.removeFolder()}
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
                                        {m.noModules()}
                                    </div>
                                {/if}
                                {#each item.modules as fmodule, mIdx (fmodule.id)}
                                    <div
                                        class="folder-module-item sortable-item flex flex-col"
                                        data-item-type="module"
                                        data-module-id={fmodule.id}
                                    >
                                        {@render moduleRow(fmodule, false, mIdx !== 0)}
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
                        {@render moduleRow(item.module, true, false)}
                    </div>
                {/if}
            {/each}
        {/if}
    </div>

    <div class="flex mr-2 mt-4">
        <button class="text-textcolor2 hover:text-blue-500 mr-2 cursor-pointer" use:tooltip={m.createModule()} onclick={() => {
            tempModule = {
                name: '',
                description: '',
                id: v4(),
            }
            mode = 1
        }}>
            <PlusIcon />
        </button>
        <button class="text-textcolor2 hover:text-blue-500 mr-2 cursor-pointer" use:tooltip={m.createFolder()} onclick={createFolder}>
            <FolderPlus />
        </button>
        <button class="text-textcolor2 hover:text-blue-500 mr-2 cursor-pointer" onclick={() => {
            charConversionMode = !charConversionMode
        }}>
            <UserIcon />
        </button>
        <button class="text-textcolor2 hover:text-blue-500 mr-2 cursor-pointer" use:tooltip={m.importModule()} onclick={() => {
            void importMCPModule()
        }}>
            <Waypoints />
        </button>
        <button class="text-textcolor2 hover:text-blue-500 mr-2 cursor-pointer" use:tooltip={m.importModule()} onclick={() => {
            void importModule()
        }}>
            <HardDriveUpload  />
        </button>
    </div>
    {:else}
        <ModuleSandboxGroups />
    {/if}
{:else if mode === 1}
    <h2 class="mb-2 text-2xl font-bold mt-2">{m.createModule()}</h2>
    <ModuleMenu bind:currentModule={tempModule}/>
    <Button className="mt-6" onclick={async () => {
        await installModule(tempModule)
        mode = 0
    }}>{m.createModule()}</Button>
{:else if mode === 2}
    <h2 class="mb-2 text-2xl font-bold mt-2">{m.editModule()}</h2>
    <ModuleMenu bind:currentModule={tempModule}/>
    {#if tempModule.name !== ''}
        <Button className="mt-6" onclick={async () => {
            await updateModule(tempModule.id, tempModule)
            mode = 0
        }}>{m.editModule()}</Button>
    {/if}
{/if}

{#snippet moduleRow(rmodule: ModuleCatalogEntry, isRoot: boolean, showDivider: boolean)}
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
                    alertNormal(m.successfullyConverted())
                    void checkCharOrder()
                }}>
                    <UserIcon size={18}/>
                </button>
            {:else}
                <button class={enableButtonClass(enabledModules.includes(rmodule.id), isNamespaceIntegrated(rmodule.namespace))} use:tooltip={m.enableGlobal()} onclick={async (e) => {
                    e.stopPropagation()
                    await toggleModule(rmodule.id)
                    charConversionMode = false
                }}>
                    <Globe size={18}/>
                </button>
                {#if !rmodule.mcp}
                    <button class="text-textcolor2 hover:text-green-500 mr-2 cursor-pointer" use:tooltip={m.download()} onclick={async (e) => {
                        e.stopPropagation()
                        const sel = parseInt(await alertSelect([`CharX (${m.recommended()})`, `RisuM (Legacy)`]))
                        const loaded = await loadModuleById(rmodule.id)
                        if (!loaded) return
                        if(sel === 0){
                            void exportModule(loaded)
                        }
                        else{
                            void exportModuleLegacy(loaded)
                        }
                        charConversionMode = false
                    }}>
                        <Share2Icon size={18}/>
                    </button>
                    <button data-testid="edit-module" aria-label={`${m.edit()}: ${rmodule.name}`} class="text-textcolor2 hover:text-green-500 mr-2 cursor-pointer" use:tooltip={m.edit()} onclick={async (e) => {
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
                <button class="text-textcolor2 hover:text-green-500 mr-2 cursor-pointer" use:tooltip={m.moveToFolder()} onclick={async (e) => {
                    e.stopPropagation()
                    await moveModuleToFolder(rmodule)
                }}>
                    <FolderInput size={18}/>
                </button>
                <button class="text-textcolor2 hover:text-green-500 mr-2 cursor-pointer" use:tooltip={m.remove()} onclick={async (e) => {
                    e.stopPropagation()
                    const d = await alertConfirm(`${m.removeConfirm()}` + rmodule.name)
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
                <span class="text-textcolor2">{m.submodel()}:</span>
                {getModelInfo(rmodule.subModel).fullName || rmodule.subModel}
            </span>
        {/if}
    </div>
{/snippet}