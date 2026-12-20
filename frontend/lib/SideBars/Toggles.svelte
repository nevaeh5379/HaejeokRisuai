<script lang="ts">

  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
import { getModuleToggles } from "src/ts/process/modules/modules";
    import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { parseToggleSyntax, type sidebarToggle, type sidebarToggleGroup } from "src/ts/util/util";
    import { language } from "src/lang";
import type { PromptItem } from "@risuai/protocol/domain/promptTypes.ts";

    import Accordion from '../UI/Accordion.svelte'
    import CheckInput from "../UI/GUI/CheckInput.svelte";
    import SelectInput from "../UI/GUI/SelectInput.svelte";
    import OptionInput from "../UI/GUI/OptionInput.svelte";
    import TextAreaInput from '../UI/GUI/TextAreaInput.svelte'
    import TextInput from "../UI/GUI/TextInput.svelte";
    import CustomSideBar from "./CustomSidebar.svelte";
    import { getGlobalChatVar, isLocallyHandledGlobalChatVar, removeLocallyHandledGlobalChatVar, setGlobalChatVar } from "src/ts/parser/chatVar.svelte";

    interface Props {
        noContainer?: boolean
    }

    let { noContainer }: Props = $props();

    const jailbreakToggleToken = '{{jbtoggled}}'
    const usesJailbreakToggle = (value?: string) =>
        typeof value === 'string' && value.includes(jailbreakToggleToken)
    const templateUsesJailbreakToggle = (template: PromptItem[]) =>
        template.some(item => {
            if (item.type === 'jailbreak') {
                return true
            }
            if ('text' in item && usesJailbreakToggle(item.text)) {
                // plain, jailbreak, cot
                return true
            }
            if ('innerFormat' in item && usesJailbreakToggle(item.innerFormat)) {
                // persona, description, lorebook, postEverything, memory
                return true
            }
            if ('defaultText' in item && usesJailbreakToggle(item.defaultText)) {
                // author note
                return true
            }
            return false
        })

    const settingsKeys = ["jailbreakToggle", "supaModelType", "hanuraiEnable", "hypaV3", "hypaMemory"] as const;
    const settingsDefaults = {
        jailbreakToggle: false,
        supaModelType: "none",
        hanuraiEnable: false,
        hypaV3: false,
        hypaMemory: false,
    };
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(settingsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(settingsKeys);
        },
    });
    const settings = $derived({ ...settingsDefaults, ...(settingsQuery.data ?? {}) });
    const presetQuery = createSqlQuery({
        domains: ["preset"],
        query: async () => {
            const sql = await getSqlStorage();
            const active = await sql.preset.active.get();
            if (active) {
                const fields = await active.get("promptTemplate", "jailbreak", "customPromptTemplateToggle");
                return { ...fields, id: active.id };
            }
            const first = await sql.preset.list({ offset: 0, limit: 1 });
            if (first.length === 0) return null;
            const fields = await sql.preset.read(first[0].id, "promptTemplate", "jailbreak", "customPromptTemplateToggle");
            return { ...fields, id: first[0].id };
        },
    });
    const charQuery = createSqlQuery({
        domains: ["character"],
        query: async () => {
            const chaId = activeSelection.chaId;
            if (!chaId) return null;
            const sql = await getSqlStorage();
            return sql.character.read(chaId, "customModuleToggle", "supaMemory");
        },
    });
    const moduleTogglesQuery = createSqlQuery({
        domains: ["character", "chat", "module", "persona", "preset"],
        query: async () => {
            activeSelection.chaId;
            activeSelection.chatId;
            return getModuleToggles();
        },
    });
    const activeChatQuery = createSqlQuery({
        domains: ["chat"],
        query: async () => {
            const chatId = activeSelection.chatId;
            if (!chatId) return null;
            const sql = await getSqlStorage();
            return sql.chat.read(chatId, "useLocallySetGlobalVariables");
        },
    });
    let activePresetFields = $derived(presetQuery.data ?? null);
    let charData = $derived(charQuery.data ?? null);

    let hasJailbreakPrompt = $derived.by(() => {
        const template = activePresetFields?.promptTemplate
        if (!template) {
            return (activePresetFields?.jailbreak ?? '').trim().length > 0
        }
        return templateUsesJailbreakToggle(template)
    })

    let charToggle = $derived(charData?.customModuleToggle)

    let groupedToggles = $derived.by(() => {
        const ungrouped = parseToggleSyntax(
            (activePresetFields?.customPromptTemplateToggle ?? '') + '\n' +
            (moduleTogglesQuery.data ?? '') + '\n' +
            (charToggle ?? '')
        )

        let groupOpen = false
        // group toggles together between group ... groupEnd
        return ungrouped.reduce<sidebarToggle[]>((acc, toggle) => {
            if (toggle.type === 'group') {
                groupOpen = true
                acc.push(toggle)
            } else if (toggle.type === 'groupEnd') {
                groupOpen = false
            } else if (groupOpen) {
                (acc.at(-1) as sidebarToggleGroup).children.push(toggle)
            } else {
                acc.push(toggle)
            }
            return acc
        }, [])
    })

    const getGlobalChatVarNH = (key: string) => {
        const value = getGlobalChatVar(key)
        return value === 'null' ? '' : value
    }
