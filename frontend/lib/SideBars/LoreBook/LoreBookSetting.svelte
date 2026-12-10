<script lang="ts">
    
    import { appSettings } from "src/ts/storage/sql/settingsStorage.svelte";
import { activeCharacterState, ensureCharacterSlice, ensureChatSlice, updateActiveCharacter, updateActiveChat } from "src/ts/storage/sql/activeCharacter.svelte";
    import { language } from "../../../lang";
    import { DownloadIcon, HardDriveUploadIcon, PlusIcon, SunIcon, LinkIcon, FolderPlusIcon } from "@lucide/svelte";
    import { addLorebook, addLorebookFolder, exportLoreBook, importLoreBook } from "../../../ts/process/lorebook.svelte";
    import Check from "../../UI/GUI/CheckInput.svelte";
    import NumberInput from "../../UI/GUI/NumberInput.svelte";
    import LoreBookList from "./LoreBookList.svelte";
    import Help from "src/lib/Others/Help.svelte";

    $effect(() => {
        if (activeCharacterState.id) {
            void ensureCharacterSlice("lore");
        }
        if (activeCharacterState.activeChatId) {
            void ensureChatSlice("lore");
        }
    });

    // Two-way bound loreSettings edits mutate the state mirror in place;
    // persist them with a debounce so rapid edits coalesce into one write.
    let loreSettings = $derived(activeCharacterState.character?.loreSettings);
    let lastLoreSettingsJson = JSON.stringify(loreSettings ?? null);
    let lastLoreSettingsCharId: string | null = activeCharacterState.id;
    let lastLoreSettingsHydration = activeCharacterState.hydrationVersion;
    $effect(() => {
        const charId = activeCharacterState.id;
        const hydration = activeCharacterState.hydrationVersion;
        const json = JSON.stringify(loreSettings ?? null);
        if (charId !== lastLoreSettingsCharId || hydration !== lastLoreSettingsHydration) {
            lastLoreSettingsCharId = charId;
            lastLoreSettingsHydration = hydration;
            lastLoreSettingsJson = json;
            return;
        }
        if (json === lastLoreSettingsJson) return;
        lastLoreSettingsJson = json;
        const timer = setTimeout(() => {
            const current = activeCharacterState.character?.loreSettings ?? null;
            lastLoreSettingsJson = JSON.stringify(current);
            void updateActiveCharacter({
                loreSettings: current ? structuredClone(current) : undefined,
            });
        }, 400);
        return () => clearTimeout(timer);
    });

    let submenu = $state(0)
    interface Props {
        globalMode?: boolean;
    }

    let { globalMode = $bindable(false) }: Props = $props();

    function isAllCharacterLoreAlwaysActive() {
        const globalLore = activeCharacterState.character?.globalLore;
        return globalLore ? globalLore.every((book) => book.alwaysActive) : false;
    }

    function isAllChatLoreAlwaysActive() {
        const localLore = activeCharacterState.activeChat?.localLore;
        return localLore ? localLore.every((book) => book.alwaysActive) : false;
    }

    function toggleCharacterLoreAlwaysActive() {
        const globalLore = activeCharacterState.character?.globalLore;

        if (!globalLore) return;
        
        const allActive = globalLore.every((book) => book.alwaysActive);
        
        void updateActiveCharacter({
            globalLore: globalLore.map((book) => ({ ...book, alwaysActive: !allActive })),
        });
    }

    function toggleChatLoreAlwaysActive() {
        const localLore = activeCharacterState.activeChat?.localLore;

        if (!localLore) return;

        const allActive = localLore.every((book) => book.alwaysActive);

        void updateActiveChat({
            localLore: localLore.map((book) => ({ ...book, alwaysActive: !allActive })),
        });
    }
</script>

