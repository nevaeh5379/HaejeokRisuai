<script lang="ts">
    import { characterStore } from "src/ts/stores/domain/characterStore.svelte";
import { onMount } from 'svelte';
    import { popUpEditorStore } from '../../ts/stores.svelte';
    import { settingsStore } from 'src/ts/stores/domain';
    import type MonacoEditorType from './MonacoEditor.svelte';
    import { language } from 'src/lang';
    import { ParseMarkdown, risuChatParser } from "src/ts/parser/parser.svelte";
    import { tokenize } from 'src/ts/tokenizer';
    import Toggles from '../SideBars/Toggles.svelte';
    import { isMobileOrTablet } from 'src/ts/platform';
    

    let languageMode = $state(popUpEditorStore.language || 'markdown');
    let previewing = $state(false);
    let tokens = $state(0);
    let MonacoComponent: (typeof MonacoEditorType)|null = $state(null)
    let showToggles = $state(false)
    let viewportHeight = $state<number | null>(null)
    let viewportTop = $state(0)

    let chatParserValue = $derived.by(() => {
        if(!previewing){
            return ''
        }

        try {
            $state.snapshot(settingsStore.state.globalChatVariables)
        } catch (error) {
            
        }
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
        import('./MonacoEditor.svelte').then((module) => {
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
        class="bg-darkbg w-full h-full sm:w-11/12 sm:h-11/12 sm:rounded-lg pt-[max(0.5rem,env(safe-area-inset-top))] pb-[max(0.5rem,env(safe-area-inset-bottom))] pl-[max(0.5rem,env(safe-area-inset-left))] pr-[max(0.5rem,env(safe-area-inset-right))] sm:p-4 flex flex-col gap-2 min-h-0"
        onclick={(e) => e.stopPropagation()}
    >
        <!-- <h2 class="text-xl font-bold">Popup Editor</h2> -->
         <!-- Header Toolbar -->
         <div class="flex items-center justify-between gap-2 min-w-0 shrink-0">
            <h2 class="text-base sm:text-xl font-bold truncate">{language.hotkeyDesc.popupEditor}</h2>
            <div class="flex items-center gap-1.5 sm:gap-2 shrink-0">
                {#if ['markdown', 'cbs'].includes(languageMode)}
                    {#if !previewing}
                        <select
                            bind:value={languageMode}
                            class="risu-select bg-bgcolor border-none rounded px-2 py-1 text-xs sm:text-sm"
                        >
                            <option value="markdown">Markdown</option>
                            <option value="cbs" disabled>CBS</option>
                        </select>
                    {/if}
                    <button
                        type="button"
                        class="bg-blue-500 text-white px-2.5 sm:px-3 py-1.5 sm:py-1 rounded text-sm hover:bg-blue-600 transition touch-manipulation"
                        onclick={() => (previewing = !previewing)}
                    >
                        {previewing ? language.edit : language.preview}
                    </button>
                {:else}
                    <span class="bg-bgcolor border-none rounded px-2 py-1 text-xs sm:text-sm">{languageMode}</span>
                {/if}
                <button
                    type="button"
                    class="bg-red-500 text-white px-3 py-1.5 sm:py-1 rounded text-sm hover:bg-red-600 transition touch-manipulation"
                    aria-label="Close"
                    onclick={() => (popUpEditorStore.open = false)}
                >
                    X
                </button>
            </div>
        </div>
        <div class="flex-1 min-h-0 rounded-md overflow-hidden border border-darkborderc">
            {#if previewing}
                <div class="h-full w-full flex flex-col md:flex-row min-h-0">
                    <div class="flex-1 min-h-0 flex flex-col gap-2 sm:gap-4 overflow-hidden">
                        <div class="flex-1 min-h-0 overflow-y-auto overflow-x-auto max-w-full border border-darkborderc bg-bgcolor p-3 sm:p-4">
                            <pre class="m-0 whitespace-pre-wrap break-words text-sm">{chatParserValue}</pre>
                        </div>

                        <div class="text-sm px-3 py-2 sm:p-4 text-gray-500 flex items-center overflow-x-auto shrink-0">
                            <button
                                type="button"
                                class={{
                                    "bg-blue-500 text-white hover:bg-blue-600": showToggles,
                                    "bg-gray-500 text-white hover:bg-gray-600": !showToggles,
                                    "px-3 py-1.5 sm:py-1 rounded transition shrink-0 touch-manipulation": true,
                                }}
                                onclick={() => {
                                    showToggles = !showToggles
                                }}
                            >{language.customPromptTemplateToggle}</button>

                            <span class="ml-4 shrink-0">{language.tokens}: {tokens}</span>
                        </div>
                    </div>

                    {#if showToggles}
                        <div class="w-full h-1/2 md:h-auto md:w-96 border-t md:border-t-0 md:border-l border-darkborderc overflow-y-auto p-3 sm:p-4 shrink-0">

                            <Toggles noContainer />
                        </div>
                    {/if}
                </div>
            {:else if MonacoComponent}
                <MonacoComponent bind:value={popUpEditorStore.value} language={languageMode} theme="vs-dark" />
            {:else}
                <div class="flex items-center justify-center h-full text-gray-500">{language.loading}</div>
            {/if}
        </div>
    </div>
</div>