</script>

{#snippet localToggle(toggle: sidebarToggle)}
    {#if isLocallyHandledGlobalChatVar(`toggle_${toggle.key}`)}
        <button
            type="button"
            aria-label={language.localToggles}
            onclick={() => {
                removeLocallyHandledGlobalChatVar(`toggle_${toggle.key}`)
            }}
        >📌</button>
    {/if}
{/snippet}

{#snippet getToggleDisplayName(toggle: sidebarToggle)}
    {toggle.value}{@render localToggle(toggle)}
{/snippet}

{#snippet toggles(items: sidebarToggle[], reverse: boolean = false)}
    {#each items as toggle, index}
        {#if toggle.type === 'group' && toggle.children.length > 0}
            <div class="w-full">
                <Accordion styled name={toggle.value}>
                    {@render toggles((toggle as sidebarToggleGroup).children, reverse)}
                </Accordion>
            </div>
        {:else if toggle.type === 'select'}
            <div class="w-full flex gap-2 mt-2 items-center">
                <span>{@render getToggleDisplayName(toggle)}</span>
                <SelectInput className="w-32" value={getGlobalChatVarNH(`toggle_${toggle.key}`)} onchange={(e) => {
                    setGlobalChatVar(`toggle_${toggle.key}`, e.currentTarget.value)
                }}>
                    {#each toggle.options as option, i}
                        <OptionInput value={i.toString()}>{option}</OptionInput>
                    {/each}
                </SelectInput>
            </div>
        {:else if toggle.type === 'text'}
            <div class="w-full flex gap-2 mt-2 items-center">
                <span>{@render getToggleDisplayName(toggle)}</span>
                <TextInput className="w-32" value={getGlobalChatVarNH(`toggle_${toggle.key}`)} onchange={(e) => {
                    setGlobalChatVar(`toggle_${toggle.key}`, e.currentTarget.value)
                }} />
            </div>
        {:else if toggle.type === 'textarea'}
            <div class="w-full flex gap-2 mt-2 items-start">
                <span class="mt-1.5">{@render getToggleDisplayName(toggle)}</span>
                <TextAreaInput className="w-32" height='20' value={getGlobalChatVarNH(`toggle_${toggle.key}`)} onchange={(e) => {
                    if(e.currentTarget instanceof HTMLDivElement){
                        setGlobalChatVar(`toggle_${toggle.key}`, e.currentTarget.innerText)
                    } else {
                        setGlobalChatVar(`toggle_${toggle.key}`, e.currentTarget.value)
                    }
                }} />
            </div>
        {:else if toggle.type === 'caption'}
            <div class="w-full mt-1 text-xs text-textcolor2">
                {toggle.value}
            </div>
        {:else if toggle.type === 'divider'}
            <!-- Prevent multiple dividers appearing in a row -->
            {#if index === 0 || items[index - 1]?.type !== 'divider' || items[index - 1]?.value !== toggle.value}
                <div class="w-full min-h-5 flex gap-2 mt-2 items-center">
                    {#if toggle.value}
                        <span class="shrink-0">{@render getToggleDisplayName(toggle)}</span>
                    {/if}
                    <hr class="border-t border-darkborderc m-0 grow" />
                </div>
            {/if}
        {:else}
            <div class="w-full flex mt-2 items-center">
                <CheckInput check={getGlobalChatVarNH(`toggle_${toggle.key}`) === '1'} reverse={reverse} name={toggle.value} onChange={() => {
                    setGlobalChatVar(`toggle_${toggle.key}`, getGlobalChatVarNH(`toggle_${toggle.key}`) === '1' ? '0' : '1')
                }}>
                    {@render localToggle(toggle)}
                </CheckInput>
            </div>
        {/if}
    {/each}
{/snippet}

{#if !noContainer && groupedToggles.length > 4}
    <div class="h-48 border-darkborderc p-2 border rounded-sm flex flex-col items-start mt-2 overflow-y-auto">
        <CustomSideBar />

        {#if hasJailbreakPrompt}
            <div class="flex mt-2 items-center w-full">
                <CheckInput check={settings.jailbreakToggle} name={language.jailbreakToggle} reverse onChange={async (value: boolean) => {
                    const sql = await getSqlStorage();
                    await sql.setting.set("jailbreakToggle", value);
                }} />
            </div>
        {/if}

        {@render toggles(groupedToggles, true)}
        {#if charData && (settings.supaModelType !== 'none' || settings.hanuraiEnable || settings.hypaV3)}
            <div class="flex mt-2 items-center w-full">
                <CheckInput check={charData?.supaMemory ?? false} onChange={() => void (async () => {
                    const chaId = activeSelection.chaId;
                    if (!chaId) return;
                    const sql = await getSqlStorage();
                    await sql.character.update(chaId, { supaMemory: !(charData?.supaMemory ?? false) });
                })()} reverse name={settings.hypaV3 ? language.ToggleHypaMemory : settings.hanuraiEnable ? language.hanuraiMemory : settings.hypaMemory ? language.ToggleHypaMemory : language.ToggleSuperMemory}/>
            </div>
        {/if}
    </div>
{:else}
    <CustomSideBar />

    {#if hasJailbreakPrompt}
        <div class="flex mt-2 items-center">
            <CheckInput check={settings.jailbreakToggle} name={language.jailbreakToggle} onChange={async (value: boolean) => {
                const sql = await getSqlStorage();
                await sql.setting.set("jailbreakToggle", value);
            }} />
        </div>
    {/if}
    {@render toggles(groupedToggles)}
    {#if charData && (settings.supaModelType !== 'none' || settings.hanuraiEnable || settings.hypaV3)}
        <div class="flex mt-2 items-center">
            <CheckInput check={charData?.supaMemory ?? false} onChange={() => void (async () => {
                    const chaId = activeSelection.chaId;
                    if (!chaId) return;
                    const sql = await getSqlStorage();
                    await sql.character.update(chaId, { supaMemory: !(charData?.supaMemory ?? false) });
                })()} name={settings.hypaV3 ? language.ToggleHypaMemory : settings.hanuraiEnable ? language.hanuraiMemory : settings.hypaMemory ? language.ToggleHypaMemory : language.ToggleSuperMemory}/>
        </div>
    {/if}
    {#if charData}
        <div class="flex mt-2 items-center w-full">
            <CheckInput check={activeChatQuery.data?.useLocallySetGlobalVariables ?? false} name={language.localToggles} onChange={() => {
                void (async () => {
                    const chatId = activeSelection.chatId;
                    if (!chatId) return;
                    const sql = await getSqlStorage();
                    await sql.chat.update(chatId, {
                        useLocallySetGlobalVariables: !(activeChatQuery.data?.useLocallySetGlobalVariables ?? false),
                    });
                })();
            }} />
        </div>
    {/if}
{/if}
