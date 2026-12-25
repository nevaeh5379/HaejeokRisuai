<script lang="ts">
    import { PinIcon } from '@lucide/svelte'
    import { loadoutModalStore, openPersonaList, openPresetList, selectedCharID, settingsOpen, SettingsMenuIndex, MobileGUI, MobileSideBar, openMobileSettingsPage } from 'src/ts/core/stores.svelte';
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import Button from '../UI/GUI/Button.svelte';
    import * as m from "src/paraglide/messages";
    import { getFullSettingsData } from 'src/ts/setting/utils';
    import { getModelInfo } from 'src/ts/model/modellist';
    import { createCustomModelsQuery } from "src/ts/model/customModelsQuery.svelte";
    import { get } from 'svelte/store';
    import SettingRenderer from '../Setting/SettingRenderer.svelte';
    import { checkPersonaBinded } from 'src/ts/util/util';

    const settingsKeys = ["customSidebarItems", "lastLoadedLoadoutName"] as const;
    const customModelsQuery = createCustomModelsQuery();
    const settingsDefaults = { customSidebarItems: [], lastLoadedLoadoutName: "" };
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

    const bindedPersonaQuery = createSqlQuery({
        domains: ["chat", "persona"],
        query: async () => {
            const chatId = activeSelection.chatId;
            if (!chatId) return null;
            const sql = await getSqlStorage();
            const chat = await sql.chat.read(chatId, "bindedPersona");
            if (!chat.bindedPersona) return null;
            try {
                return await sql.persona.read(chat.bindedPersona);
            } catch {
                return null;
            }
        },
    });
    const activePersonaQuery = createSqlQuery({
        domains: ["persona"],
        query: async () => {
            const sql = await getSqlStorage();
            const active = await sql.persona.active.get();
            const persona = active
                ? await active.get()
                : (await sql.persona.list(
                    { offset: 0, limit: 1 },
                    "name",
                    "icon",
                    "personaPrompt",
                    "note",
                    "largePortrait",
                ))[0] ?? null;
            return persona;
        },
    });
    const activePresetQuery = createSqlQuery({
        domains: ["preset"],
        query: async () => {
            const sql = await getSqlStorage();
            const active = await sql.preset.active.get();
            if (active) {
                const fields = await sql.preset.read(active.id, "name", "aiModel");
                return { ...fields, id: active.id };
            }
            const firstPreset = (await sql.preset.list({ offset: 0, limit: 1 })).at(0);
            if (!firstPreset) return null;
            const fields = await sql.preset.read(firstPreset.id, "name", "aiModel");
            return { ...fields, id: firstPreset.id };
        },
    });

    let bindedPersona = $derived(bindedPersonaQuery.data ?? null);
    let activePersona = $derived(activePersonaQuery.data ?? null);
    let activePresetFields = $derived(activePresetQuery.data ?? null);

    let personaName = $derived.by(() => {
        return bindedPersona?.name ?? activePersona?.name ?? 'User'
    })
</script>


<div class="rounded-sm flex flex-col w-full gap-2">

    {#each settings.customSidebarItems as item (item.id)}
        {#if item.type === 'model'}
            <Button onclick={() => {
                if ($MobileGUI) {
                    openMobileSettingsPage(1, $selectedCharID, $MobileSideBar, { submenu: 0, modelTab: 'main', title: m.mainModelCardTitle() || m.model() });
                } else {
                    $SettingsMenuIndex = 1;
                    settingsOpen.set(true);
                }
            }}>{
                getModelInfo(activePresetFields?.aiModel ?? '', {
                    customModels: customModelsQuery.data,
                }).fullName || activePresetFields?.aiModel || m.none()
            }</Button>
        {:else if item.type === 'preset'}
            <Button onclick={() => {
                openPresetList.set(!get(openPresetList))
            }}>{
                activePresetFields?.name
                ||
                m.presets()
            }</Button>
        {:else if item.type === 'loadout'}
            <Button onclick={() => {
                loadoutModalStore.open = !loadoutModalStore.open
            }}>{settings.lastLoadedLoadoutName || m.loadouts()}</Button>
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
                        <span class="text-xs text-textcolor2">{bindedPersona.note}</span>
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
                    const chatId = activeSelection.chatId
                    if (chatId) {
                        void (async () => {
                            const sql = await getSqlStorage()
                            await sql.chat.update(chatId, { bindedPersona: bound ? '' : currentPersona.id })
                        })()
                    }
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
