<script lang="ts">
    import { alertConfirm } from "../../ts/gui/alert";
    import * as m from "src/paraglide/messages";
    
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
    import { SquarePenIcon, PlusIcon, TrashIcon, XIcon } from "@lucide/svelte";
    import TextInput from "../UI/GUI/TextInput.svelte";
    interface Props {
        close?: () => void;
    }
    let editMode = $state(false)
    let { close = () => {} }: Props = $props();

    type LoreBookState = Pick<SettingFields, "loreBook" | "loreBookPage">;
    const settingsKeys = ["loreBook", "loreBookPage"] as const;
    const settingsDefaults: LoreBookState = { loreBook: [], loreBookPage: 0 };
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
    let appSettings = $state<LoreBookState>({ loreBook: [], loreBookPage: 0 });
    let settingsInitialized = $state(false);
    let previousLoreBookState: LoreBookState | null = null;
    let lastSettingsSnapshot = "";

    $effect(() => {
        if (settingsInitialized || settingsQuery.data == null) return;
        const merged: LoreBookState = structuredClone($state.snapshot(settings));
        appSettings = merged;
        previousLoreBookState = structuredClone(merged);
        lastSettingsSnapshot = JSON.stringify($state.snapshot(merged));
        settingsInitialized = true;
    });

    $effect(() => {
        if (!settingsInitialized) return;
        const snapshot = $state.snapshot(appSettings);
        const serialized = JSON.stringify(snapshot);
        if (serialized === lastSettingsSnapshot) return;
        if (previousLoreBookState === null) {
            previousLoreBookState = structuredClone(snapshot);
            lastSettingsSnapshot = serialized;
            return;
        }
        const previous = previousLoreBookState;
        previousLoreBookState = structuredClone(snapshot);
        lastSettingsSnapshot = serialized;
        void (async () => {
            const sql = await getSqlStorage();
            if (JSON.stringify(previous.loreBook) !== JSON.stringify(snapshot.loreBook)) {
                await sql.setting.set("loreBook", snapshot.loreBook);
            }
            if (JSON.stringify(previous.loreBookPage) !== JSON.stringify(snapshot.loreBookPage)) {
                await sql.setting.set("loreBookPage", snapshot.loreBookPage);
            }
        })();
    });
</script>

<div class="absolute w-full h-full z-40 bg-black/50 flex justify-center items-center">
    <div class="bg-darkbg p-4 break-any rounded-md flex flex-col max-w-3xl w-96 max-h-full overflow-y-auto">
        <div class="flex items-center text-textcolor mb-4">
            <h2 class="mt-0 mb-0">{m.loreBook()}</h2>
            <div class="grow flex justify-end">
                <button class="text-textcolor2 hover:text-green-500 mr-2 cursor-pointer items-center" onclick={close}>
                    <XIcon size={24}/>
                </button>
            </div>
        </div>
        {#each appSettings.loreBook as lore, ind (ind)}
            <button onclick={() => {
                if(!editMode){
                    appSettings.loreBookPage = ind
                }
            }} class="flex items-center text-textcolor border-t-1 border-solid border-0 border-darkborderc p-2 cursor-pointer" class:bg-selected={ind === appSettings.loreBookPage}>
                {#if editMode}
                    <TextInput bind:value={appSettings.loreBook[ind].name} placeholder="string" padding={false}/>
                {:else}
                    <span>{lore.name}</span>
                {/if}
                <div class="grow flex justify-end">
                    <div class="text-textcolor2 hover:text-green-500 cursor-pointer" role="button" tabindex="0" onclick={async (e) => {
                        e.stopPropagation()
                        if(appSettings.loreBook.length === 1){
                            return
                        }
                        const d = await alertConfirm(`${m.removeConfirm()}${lore.name}`)
                        if(d){
                            appSettings.loreBookPage = 0
                            let loreBook = appSettings.loreBook
                            loreBook.splice(ind, 1)
                            appSettings.loreBook = loreBook
                        }
                    }} onkeydown={(e) => {
                        if(e.key === 'Enter'){
                            e.currentTarget.click()
                        }
                    }}>
                        <TrashIcon size={18}/>
                    </div>
                </div>
            </button>
        {/each}
        <div class="flex mt-2 items-center">
            <button class="text-textcolor2 hover:text-green-500 cursor-pointer mr-1" onclick={() => {
                let loreBooks = appSettings.loreBook
                let newLoreBook = {
                    name: `New LoreBook`,
                    data: []
                }
                loreBooks.push(newLoreBook)

                appSettings.loreBook = loreBooks
            }}>
                <PlusIcon/>
            </button>
            <button class="text-textcolor2 hover:text-green-500 cursor-pointer" onclick={() => {
                editMode = !editMode
            }}>
                <SquarePenIcon size={18}/>
            </button>
        </div>
    </div>
</div>

<style>
    .break-any{
        word-break: normal;
        overflow-wrap: anywhere;
    }
</style>