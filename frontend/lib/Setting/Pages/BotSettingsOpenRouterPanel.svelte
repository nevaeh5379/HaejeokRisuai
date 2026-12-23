<script lang="ts">
    import * as m from "src/paraglide/messages";
    import { tokenizerList } from "src/ts/tokenizer/tokenizer";
    import { getOpenRouterModels, toModelGridItem as orToGridItem } from "src/ts/model/openrouter";
    import type { ModelGridPinnedItem } from "src/ts/model/modelGrid";
    import ModelGrid from "src/lib/UI/ModelGrid.svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import BotSettingsProviderSection from "./BotSettingsProviderSection.svelte";
    import BotSettingsProviderRoleSelector from "./BotSettingsProviderRoleSelector.svelte";
    import {
        getProviderModelOverride,
        type BotPresetSettings,
        type BotSettings,
        type ProviderRole,
    } from "./BotSettingsHelpers";

    const openrouterPinnedItems: ModelGridPinnedItem[] = [
        { id: 'risu/free', displayName: 'Free Auto', providerName: 'Risu' },
        { id: 'openrouter/auto', displayName: 'OpenRouter Auto', providerName: 'OpenRouter' },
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

<BotSettingsProviderSection title="OpenRouter" {open} {inUse} onclick={onToggle}>
    <BotSettingsProviderRoleSelector providerName="OpenRouter" seperateModelsForAxModels={activePreset.seperateModelsForAxModels} bind:providerModelRole />

    <span class="text-xs text-textcolor2">OpenRouter {m.apiKey()}</span>
    <TextInput hideText={appSettings.hideApiKey} marginBottom={false} size="sm" bind:value={appSettings.openrouterKey} />

    <span class="text-xs text-textcolor2 mt-1">{m.tokenizer()}</span>
    <SelectInput bind:value={appSettings.customTokenizer}>
        {#each tokenizerList as entry (entry[0])}
            <OptionInput value={entry[0]}>{entry[1]}</OptionInput>
        {/each}
    </SelectInput>

    <span class="text-xs text-textcolor2 mt-1">OpenRouter {m.model()}</span>
    {#await getOpenRouterModels()}
        {#if providerModelRole === 'main'}
            <ModelGrid bind:value={activePreset.openrouterRequestModel} pinnedItems={openrouterPinnedItems} loading={true} />
        {:else if currentOverride}
            <ModelGrid bind:value={currentOverride.openrouterRequestModel} pinnedItems={openrouterPinnedItems} loading={true} />
        {:else}
            <ModelGrid bind:value={activePreset.openrouterSubRequestModel} pinnedItems={openrouterPinnedItems} loading={true} />
        {/if}
    {:then models}
        {#if providerModelRole === 'main'}
            <ModelGrid bind:value={activePreset.openrouterRequestModel} items={models.map(orToGridItem)} pinnedItems={openrouterPinnedItems} />
        {:else if currentOverride}
            <ModelGrid bind:value={currentOverride.openrouterRequestModel} items={models.map(orToGridItem)} pinnedItems={openrouterPinnedItems} />
        {:else}
            <ModelGrid bind:value={activePreset.openrouterSubRequestModel} items={models.map(orToGridItem)} pinnedItems={openrouterPinnedItems} />
        {/if}
    {/await}
</BotSettingsProviderSection>
