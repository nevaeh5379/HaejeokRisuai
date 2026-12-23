<script lang="ts">
    import { ArrowLeft, ArrowRight, PanelLeft, PanelLeftClose, PanelLeftOpen } from "@lucide/svelte";
    import { DynamicGUI, MobileGUI, sideBarClosing, sideBarStore } from "src/ts/core/stores.svelte";
    import { isTauriMacOS, isTauriWindows } from "src/ts/core/platform";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";

    const settingsKeys = ["newSidebarUI"] as const;
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(settingsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(settingsKeys);
        },
    });
    const isNewSidebarUI = $derived(settingsQuery.data?.newSidebarUI ?? false);
    let isSidebarOpen = $derived($sideBarStore && !$DynamicGUI);

    /**
     * Toggles the left sidebar open or closed.
     * 좌측 사이드바의 열림/닫힘 상태를 전환함.
     */
    function toggleSidebar(): void {
        sideBarClosing.set(isSidebarOpen);
        if (!isSidebarOpen) sideBarStore.set(true);
    }
</script>

{#if !$MobileGUI}
{#if isNewSidebarUI}
    {#if !isSidebarOpen}
        <button
            type="button"
            onclick={toggleSidebar}
            aria-pressed={false}
            aria-label="Open sidebar"
            class="rs-sidebar-toggle absolute top-3 left-3 z-30 h-8 w-8 rounded-lg flex items-center justify-center bg-darkbg/80 border border-darkborderc text-textcolor2 hover:text-textcolor hover:border-selected backdrop-blur-xs transition-colors cursor-pointer"
            class:macos-sidebar-toggle={isTauriMacOS}
        >
            <PanelLeft size={17} />
        </button>
    {/if}
{:else if !isTauriWindows}
    <button
    onclick={toggleSidebar}
    class="rs-sidebar-toggle absolute top-3 left-0 h-12 w-12
        border-r border-b border-t rounded-r-md
        bg-darkbg hover:border-neutral-200 transition-colors
        flex items-center justify-center text-textcolor z-20
        {isSidebarOpen
            ? 'border-transparent'
            : 'border-borderc opacity-50 hover:opacity-90'}"
    class:macos-sidebar-toggle={isTauriMacOS}
>
    {#if isSidebarOpen}
        <ArrowLeft />
    {:else}
        <ArrowRight />
    {/if}
</button>

{:else}
<!-- {#if !isSidebarOpen} -->
    <button onclick={toggleSidebar} class="group rs-sidebar-toggle absolute left-1.25 top-1.25 h-8 w-8 items-center flex justify-center z-30">
    <PanelLeft class="text-zinc-500 group-hover:hidden group-hover:text-white transition-colors" />
    {#if isSidebarOpen}
    <PanelLeftClose class="hidden group-hover:block" />
    {:else}
    <PanelLeftOpen class="hidden group-hover:block" />
    {/if}
</button>
<!-- {/if} -->
{/if}
{/if}