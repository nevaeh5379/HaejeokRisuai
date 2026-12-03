<script lang="ts">
    import { Cog, PinIcon } from '@lucide/svelte'
    import { loadoutModalStore, openPersonaList, openPresetList, selectedCharID, settingsOpen, SettingsMenuIndex, MobileGUI, MobileSideBar, openMobileSettingsPage } from 'src/ts/stores.svelte';
    import { appSettings } from "src/ts/storage/sql/settingsStorage.svelte";
import { charactersState } from "src/ts/storage/sql/characterStorage.svelte";
    import { activePreset, presetMeta } from 'src/ts/storage/sql/presetStorage.svelte';
    import { activePersonaState } from 'src/ts/storage/sql/activePersona.svelte';
    import Button from '../UI/GUI/Button.svelte';
import type { CustomSideBarItem } from "@risuai/protocol/domain/database.ts";
    import { language } from 'src/lang';
    import TextInput from '../UI/GUI/TextInput.svelte';
    import { getFullSettingsData } from 'src/ts/setting/utils';
    import { getModelInfo } from 'src/ts/model/modellist';
    import { get } from 'svelte/store';
    import SettingRenderer from '../Setting/SettingRenderer.svelte';
    import { checkPersonaBinded, getUserName } from 'src/ts/util';
    import { v4 } from 'uuid';
    let configPage:'list'|'add'|'addSettingsSubmenu' = $state('list')
    let search = $state('')

    let bindedPersona = $derived.by(() => {

        charactersState.list[$selectedCharID].chatPage
        return checkPersonaBinded()
    })

    let personaName = $derived.by(() => {
        return bindedPersona?.name ?? activePersonaState.active?.name ?? 'User'
    })
</script>


<div class="rounded-sm flex flex-col w-full gap-2">

    {#each appSettings.customSidebarItems as item}
        {#if item.type === 'model'}
            <Button onclick={() => {
                if ($MobileGUI) {
                    openMobileSettingsPage(1, $selectedCharID, $MobileSideBar, { submenu: 0, modelTab: 'main', title: language.mainModelCardTitle || language.model });
                } else {
                    $SettingsMenuIndex = 1;
                    settingsOpen.set(true);
                }
            }}>{
                getModelInfo(activePreset.aiModel)?.fullName || activePreset.aiModel || language.none
            }</Button>
        {:else if item.type === 'preset'}
            <Button onclick={() => {
                openPresetList.set(!get(openPresetList))
            }}>{
                presetMeta.activeName
                ||
                language.presets
            }</Button>
        {:else if item.type === 'loadout'}
            <Button onclick={() => {
                loadoutModalStore.open = !loadoutModalStore.open
            }}>{appSettings.lastLoadedLoadoutName || language.loadouts}</Button>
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
                }} onclick={(e) => {
                    e.stopPropagation()
                    const chatIndex = charactersState.list[$selectedCharID].chatPage
                    const currentPersona = activePersonaState.active
                    if(!currentPersona) return
                    if(checkPersonaBinded()) {
                        charactersState.list[$selectedCharID].chats[chatIndex].bindedPersona = ''
                    }
                    else{
                        charactersState.list[$selectedCharID].chats[chatIndex].bindedPersona = currentPersona.id
                    }
                }}>
                    <PinIcon size={20} />
                </button>
            </Button>
        {:else if item.type === 'setting'}
            <SettingRenderer items={
                [getFullSettingsData().find(s => s.id === item.subType)]
            } />
        {/if}
    {/each}
</div>
