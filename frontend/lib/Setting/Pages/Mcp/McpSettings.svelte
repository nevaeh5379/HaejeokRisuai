<script lang="ts">
    import * as m from "src/paraglide/messages";
    import { onDestroy } from "svelte";
    import { Globe, PlusIcon, TrashIcon, Waypoints } from "@lucide/svelte";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { importMCPModule } from "src/ts/process/mcp/mcp";
    import { refreshModules } from "src/ts/process/modules/modules";
    import { alertConfirm } from "src/ts/gui/alert";
    import { tooltip } from "src/ts/gui/tooltip";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import type { ModuleCatalogEntry } from "../Module/moduleRootItems";
    import {
        listMcpModuleCatalog,
        removeModule,
        toggleModule,
    } from "../Module/moduleStorage";

    let mcpSearch = $state("");

    const mcpSettingKeys = ["enabledModules"] as const;
    const mcpQuery = createSqlQuery({
        domains: ["module"],
        query: async () => {
            trackSettingKeys(mcpSettingKeys);
            const sql = await getSqlStorage();
            const [catalog, settings] = await Promise.all([
                listMcpModuleCatalog(sql),
                sql.setting.getMany(mcpSettingKeys),
            ]);
            return {
                catalog,
                enabledModules: settings.enabledModules ?? [],
            };
        },
    });

    let mcps = $derived(mcpQuery.data?.catalog ?? []);
    let enabledModules = $derived(mcpQuery.data?.enabledModules ?? []);

    /**
     * Checks whether an MCP entry matches the lowercased search query.
     * MCP 항목이 소문자 변환된 검색어와 일치하는지 확인함.
     *
     * @param entry - MCP catalog entry. MCP 카탈로그 항목.
     * @param query - Lowercased search query. 소문자 변환된 검색어.
     * @returns True when name, description, or URL matches. 이름, 설명 또는 URL 일치 시 true.
     */
    function matchesMcpQuery(entry: ModuleCatalogEntry, query: string): boolean {
        if (!query) return true;
        if (entry.name.toLowerCase().includes(query)) return true;
        if (entry.description && entry.description.toLowerCase().includes(query)) return true;
        const url = entry.mcp?.url ?? "";
        return url.toLowerCase().includes(query);
    }

    let displayMcps = $derived.by(() => {
        const query = mcpSearch.trim().toLowerCase();
        if (!query) return mcps;
        return mcps.filter((entry) => matchesMcpQuery(entry, query));
    });

    /**
     * Picks the CSS class for the global enable/disable toggle button.
     * 전역 활성화/비활성화 토글 버튼의 CSS 클래스를 선택함.
     *
     * @param enabled - Whether the MCP is globally enabled. MCP 전역 활성화 여부.
     * @returns Button class string. 버튼 클래스 문자열.
     */
    function enableButtonClass(enabled: boolean): string {
        if (enabled) return "mr-2 cursor-pointer text-blue-500";
        return "text-textcolor2 hover:text-green-500 mr-2 cursor-pointer";
    }

    onDestroy(() => {
        refreshModules();
    });
</script>

<h2 class="sr-only">{m.mcp()}</h2>

<div class="mt-2">
    <TextInput placeholder={m.search()} bind:value={mcpSearch} />
</div>

<div class="contain w-full max-w-full mt-4 flex flex-col border-selected border-1 rounded-md flex-1 overflow-y-auto">
    {#if displayMcps.length === 0}
        <div class="text-textcolor2 p-3">{m.noMcps()}</div>
    {:else}
        {#each displayMcps as mcpEntry, i (mcpEntry.id)}
            <div
                data-mcp-id={mcpEntry.id}
                class="flex flex-col {i !== 0 ? 'border-t-1 border-selected' : ''}"
            >
                <div class="pl-3 pt-2.5 pr-3 text-left flex items-center">
                    <Waypoints size={18} class="mr-2 shrink-0 text-textcolor2" />
                    <span class="text-lg truncate">{mcpEntry.name}</span>
                    <div class="grow flex justify-end items-center">
                        <button
                            class={enableButtonClass(enabledModules.includes(mcpEntry.id))}
                            use:tooltip={m.enableGlobal()}
                            onclick={async (e) => {
                                e.stopPropagation();
                                await toggleModule(mcpEntry.id);
                            }}
                        >
                            <Globe size={18} />
                        </button>
                        <button
                            class="text-textcolor2 hover:text-red-500 mr-2 cursor-pointer"
                            use:tooltip={m.remove()}
                            onclick={async (e) => {
                                e.stopPropagation();
                                const confirmed = await alertConfirm(`${m.removeConfirm()}${mcpEntry.name}`);
                                if (confirmed) {
                                    await removeModule(mcpEntry.id);
                                }
                            }}
                        >
                            <TrashIcon size={18} />
                        </button>
                    </div>
                </div>
                <div class="mt-1 mb-3 pl-3 pr-3 flex flex-col gap-1">
                    {#if mcpEntry.mcp?.url}
                        <span class="text-xs font-mono text-textcolor2 break-all">{mcpEntry.mcp.url}</span>
                    {/if}
                    {#if mcpEntry.description && mcpEntry.description !== `MCP from ${mcpEntry.mcp?.url ?? ""}`}
                        <span class="text-sm text-textcolor2">{mcpEntry.description}</span>
                    {/if}
                </div>
            </div>
        {/each}
    {/if}
</div>

<div class="flex items-center gap-2 mt-4">
    <Button
        size="sm"
        className="flex items-center gap-2"
        onclick={() => {
            void importMCPModule();
        }}
    >
        <PlusIcon size={16} />
        <span>{m.importMcp()}</span>
    </Button>
</div>
