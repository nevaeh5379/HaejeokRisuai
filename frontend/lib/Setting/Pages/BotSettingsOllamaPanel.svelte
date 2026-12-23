<script lang="ts">
    import * as m from "src/paraglide/messages";
    import { getOllamaModels } from "src/ts/model/ollama";
    import { LLMFormat } from "src/ts/model/modellist";
    import ModelGrid from "src/lib/UI/ModelGrid.svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import SegmentedControl from "src/lib/UI/GUI/SegmentedControl.svelte";
    import BotSettingsProviderSection from "./BotSettingsProviderSection.svelte";
    import BotSettingsProviderRoleSelector from "./BotSettingsProviderRoleSelector.svelte";
    import {
        getProviderModelOverride,
        parseAllowedLLMFormat,
        type BotPresetSettings,
        type BotSettings,
        type ProviderRole,
    } from "./BotSettingsHelpers";

    const ollamaFormats: [typeof LLMFormat.Ollama, typeof LLMFormat.OpenAICompatible, typeof LLMFormat.OpenAIResponseAPI, typeof LLMFormat.Anthropic] = [
        LLMFormat.Ollama,
        LLMFormat.OpenAICompatible,
        LLMFormat.OpenAIResponseAPI,
        LLMFormat.Anthropic,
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

<BotSettingsProviderSection title="Ollama" {open} {inUse} onclick={onToggle}>
    <BotSettingsProviderRoleSelector providerName="Ollama" seperateModelsForAxModels={activePreset.seperateModelsForAxModels} bind:providerModelRole />

    <span class="text-xs text-textcolor2">Ollama URL</span>
    <TextInput marginBottom={false} size="sm" bind:value={appSettings.ollamaURL} />

    <span class="text-xs text-textcolor2 mt-1">Ollama Local</span>
    {#if providerModelRole === 'main'}
        <TextInput marginBottom={false} size="sm" bind:value={appSettings.ollamaModel} placeholder="Model" oninput={() => { appSettings.ollamaModelSource = 'local'; appSettings.ollamaModelName = '' }} />
    {:else if currentOverride}
        <TextInput marginBottom={false} size="sm" bind:value={currentOverride.ollamaModel} placeholder="Model (override)" oninput={() => { currentOverride.ollamaModelName = '' }} />
    {:else}
        <TextInput marginBottom={false} size="sm" bind:value={appSettings.ollamaSubModel} placeholder="Model" oninput={() => { appSettings.ollamaModelSource = 'local'; appSettings.ollamaSubModelName = '' }} />
    {/if}

    <span class="text-xs text-textcolor2 mt-1">Ollama Cloud / Remote</span>
    <SegmentedControl
        bind:value={appSettings.ollamaInputMode}
        options={[
            { value: 'list', label: m.nanoGPTSelectFromList() || 'Select from List' },
            { value: 'manual', label: m.nanoGPTManualInput() || 'Manual Input' }
        ]}
        size="md"
    />

    {#if appSettings.ollamaInputMode === 'manual'}
        {#if providerModelRole === 'main'}
            <TextInput marginBottom={false} size="sm" bind:value={appSettings.ollamaCloudModel} placeholder="Model" oninput={() => appSettings.ollamaCloudModelName = ''} />
        {:else if currentOverride}
            <TextInput marginBottom={false} size="sm" bind:value={currentOverride.ollamaCloudModel} placeholder="Model (override)" oninput={() => { currentOverride.ollamaCloudModelName = '' }} />
        {:else}
            <TextInput marginBottom={false} size="sm" bind:value={appSettings.ollamaCloudSubModel} placeholder="Model" oninput={() => appSettings.ollamaCloudSubModelName = ''} />
        {/if}
    {:else}
        {#await getOllamaModels(appSettings.ollamaURL, 'cloud', appSettings.ollamaApiKey)}
            {#if providerModelRole === 'main'}
                <ModelGrid bind:value={appSettings.ollamaCloudModel} loading={true} />
            {:else if currentOverride}
                <ModelGrid bind:value={currentOverride.ollamaCloudModel} loading={true} />
            {:else}
                <ModelGrid bind:value={appSettings.ollamaCloudSubModel} loading={true} />
            {/if}
        {:then cloudModels}
            {#if providerModelRole === 'main'}
                <ModelGrid
                    bind:value={appSettings.ollamaCloudModel}
                    items={cloudModels}
                    selectedLabelOverride={appSettings.ollamaCloudModel ? `Cloud / ${appSettings.ollamaCloudModelName || appSettings.ollamaCloudModel}` : undefined}
                    onselect={(_id: string, name: string) => {
                        appSettings.ollamaModelSource = 'cloud'
                        appSettings.ollamaCloudModelName = name
                    }}
                />
            {:else if currentOverride}
                <ModelGrid
                    bind:value={currentOverride.ollamaCloudModel}
                    items={cloudModels}
                    selectedLabelOverride={currentOverride.ollamaCloudModel ? `Cloud / ${currentOverride.ollamaCloudModelName || currentOverride.ollamaCloudModel}` : undefined}
                    onselect={(_id: string, name: string) => {
                        currentOverride.ollamaCloudModelName = name
                    }}
                />
            {:else}
                <ModelGrid
                    bind:value={appSettings.ollamaCloudSubModel}
                    items={cloudModels}
                    selectedLabelOverride={appSettings.ollamaCloudSubModel ? `Cloud / ${appSettings.ollamaCloudSubModelName || appSettings.ollamaCloudSubModel}` : undefined}
                    onselect={(_id: string, name: string) => {
                        appSettings.ollamaModelSource = 'cloud'
                        appSettings.ollamaCloudSubModelName = name
                    }}
                />
            {/if}
        {/await}
    {/if}

    <span class="text-xs text-textcolor2 mt-1">Ollama {m.apiKey()}</span>
    <TextInput hideText={appSettings.hideApiKey} marginBottom={false} size="sm" bind:value={appSettings.ollamaApiKey} />

    <span class="text-xs text-textcolor2 mt-1">Ollama {m.format()}</span>
    <SelectInput value={appSettings.ollamaRequestFormat.toString()} onchange={(event: Event & { currentTarget: EventTarget & HTMLSelectElement }) => { appSettings.ollamaRequestFormat = parseAllowedLLMFormat(event.currentTarget.value, ollamaFormats); }}>
        <OptionInput value={LLMFormat.Ollama.toString()}>Ollama SDK</OptionInput>
        <OptionInput value={LLMFormat.OpenAICompatible.toString()}>OpenAI Compatible</OptionInput>
        <OptionInput value={LLMFormat.OpenAIResponseAPI.toString()}>OpenAI Response API</OptionInput>
        <OptionInput value={LLMFormat.Anthropic.toString()}>Anthropic Claude</OptionInput>
    </SelectInput>

    <span class="text-xs text-textcolor2 mt-1">Ollama Thinking</span>
    <SelectInput bind:value={appSettings.ollamaThinkingMode}>
        <OptionInput value="auto">Auto</OptionInput>
        <OptionInput value="off">Off</OptionInput>
        <OptionInput value="on">On</OptionInput>
        <OptionInput value="low">Low</OptionInput>
        <OptionInput value="medium">Medium</OptionInput>
        <OptionInput value="high">High</OptionInput>
    </SelectInput>
</BotSettingsProviderSection>