{#if !globalMode}
    <div class="rs-segmented-control flex w-full rounded-md border border-selected">
        <button onclick={() => {
            submenu = 0
        }} class="p-2 flex-1" class:bg-selected={submenu === 0}>
            <span>{activeCharacterState.character?.type === 'group' ? language.group : language.character}</span>
        </button>
        <button onclick={() => {
            submenu = 1
        }} class="p2 flex-1 border-r border-l border-selected" class:bg-selected={submenu === 1}>
            <span>{language.Chat}</span>
        </button>
        <button onclick={() => {
            submenu = 2
        }} class="p-2 flex-1" class:bg-selected={submenu === 2}>
            <span>{language.settings}</span>
        </button>
    </div>
{/if}
{#if submenu !== 2}
    {#if !globalMode}
        <span class="text-textcolor2 mt-2 mb-6 text-sm">{submenu === 0 ? activeCharacterState.character?.type === 'group' ? language.groupLoreInfo : language.globalLoreInfo : language.localLoreInfo}</span>
    {/if}
    <LoreBookList globalMode={globalMode} submenu={submenu} lorePlus={(!globalMode) && activeCharacterState.character?.lorePlus} />
{:else}
    {#if loreSettings}
        <div class="flex items-center mt-4">
            <Check check={false} onChange={() => {
                void updateActiveCharacter({ loreSettings: undefined })
            }}
            name={language.useGlobalSettings}
            />
        </div>
        <div class="flex items-center mt-4">
            <Check bind:check={loreSettings.recursiveScanning} name={language.recursiveScanning}/>
        </div>
        <div class="flex items-center mt-4">
            <Check bind:check={loreSettings.fullWordMatching} name={language.fullWordMatching}/>
        </div>
        <span class="text-textcolor mt-4 mb-2">{language.loreBookDepth}</span>
        <NumberInput size="sm" min={0} max={20} bind:value={loreSettings.scanDepth} />
        <span class="text-textcolor">{language.loreBookToken}</span>
        <NumberInput size="sm" min={0} max={4096} bind:value={loreSettings.tokenBudget} />
    {:else}
        <div class="flex items-center mt-4">
            <Check check={true} onChange={() => {
                void updateActiveCharacter({
                    loreSettings: {
                        tokenBudget: appSettings.loreBookToken,
                        scanDepth:appSettings.loreBookDepth,
                        recursiveScanning: false
                    }
                })
            }}
            name={language.useGlobalSettings}
            />
        </div>
    {/if}
    <div class="flex items-center mt-4">
        {#if appSettings.useExperimental}
            <Check bind:check={activeCharacterState.character!.lorePlus}
                name={language.lorePlus}
                onChange={() => void updateActiveCharacter({ lorePlus: activeCharacterState.character?.lorePlus })}
            ><Help key="lorePlus"></Help><Help key="experimental"></Help></Check>
        {/if}

    </div>
{/if}
{#if submenu !== 2}

<div class="text-textcolor2 mt-2 flex">
    <button onclick={() => {addLorebook(globalMode ? -1 : submenu)}} class="hover:text-textcolor cursor-pointer">
        <PlusIcon />
    </button>
    <button onclick={() => {
        exportLoreBook(globalMode ? 'sglobal' : submenu === 0 ? 'global' : 'local')
    }} class="hover:text-textcolor ml-1  cursor-pointer">
        <DownloadIcon />
    </button>
    <button onclick={() => {
        addLorebookFolder(globalMode ? -1 : submenu)
    }} class="hover:text-textcolor ml-2  cursor-pointer">
        <FolderPlusIcon />
    </button>
    <button onclick={() => {
        importLoreBook(globalMode ? 'sglobal' : submenu === 0 ? 'global' : 'local')
    }} class="hover:text-textcolor ml-2  cursor-pointer">
        <HardDriveUploadIcon />
    </button>
    {#if appSettings.bulkEnabling}
        <button onclick={() => {
            toggleCharacterLoreAlwaysActive()
        }} class="hover:text-textcolor ml-2 cursor-pointer flex items-center gap-1">
            {#if isAllCharacterLoreAlwaysActive()}
                <SunIcon />
            {:else}
                <LinkIcon />
            {/if}
            <span class="text-xs">CHAR</span>
        </button>
        <button onclick={() => {
            toggleChatLoreAlwaysActive()
        }} class="hover:text-textcolor ml-2 cursor-pointer flex items-center gap-1">
            {#if isAllChatLoreAlwaysActive()}
                <SunIcon />
            {:else}
                <LinkIcon />
            {/if}
            <span class="text-xs">CHAT</span>
        </button>
    {/if}
</div>

{/if}