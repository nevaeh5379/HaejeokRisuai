<script lang="ts">
    
import { onMount } from 'svelte';
    import { popUpEditorStore } from '../../ts/core/stores.svelte';
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import type MonacoEditorType from './MonacoEditor.svelte';
    import * as m from "src/paraglide/messages";
    import { risuChatParser } from "src/ts/parser/parser.svelte";
    import { tokenize } from 'src/ts/tokenizer/tokenizer';
    import Toggles from '../SideBars/Toggles.svelte';
    import { isMobileOrTablet } from 'src/ts/core/platform';
    

    let languageMode = $state(popUpEditorStore.language || 'markdown');
    let previewing = $state(false);
    let tokens = $state(0);
    let MonacoComponent: (typeof MonacoEditorType)|null = $state(null)
    let showToggles = $state(false)
    let viewportHeight = $state<number | null>(null)
    let viewportTop = $state(0)

    const settingsKeys = ["globalChatVariables"] as const;
    const settingsDefaults = { globalChatVariables: {} };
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

    let chatParserValue = $derived.by(() => {
        if(!previewing){
            return ''
        }

        void settings.globalChatVariables;
        return risuChatParser(popUpEditorStore.value)
    })

    $effect(() => {
        if(!previewing){
            return
        }
        tokenize(chatParserValue).then((toks) => {
            tokens = toks
        }).catch(() => {
            tokens = 0
        })
    })

    onMount(() => {
        void import('./MonacoEditor.svelte').then((module) => {
            MonacoComponent = module.default;
        });

        const vv = isMobileOrTablet() ? window.visualViewport : null;
        if (!vv) {
            return;
        }

        const updateViewport = () => {
            viewportHeight = vv.height;
            viewportTop = vv.offsetTop;
        };

        updateViewport();
        vv.addEventListener('resize', updateViewport);
        vv.addEventListener('scroll', updateViewport);

        return () => {
            vv.removeEventListener('resize', updateViewport);
            vv.removeEventListener('scroll', updateViewport);
        };
    });
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
    class="fixed left-0 w-full bg-black/50 backdrop-blur-sm flex items-center justify-center z-[950] no-gesture"
    style:top={viewportHeight !== null ? `${viewportTop}px` : '0px'}
    style:height={viewportHeight !== null ? `${viewportHeight}px` : '100%'}
    data-no-swipe="true"
    onclick={() => (popUpEditorStore.open = false)}
>
    <div
        class="bg-darkbg rounded-lg p-3 sm:p-4 w-[96vw] h-[94%] sm:w-11/12 sm:h-11/12 flex flex-col gap-2"
        onclick={(e) => e.stopPropagation()}
    >
        <!-- <h2 class="text-xl font-bold">Popup Editor</h2> -->
         <!-- Header Toolbar -->
         <div class="flex items-center justify-between">
            <h2 class="text-xl font-bold">Popup Editor</h2>
            <div class="flex items-center gap-2">
                {#if ['markdown', 'cbs'].includes(languageMode)}
                    {#if !previewing}
                        <select
                            bind:value={languageMode}
                            class="risu-select bg-bgcolor border-none rounded px-2 py-1 text-sm"
                        >
                            <option value="markdown">Markdown</option>
                            <option value="cbs" disabled>CBS</option>
                        </select>
                    {/if}
                    <button
                        class="bg-blue-500 text-white px-3 py-1 rounded hover:bg-blue-600 transition"
                        onclick={() => (previewing = !previewing)}
                    >
                        {previewing ? m.edit() : m.preview()}
                    </button>
                {:else}
                    <span class="bg-bgcolor border-none rounded px-2 py-1 text-sm">{languageMode}</span>
                {/if}
                <button
                    class="bg-red-500 text-white px-3 py-1 rounded hover:bg-red-600 transition"
                    onclick={() => (popUpEditorStore.open = false)}
                >
                    X
                </button>
            </div>
        </div>
        <div class="flex-1 rounded-md overflow-hidden border border-darkborderc">
            {#if previewing}
                <div class="h-full w-full flex">
                    <div class="flex-1 flex flex-col gap-4 overflow-hidden">
                        <div class="flex-1 overflow-y-auto overflow-x-auto max-w-full border border-darkborderc bg-bgcolor p-4">
                            <pre class="m-0">{chatParserValue}</pre>
                        </div>

                        <div class="text-sm p-4 text-gray-500 flex overflow-x-auto">
                            <button class={{
                                "bg-blue-500 text-white hover:bg-blue-600": showToggles,
                                "bg-gray-500 text-white hover:bg-gray-600": !showToggles,
                                "px-3 py-1 rounded transition": true,
                            }} onclick={() => {
                                showToggles = !showToggles
                            }}>{m.customPromptTemplateToggle()}</button>

                            <span class="ml-4">{m.tokens()}: {tokens}</span>
                        </div>
                    </div>

                    {#if showToggles}
                        <div class="w-96 border-l border-darkborderc overflow-y-auto p-4">

                            <Toggles noContainer />
                        </div>
                    {/if}
                </div>
            {:else if MonacoComponent}
                <MonacoComponent bind:value={popUpEditorStore.value} language={languageMode} theme="vs-dark" />
            {:else}
                <div class="flex items-center justify-center h-full text-gray-500">{m.loading()}</div>
            {/if}
        </div>
    </div>
</div>
