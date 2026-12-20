<script lang="ts">
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import type { loreSettings } from "@risuai/protocol/domain/database.ts";
    import { language } from "../../../lang";
    import { DownloadIcon, HardDriveUploadIcon, PlusIcon, SunIcon, LinkIcon, FolderPlusIcon } from "@lucide/svelte";
    import { addLorebook, addLorebookFolder, exportLoreBook, importLoreBook } from "../../../ts/process/lorebook/lorebook.svelte";
    import Check from "../../UI/GUI/CheckInput.svelte";
    import NumberInput from "../../UI/GUI/NumberInput.svelte";
    import LoreBookList from "./LoreBookList.svelte";
    import Help from "src/lib/Others/Help.svelte";

    const settingsKeys = [
        "loreBookToken",
        "loreBookDepth",
        "useExperimental",
        "bulkEnabling",
    ] as const;
    const settingsDefaults = {
        loreBookToken: 800,
        loreBookDepth: 5,
        useExperimental: false,
        bulkEnabling: false,
    };
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(settingsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(settingsKeys);
        },
    });
    const settings = $derived({
        ...settingsDefaults,
        ...(settingsQuery.data ?? {}),
    });

    const characterQuery = createSqlQuery({
        domains: ["character"],
        query: async () => {
            const chaId = activeSelection.chaId;
            if (!chaId) return null;
            const sql = await getSqlStorage();
            return sql.character.read(
                chaId,
                "type",
                "globalLore",
                "loreSettings",
                "lorePlus",
            );
        },
    });
    const chatQuery = createSqlQuery({
        domains: ["chat"],
        query: async () => {
            const chatId = activeSelection.chatId;
            if (!chatId) return null;
            const sql = await getSqlStorage();
            return sql.chat.read(chatId, "localLore");
        },
    });
    let character = $derived(characterQuery.data ?? null);
    let globalLore = $derived(character?.globalLore ?? []);
    let localLore = $derived(chatQuery.data?.localLore ?? []);

    function isGroupCharacter(value: { type?: string } | null | undefined): boolean {
        return value?.type === "group";
    }

    // Two-way bound loreSettings edits mutate local state; persist them with a
    // debounce so rapid edits coalesce into one write.
    let loreSettingsValue = $state<loreSettings | undefined>(undefined);
    let lastLoreSettingsJson = "null";
    let lastHydratedCharData: { loreSettings?: loreSettings } | null = null;
    $effect(() => {
        const chaId = activeSelection.chaId;
        const data = characterQuery.data;
        if (!chaId || !data) {
            loreSettingsValue = undefined;
            lastLoreSettingsJson = "null";
            lastHydratedCharData = null;
            return;
        }
        if (data === lastHydratedCharData) return;
        lastHydratedCharData = data;
        loreSettingsValue = data.loreSettings ? structuredClone($state.snapshot(data.loreSettings)) : undefined;
        lastLoreSettingsJson = JSON.stringify(loreSettingsValue ?? null);
    });
    $effect(() => {
        const chaId = activeSelection.chaId;
        if (!chaId) return;
        const json = JSON.stringify(loreSettingsValue ?? null);
        if (json === lastLoreSettingsJson) return;
        lastLoreSettingsJson = json;
        const timer = setTimeout(async () => {
            const current = loreSettingsValue ?? null;
            lastLoreSettingsJson = JSON.stringify(current);
            const chaId = activeSelection.chaId;
            if (!chaId) return;
            const sql = await getSqlStorage();
            await sql.character.update(chaId, {
                loreSettings: current ? structuredClone($state.snapshot(current)) : undefined,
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
        return globalLore.length > 0 ? globalLore.every((book) => book.alwaysActive) : false;
    }

    function isAllChatLoreAlwaysActive() {
        return localLore.length > 0 ? localLore.every((book) => book.alwaysActive) : false;
    }

    async function toggleCharacterLoreAlwaysActive() {
        if (globalLore.length === 0) return;
        const chaId = activeSelection.chaId;
        if (!chaId) return;
        
        const allActive = globalLore.every((book) => book.alwaysActive);
        const sql = await getSqlStorage();
        await sql.character.update(chaId, {
            globalLore: globalLore.map((book) => ({ ...book, alwaysActive: !allActive })),
        });
    }

    async function toggleChatLoreAlwaysActive() {
        if (localLore.length === 0) return;
        const chatId = activeSelection.chatId;
        if (!chatId) return;

        const allActive = localLore.every((book) => book.alwaysActive);
        const sql = await getSqlStorage();
        await sql.chat.update(chatId, {
            localLore: localLore.map((book) => ({ ...book, alwaysActive: !allActive })),
        });
    }
</script>

{#if !globalMode}
    <div class="rs-segmented-control flex w-full rounded-md border border-selected">
        <button onclick={() => {
            submenu = 0
        }} class="p-2 flex-1" class:bg-selected={submenu === 0}>
            <span>{isGroupCharacter(character) ? language.group : language.character}</span>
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
        <span class="text-textcolor2 mt-2 mb-6 text-sm">{submenu === 0 ? isGroupCharacter(character) ? language.groupLoreInfo : language.globalLoreInfo : language.localLoreInfo}</span>
    {/if}
    <LoreBookList globalMode={globalMode} submenu={submenu} lorePlus={(!globalMode) && character?.lorePlus} />
{:else}
    {#if loreSettingsValue}
        <div class="flex items-center mt-4">
            <Check check={false} onChange={async () => {
                loreSettingsValue = undefined
                const chaId = activeSelection.chaId
                if (!chaId) return
                const sql = await getSqlStorage()
                await sql.character.update(chaId, { loreSettings: undefined })
            }}
            name={language.useGlobalSettings}
            />
        </div>
        <div class="flex items-center mt-4">
            <Check bind:check={loreSettingsValue.recursiveScanning} name={language.recursiveScanning}/>
        </div>
        <div class="flex items-center mt-4">
            <Check bind:check={loreSettingsValue.fullWordMatching} name={language.fullWordMatching}/>
        </div>
        <span class="text-textcolor mt-4 mb-2">{language.loreBookDepth}</span>
        <NumberInput size="sm" min={0} max={20} bind:value={loreSettingsValue.scanDepth} />
        <span class="text-textcolor">{language.loreBookToken}</span>
        <NumberInput size="sm" min={0} max={4096} bind:value={loreSettingsValue.tokenBudget} />
    {:else}
        <div class="flex items-center mt-4">
            <Check check={true} onChange={async () => {
                const chaId = activeSelection.chaId
                if (!chaId) return
                const sql = await getSqlStorage()
                await sql.character.update(chaId, {
                    loreSettings: {
                        tokenBudget: settings.loreBookToken,
                        scanDepth: settings.loreBookDepth,
                        recursiveScanning: false
                    }
                })
            }}
            name={language.useGlobalSettings}
            />
        </div>
    {/if}
    <div class="flex items-center mt-4">
        {#if settings.useExperimental}
            <Check check={character?.lorePlus ?? false}
                name={language.lorePlus}
                onChange={async (value: boolean) => {
                    const chaId = activeSelection.chaId
                    if (!chaId) return
                    const sql = await getSqlStorage()
                    await sql.character.update(chaId, { lorePlus: value })
                }}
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
    {#if settings.bulkEnabling}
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