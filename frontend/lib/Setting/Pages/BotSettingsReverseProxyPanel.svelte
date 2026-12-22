<script lang="ts">
    import * as m from "src/paraglide/messages";
    import Help from "src/lib/Others/Help.svelte";
    import { tokenizerList } from "src/ts/tokenizer/tokenizer";
    import { LLMFormat } from "src/ts/model/modellist";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import BotSettingsProviderSection from "./BotSettingsProviderSection.svelte";
    import BotSettingsProviderRoleSelector from "./BotSettingsProviderRoleSelector.svelte";
    import {
        getProviderModelOverride,
        parseAllowedLLMFormat,
        type BotPresetSettings,
        type BotSettings,
        type ProviderRole,
    } from "./BotSettingsHelpers";

    const proxyFormats: [typeof LLMFormat.OpenAICompatible, typeof LLMFormat.OpenAIResponseAPI, typeof LLMFormat.Anthropic, typeof LLMFormat.Mistral, typeof LLMFormat.GoogleCloud, typeof LLMFormat.Cohere] = [
        LLMFormat.OpenAICompatible,
        LLMFormat.OpenAIResponseAPI,
        LLMFormat.Anthropic,
        LLMFormat.Mistral,
        LLMFormat.GoogleCloud,
        LLMFormat.Cohere,
    ];

    interface Props {
        appSettings: BotSettings;
        activePreset: BotPresetSettings;
        providerModelRole: ProviderRole;
        open: boolean;
        inUse: boolean;
        onToggle: () => void;
    }

    let { appSettings = $bindable(), activePreset = $bindable(), providerModelRole = $bindable(), open, inUse, onToggle }: Props = $props();
    const currentOverride = $derived(getProviderModelOverride(activePreset, providerModelRole));
</script>

<BotSettingsProviderSection title="Reverse Proxy" {open} {inUse} onclick={onToggle}>
    <BotSettingsProviderRoleSelector providerName="Reverse Proxy" seperateModelsForAxModels={activePreset.seperateModelsForAxModels} bind:providerModelRole />

    <span class="text-xs text-textcolor2">URL <Help key="forceUrl"/></span>
    <TextInput marginBottom={false} size="sm" bind:value={activePreset.forceReplaceUrl} placeholder="https://..." />

    <span class="text-xs text-textcolor2 mt-1">{m.proxyAPIKey()}</span>
    <TextInput hideText={appSettings.hideApiKey} marginBottom={false} size="sm" placeholder="leave blank if none" bind:value={activePreset.proxyKey} />

    <span class="text-xs text-textcolor2 mt-1">{m.proxyRequestModel()}</span>
    {#if providerModelRole === 'main'}
        <TextInput marginBottom={false} size="sm" bind:value={activePreset.customProxyRequestModel} placeholder="Model Name" />
    {:else if currentOverride}
        <TextInput marginBottom={false} size="sm" bind:value={currentOverride.customProxyRequestModel} placeholder="Model Name (override)" />
    {:else}
        <TextInput marginBottom={false} size="sm" bind:value={activePreset.customProxySubRequestModel} placeholder="Model Name" />
    {/if}

    <span class="text-xs text-textcolor2 mt-1">{m.format()}</span>
    <SelectInput value={activePreset.customAPIFormat.toString()} onchange={(event: Event & { currentTarget: EventTarget & HTMLSelectElement }) => { activePreset.customAPIFormat = parseAllowedLLMFormat(event.currentTarget.value, proxyFormats); }}>
        <OptionInput value={LLMFormat.OpenAICompatible.toString()}>OpenAI Compatible</OptionInput>
        <OptionInput value={LLMFormat.OpenAIResponseAPI.toString()}>OpenAI Response API</OptionInput>
        <OptionInput value={LLMFormat.Anthropic.toString()}>Anthropic Claude</OptionInput>
        <OptionInput value={LLMFormat.Mistral.toString()}>Mistral</OptionInput>
        <OptionInput value={LLMFormat.GoogleCloud.toString()}>Google Cloud</OptionInput>
        <OptionInput value={LLMFormat.Cohere.toString()}>Cohere</OptionInput>
    </SelectInput>

    <span class="text-xs text-textcolor2 mt-1">{m.tokenizer()}</span>
    <SelectInput bind:value={appSettings.customTokenizer}>
        {#each tokenizerList as entry (entry[0])}
            <OptionInput value={entry[0]}>{entry[1]}</OptionInput>
        {/each}
    </SelectInput>
</BotSettingsProviderSection>
