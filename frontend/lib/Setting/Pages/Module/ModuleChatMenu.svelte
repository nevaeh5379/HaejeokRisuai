<script lang="ts">
    import { CircleCheckIcon, Waypoints, XIcon, FolderIcon, ChevronDown, ChevronRight } from "@lucide/svelte";
    import { language } from "src/lang";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    
    import { selectedCharID, SettingsMenuIndex, settingsOpen, MobileGUI, MobileSideBar, openMobileSettingsPage } from "src/ts/core/stores.svelte";
    import { displayController } from "src/ts/chatRender";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import type { ModuleFolder, RisuModule } from "@risuai/protocol/domain/modules.ts";
    import type { CharacterUpdate } from "@risuai/protocol/domain/character.ts";
    import type { ExactChatUpdate } from "@risuai/protocol/domain/chat.ts";
    import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
    import { getModelInfo } from "src/ts/model/modellist";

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

    async function updateActiveCharacter(patch: CharacterUpdate, storage?: ISqlStorage) {
        const chaId = activeSelection.chaId;
        if (!chaId) return;
        const sql = storage ?? (await getSqlStorage());
        await sql.character.update(chaId, patch);
    }

    async function updateActiveChat<T extends ExactChatUpdate<T>>(patch: T, storage?: ISqlStorage) {
        const chatId = activeSelection.chatId;
        if (!chatId) return;
        const sql = storage ?? (await getSqlStorage());
        await sql.chat.update(chatId, patch);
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

    interface Props {
        close?: any;
        alertMode?: boolean;
    }

    let { close = (i:string) => {}, alertMode = false }: Props = $props();
    let moduleSearch = $state('')
    const moduleSubModelKeys = ["enableModuleSubModel"] as const;
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(moduleSubModelKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(moduleSubModelKeys);
        },
    });
    const appSettings = $derived({
        enableModuleSubModel: false,
        ...(settingsQuery.data ?? {}),
    });
    const moduleSettingKeys = ["enabledModules", "moduleFolders", "moduleOrder"] as const;
    const moduleQuery = createSqlQuery({
        domains: ["module"],
        query: async () => {
            trackSettingKeys(moduleSettingKeys);
            const sql = await getSqlStorage();
            const total = await sql.module.count();
            const rows = total > 0
                ? await sql.module.list({ offset: 0, limit: total }, ...MODULE_CATALOG_KEYS)
                : [];
            const catalog: ModuleCatalogEntry[] = rows.map((row) => ({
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
            const settings = await sql.setting.getMany(moduleSettingKeys);
            return {
                catalog,
                enabledModules: settings.enabledModules ?? [],
                folders: settings.moduleFolders ?? [],
                order: settings.moduleOrder ?? [],
            };
        },
    });
    const charChatQuery = createSqlQuery({
        domains: ["character", "chat"],
        query: async () => {
            const chaId = activeSelection.chaId;
            const chatId = activeSelection.chatId;
            const sql = await getSqlStorage();
            const [character, chat] = await Promise.all([
                chaId ? sql.character.read(chaId, "modules") : Promise.resolve(null),
                chatId ? sql.chat.read(chatId, "modules") : Promise.resolve(null),
            ]);
            return { character, chat };
        },
    });
    let modules = $derived(moduleQuery.data?.catalog ?? [])
    let enabledModules = $derived(moduleQuery.data?.enabledModules ?? [])
    let folders = $derived(moduleQuery.data?.folders ?? [])
    let currentCharacter = $derived(charChatQuery.data?.character ?? null)
    let currentChat = $derived(charChatQuery.data?.chat ?? null)
    let rootItems = $derived(buildModuleRootItems(modules, folders, moduleQuery.data?.order ?? []))
    let openFolders = $state<Set<string>>(new Set())
    let initializedFolderExpansion = false

    $effect(() => {
        const loadedFolders = folders
        if (!initializedFolderExpansion && loadedFolders.length > 0) {
            initializedFolderExpansion = true
            openFolders = new Set(loadedFolders.map((f) => f.id))
        }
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

</script>


<div class="fixed top-0 left-0 w-full h-full z-[1000] bg-black/50 flex justify-center items-center">
    <div class="bg-darkbg p-4 break-any rounded-md flex flex-col max-w-3xl w-full max-h-full overflow-y-auto">
        <div class="flex items-center text-textcolor">
            <h2 class="mt-0 mb-0 text-lg">{language.modules}</h2>
            <div class="grow flex justify-end">
                <button class="text-textcolor2 hover:text-green-500 mr-2 cursor-pointer items-center" onclick={() => {
                    close('')
                }}>
                    <XIcon size={24}/>
                </button>
            </div>
        </div>

        <span class="text-sm text-textcolor2">{language.chatModulesInfo}</span>

        <TextInput className="mt-4" placeholder={language.search} bind:value={moduleSearch} />

        <div class="contain w-full max-w-full mt-4 flex flex-col border-selected border-1 rounded-md max-h-[60vh] overflow-y-auto">
            {#if modules.length === 0 && folders.length === 0}
                <div class="text-textcolor2 p-3">{language.noModules}</div>
            {:else if displayItems.length === 0}
                <div class="text-textcolor2 p-3">{language.noModules}</div>
            {:else}
                {#each displayItems as item, i (item.type === 'folder' ? 'folder:' + item.folder.id : item.module.id)}
                    {#if i !== 0}
                        <div class="border-t-1 border-selected"></div>
                    {/if}
                    {#if item.type === 'folder'}
                        <div class="flex flex-col">
                            <button
                                class="w-full flex items-center px-3 py-2 text-left hover:bg-textcolor/5 cursor-pointer"
                                onclick={() => toggleFolder(item.folder.id)}
                            >
                                {#if openFolders.has(item.folder.id)}
                                    <ChevronDown size={18} class="mr-2 text-textcolor2 shrink-0" />
                                {:else}
                                    <ChevronRight size={18} class="mr-2 text-textcolor2 shrink-0" />
                                {/if}
                                <FolderIcon size={18} class="mr-2 text-textcolor2 shrink-0" />
                                <span class="text-base font-semibold truncate">{item.folder.name}</span>
                                <span class="ml-2 text-xs text-textcolor2 shrink-0">({item.modules.length})</span>
                            </button>
                            {#if openFolders.has(item.folder.id)}
                                <div class="flex flex-col pl-4 border-t-1 border-selected/50 bg-textcolor/2">
                                    {#each item.modules as fmodule, mIdx (fmodule.id)}
                                        {@render chatModuleRow(fmodule, mIdx !== 0)}
                                    {/each}
                                </div>
                            {/if}
                        </div>
                    {:else}
                        {@render chatModuleRow(item.module, false)}
                    {/if}
                {/each}
            {/if}
        </div>
        <div>
            <Button className="mt-4 grow-0" size="sm" onclick={() => {
                if ($MobileGUI) {
                    close('')
                    openMobileSettingsPage(14, $selectedCharID, $MobileSideBar);
                } else {
                    $SettingsMenuIndex = 14
                    $settingsOpen = true
                    close('')
                }
            }}>{language.edit}</Button>
        </div>
    </div>
</div>

{#snippet chatModuleRow(rmodule: ModuleCatalogEntry, showDivider: boolean)}
    {#if showDivider}
        <div class="border-t-1 border-selected/50"></div>
    {/if}
    <div class="pl-3 py-3 pr-3 text-left flex items-center">
        {#if rmodule.mcp}
            <Waypoints size={18} class="mr-2 shrink-0" />
        {/if}
        {#if !alertMode && enabledModules.includes(rmodule.id)}
            <span class="text-textcolor2 truncate">{rmodule.name}</span>
        {:else}
            <span class="truncate">{rmodule.name}</span>
        {/if}
        {#if appSettings.enableModuleSubModel && rmodule.subModel}
            <span class="ml-2 text-xs px-1.5 py-0.5 rounded bg-selected/50 text-textcolor2 border border-darkborderc shrink-0">
                {getModelInfo(rmodule.subModel)?.fullName || rmodule.subModel}
            </span>
        {/if}
        <div class="grow flex justify-end">
            {#if alertMode}
                <button class={"text-textcolor2 mr-2 cursor-pointer hover:text-blue-500 transition-colors"} onclick={async (e) => {
                    e.stopPropagation()
                    close(rmodule.id)
                }}>
                    <CircleCheckIcon size={18}/>
                </button>
            {:else if enabledModules.includes(rmodule.id)}
                <button class="mr-2 text-textcolor2 cursor-not-allowed" aria-labelledby="disabled">
                </button>
            {:else}
                <button class={(currentChat?.modules?.includes(rmodule.id)) ?
                        "mr-2 cursor-pointer text-blue-500" :
                        (currentCharacter?.modules?.includes(rmodule.id)) ?
                        "mr-2 cursor-pointer text-violet-500" :
                        "text-textcolor2 hover:text-blue-400 mr-2 cursor-pointer"
                } onclick={async (e) => {
                    e.stopPropagation()
                    if (!currentChat) return
                    const selectedModules = currentChat.modules ?? []
                    const enabling = !selectedModules.includes(rmodule.id)
                    void updateActiveChat({
                        modules: enabling
                            ? [...selectedModules, rmodule.id]
                            : selectedModules.filter((id) => id !== rmodule.id),
                    })
                    displayController.reload()
                }}
                oncontextmenu={async (e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    if (!currentCharacter) return
                    const selectedModules = currentCharacter.modules ?? []
                    const enabling = !selectedModules.includes(rmodule.id)
                    void updateActiveCharacter({
                        modules: enabling
                            ? [...selectedModules, rmodule.id]
                            : selectedModules.filter((id) => id !== rmodule.id),
                    })
                    displayController.reload()
                }}>
                    <CircleCheckIcon size={18}/>
                </button>
            {/if}
        </div>
    </div>
{/snippet}

<style>
    .break-any{
        word-break: normal;
        overflow-wrap: anywhere;
    }
</style>
