<script lang="ts">
    import Check from "src/lib/UI/GUI/CheckInput.svelte";
    import * as m from "src/paraglide/messages";
    import Help from "src/lib/Others/Help.svelte";
    import TextAreaInput from "src/lib/UI/GUI/TextAreaInput.svelte";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import DropList from "src/lib/SideBars/DropList.svelte";
    import PromptSettings from "./PromptSettings.svelte";
    import { openPresetList } from "src/ts/core/stores.svelte";
    import type { BotPresetSettings } from "./BotSettingsHelpers";

    interface TokenCounts {
        mainPrompt: number;
        jailbreak: number;
        globalNote: number;
    }

    interface Props {
        activePreset: BotPresetSettings;
        submenu: number;
        tokens: TokenCounts;
        goPromptTemplate?: () => void;
    }

    let { activePreset = $bindable(), submenu, tokens = $bindable(), goPromptTemplate = () => {} }: Props = $props();
</script>

{#if submenu === 2 || submenu === -1}
    {#if !activePreset.promptTemplate}
        <span class="text-textcolor">{m.mainPrompt()} <Help key="mainprompt"/></span>
        <TextAreaInput fullwidth autocomplete="off" height="32" bind:value={activePreset.mainPrompt}></TextAreaInput>
        <span class="text-textcolor2 mb-6 text-sm mt-2">{tokens.mainPrompt} {m.tokens()}</span>
        <span class="text-textcolor">{m.jailbreakPrompt()} <Help key="jailbreak"/></span>
        <TextAreaInput fullwidth autocomplete="off" height="32" bind:value={activePreset.jailbreak}></TextAreaInput>
        <span class="text-textcolor2 mb-6 text-sm mt-2">{tokens.jailbreak} {m.tokens()}</span>
        <span class="text-textcolor">{m.globalNote()} <Help key="globalNote"/></span>
        <TextAreaInput fullwidth autocomplete="off" height="32" bind:value={activePreset.globalNote}></TextAreaInput>
        <span class="text-textcolor2 mb-6 text-sm mt-2">{tokens.globalNote} {m.tokens()}</span>
        <span class="text-textcolor mb-2 mt-4">{m.formatingOrder()} <Help key="formatOrder"/></span>
        <DropList bind:list={activePreset.formatingOrder} />
        <div class="flex items-center mt-4">
            <Check bind:check={activePreset.promptPreprocess} name={m.promptPreprocess()}/>
        </div>
    {:else if submenu === 2}
        <PromptSettings mode='inline' />
    {/if}
{/if}

{#if activePreset.promptTemplate && submenu === -1}
    <div class="mt-2">
        <Button onclick={goPromptTemplate} size="sm">{m.promptTemplate()}</Button>
    </div>
{/if}
{#if submenu === -1}
    <Button onclick={() => {$openPresetList = true}} className="mt-4">{m.presets()}</Button>
{/if}
