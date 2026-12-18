<script lang="ts">
    import { Cog, PinIcon } from '@lucide/svelte'
    import { loadoutModalStore, openPersonaList, openPresetList, selectedCharID, settingsOpen, SettingsMenuIndex, MobileGUI, MobileSideBar, openMobileSettingsPage } from 'src/ts/stores.svelte';
    import { createSettingsQuery, createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
    import { updateActiveChat } from "src/ts/storage/sql/characterActions";
    import { loadActivePersona, loadPersonaById } from "src/ts/storage/sql/personaActions";
    import { readActivePresetFields } from "src/ts/storage/sql/presetActions";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import Button from '../UI/GUI/Button.svelte';
import type { CustomSideBarItem } from "@risuai/protocol/domain/database.ts";
    import { language } from 'src/lang';
    import TextInput from '../UI/GUI/TextInput.svelte';
    import { getFullSettingsData } from 'src/ts/setting/utils';
    import { getModelInfo } from 'src/ts/model/modellist';
    import { get } from 'svelte/store';
    import SettingRenderer from '../Setting/SettingRenderer.svelte';
    import { checkPersonaBinded } from 'src/ts/util';
    import { v4 } from 'uuid';
    let configPage:'list'|'add'|'addSettingsSubmenu' = $state('list')
    let search = $state('')

    const settingsQuery = createSettingsQuery(
        ["customSidebarItems", "lastLoadedLoadoutName"],
        { customSidebarItems: [], lastLoadedLoadoutName: "" },
    );
    const settings = $derived(settingsQuery.values);

    const bindedPersonaQuery = createSqlQuery({
        domains: ["chat", "persona"],
        query: async () => {
            const chatId = activeSelection.chatId;
            if (!chatId) return null;
            const sql = await getSqlStorage();
            const chat = await sql.chat.read(chatId, "bindedPersona");
            if (!chat.bindedPersona) return null;
            return loadPersonaById(chat.bindedPersona, sql);
        },
    });
    const activePersonaQuery = createSqlQuery({
        domains: ["persona"],
        query: () => loadActivePersona(),
    });
    const activePresetQuery = createSqlQuery({
        domains: ["preset"],
        query: () => readActivePresetFields(["name", "aiModel"]),
    });

    let bindedPersona = $derived(bindedPersonaQuery.data ?? null);
    let activePersona = $derived(activePersonaQuery.data ?? null);
    let activePresetFields = $derived(activePresetQuery.data ?? null);

    let personaName = $derived.by(() => {
        return bindedPersona?.name ?? activePersona?.name ?? 'User'
    })
</script>


<div class="rounded-sm flex flex-col w-full gap-2">

    {#each settings.customSidebarItems as item}
        {#if item.type === 'model'}
            <Button onclick={() => {
                if ($MobileGUI) {
                    openMobileSettingsPage(1, $selectedCharID, $MobileSideBar, { submenu: 0, modelTab: 'main', title: language.mainModelCardTitle || language.model });
                } else {
                    $SettingsMenuIndex = 1;
                    settingsOpen.set(true);
                }
            }}>{
                getModelInfo(activePresetFields?.aiModel ?? '')?.fullName || activePresetFields?.aiModel || language.none
            }</Button>
        {:else if item.type === 'preset'}
            <Button onclick={() => {
                openPresetList.set(!get(openPresetList))
            }}>{
                activePresetFields?.name
                ||
                language.presets
            }</Button>
        {:else if item.type === 'loadout'}
            <Button onclick={() => {
                loadoutModalStore.open = !loadoutModalStore.open
            }}>{settings.lastLoadedLoadoutName || language.loadouts}</Button>
        {:else if item.type === 'persona'}
            <Button className="flex" onclick={() => {
                if(bindedPersona){
                    return
                }
                openPersonaList.set(!get(openPersonaList))
            }}>
                <div class="flex-1 flex-col flex text-left">
                    <span>{personaName}</span>
                    {#if bindedPersona?.note}
                        <span class="text-xs text-textcolor2">{bindedPersona?.note}</span>
                    {/if}
                </div>

                <button class={{
                    "ml-2": true,
                    "text-textcolor2": !bindedPersona,
                    "text-textcolor": bindedPersona
                }} onclick={async (e) => {
                    e.stopPropagation()
                    const currentPersona = activePersona
                    if(!currentPersona) return
                    const bound = await checkPersonaBinded()
                    void updateActiveChat({ bindedPersona: bound ? '' : currentPersona.id })
                }}>
                    <PinIcon size={20} />
                </button>
            </Button>
        {:else if item.type === 'setting'}
            <SettingRenderer items={
                getFullSettingsData().filter(s => s.id === item.subType)
            } />
        {/if}
    {/each}
</div>
