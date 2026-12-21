<script lang="ts">
    import * as m from "src/paraglide/messages";
    import { getNanoGPTModels, getNanoGPTSubscriptionModels, toModelGridItem as ngToGridItem } from "src/ts/model/nanogpt";
    import ModelGrid from "src/lib/UI/ModelGrid.svelte";
    import NanoGPTDashboard from "src/lib/UI/NanoGPTDashboard.svelte";
    import NanoGPTProviderPicker from "src/lib/UI/NanoGPTProviderPicker.svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import CheckInput from "src/lib/UI/GUI/CheckInput.svelte";
    import SegmentedControl from "src/lib/UI/GUI/SegmentedControl.svelte";
    import BotSettingsProviderSection from "./BotSettingsProviderSection.svelte";
    import BotSettingsProviderRoleSelector from "./BotSettingsProviderRoleSelector.svelte";
    import {
        applyFeatureNanoGPTSubscription,
        clearNanoGPTSelection,
        getEffectiveNanoGPTSubscription,
        getProviderModelOverride,
        type BotPresetSettings,
        type BotSettings,
        type NanoGPTInputMode,
        type ProviderRole,
    } from "./BotSettingsHelpers";

    interface Props {
        appSettings: BotSettings;
        activePreset: BotPresetSettings;
        providerModelRole: ProviderRole;
        nanogptInputModes: Record<ProviderRole, NanoGPTInputMode>;
        open: boolean;
        inUse: boolean;
        onToggle: () => void;
    }

    let { appSettings = $bindable(), activePreset = $bindable(), providerModelRole = $bindable(), nanogptInputModes = $bindable(), open, inUse, onToggle }: Props = $props();
    const currentOverride = $derived(getProviderModelOverride(activePreset, providerModelRole));

    /**
     * Returns the NanoGPT input mode for the current provider role.
     * 현재 프로바이더 역할에 대한 NanoGPT 입력 모드를 반환합니다.
     *
     * @returns Input mode for the current role. 현재 역할의 입력 모드입니다.
     */
    function getNanoGPTInputMode(): NanoGPTInputMode {
        return nanogptInputModes[providerModelRole];
    }

    /**
     * Changes the NanoGPT input mode, clearing the selection when it changes.
     * NanoGPT 입력 모드를 변경하고, 변경되면 선택을 비웁니다.
     *
     * @param value - Requested input mode value. 요청한 입력 모드 값입니다.
     */
    function changeNanoGPTInputMode(value: string | number): void {
        if (value !== 'list' && value !== 'manual') return;
        if (value === getNanoGPTInputMode()) return;
        nanogptInputModes[providerModelRole] = value;
        clearNanoGPTSelection(appSettings, activePreset, providerModelRole);
    }
</script>

<BotSettingsProviderSection title="NanoGPT" {open} {inUse} onclick={onToggle}>
    <BotSettingsProviderRoleSelector providerName="NanoGPT" seperateModelsForAxModels={activePreset.seperateModelsForAxModels} bind:providerModelRole />

    <span class="text-xs text-textcolor2">NanoGPT {m.apiKey()}</span>
    <TextInput hideText={appSettings.hideApiKey} marginBottom={false} size="sm" bind:value={appSettings.nanogptKey} />

    <NanoGPTDashboard apiKey={appSettings.nanogptKey} />

    {#if appSettings.nanogptSubscriptionState === 'active' || appSettings.nanogptSubscriptionState === 'grace'}
        <div class="flex items-center">
            {#if providerModelRole === 'main'}
                <CheckInput bind:check={appSettings.nanogptUseSubscriptionEndpoint} name={m.nanoGPTUseSubscriptionEndpoint()} />
            {:else if currentOverride}
                <CheckInput
                    check={getEffectiveNanoGPTSubscription(appSettings, activePreset, providerModelRole)}
                    onChange={(check: boolean) => applyFeatureNanoGPTSubscription(currentOverride, check)}
                    name={m.nanoGPTUseSubscriptionEndpoint()}
                />
            {:else}
                <CheckInput bind:check={appSettings.nanogptSubUseSubscriptionEndpoint} name={m.nanoGPTUseSubscriptionEndpoint()} />
            {/if}
        </div>
    {/if}

    <span class="text-xs text-textcolor2 mt-1">NanoGPT {m.model()}</span>
    <SegmentedControl
        value={getNanoGPTInputMode()}
        onchange={changeNanoGPTInputMode}
        options={[
            { value: 'list', label: m.nanoGPTSelectFromList() || 'Select from List' },
            { value: 'manual', label: m.nanoGPTManualInput() || 'Manual Input' }
        ]}
        size="md"
    />

    {#if getNanoGPTInputMode() === 'manual'}
        {#if providerModelRole === 'main'}
            <TextInput marginBottom={false} size="sm" bind:value={appSettings.nanogptRequestModel} placeholder={m.nanoGPTManualModelSelect() || "Manual Model Select"} oninput={() => { appSettings.nanogptRequestModelName = ''; appSettings.nanogptProvider = ''; }}/>
        {:else if currentOverride}
            <TextInput marginBottom={false} size="sm" bind:value={currentOverride.nanogptRequestModel} placeholder={m.nanoGPTManualModelSelect() || "Manual Model Select"} oninput={() => { currentOverride.nanogptRequestModelName = ''; currentOverride.nanogptProvider = ''; }}/>
        {:else}
            <TextInput marginBottom={false} size="sm" bind:value={appSettings.nanogptSubRequestModel} placeholder={m.nanoGPTManualModelSelect() || "Manual Model Select"} oninput={() => { appSettings.nanogptSubRequestModelName = ''; appSettings.nanogptSubProvider = ''; }}/>
        {/if}
    {:else}
        {#await Promise.all([getNanoGPTModels(), getNanoGPTSubscriptionModels(appSettings.nanogptKey)])}
            {#if providerModelRole === 'main'}
                <ModelGrid bind:value={appSettings.nanogptRequestModel} loading={true} />
            {:else if currentOverride}
                <ModelGrid bind:value={currentOverride.nanogptRequestModel} loading={true} showSubBadge={getEffectiveNanoGPTSubscription(appSettings, activePreset, providerModelRole)} />
            {:else}
                <ModelGrid bind:value={appSettings.nanogptSubRequestModel} loading={true} showSubBadge={appSettings.nanogptSubUseSubscriptionEndpoint} />
            {/if}
        {:then [regular, sub]}
            {#if providerModelRole === 'main'}
                <ModelGrid
                    bind:value={appSettings.nanogptRequestModel}
                    items={appSettings.nanogptUseSubscriptionEndpoint ? sub.map(ngToGridItem) : regular.map(ngToGridItem)}
                    showSubBadge={appSettings.nanogptUseSubscriptionEndpoint}
                    selectedLabelOverride={appSettings.nanogptRequestModel && !appSettings.nanogptRequestModelName ? appSettings.nanogptRequestModel : undefined}
                    onselect={(_id: string, name: string) => { appSettings.nanogptRequestModelName = name; appSettings.nanogptProvider = ''; }}
                />
                {#if !appSettings.nanogptUseSubscriptionEndpoint}
                    <NanoGPTProviderPicker
                        apiKey={appSettings.nanogptKey}
                        modelId={appSettings.nanogptRequestModel}
                        bind:value={appSettings.nanogptProvider}
                    />
                {/if}
            {:else if currentOverride}
                <ModelGrid
                    bind:value={currentOverride.nanogptRequestModel}
                    items={getEffectiveNanoGPTSubscription(appSettings, activePreset, providerModelRole) ? sub.map(ngToGridItem) : regular.map(ngToGridItem)}
                    showSubBadge={getEffectiveNanoGPTSubscription(appSettings, activePreset, providerModelRole)}
                    selectedLabelOverride={currentOverride.nanogptRequestModel && !currentOverride.nanogptRequestModelName ? currentOverride.nanogptRequestModel : undefined}
                    onselect={(_id: string, name: string) => { currentOverride.nanogptRequestModelName = name; currentOverride.nanogptProvider = ''; }}
                />
                {#if !getEffectiveNanoGPTSubscription(appSettings, activePreset, providerModelRole)}
                    <NanoGPTProviderPicker
                        apiKey={appSettings.nanogptKey}
                        modelId={currentOverride.nanogptRequestModel}
                        bind:value={currentOverride.nanogptProvider}
                    />
                {/if}
            {:else}
                <ModelGrid
                    bind:value={appSettings.nanogptSubRequestModel}
                    items={appSettings.nanogptSubUseSubscriptionEndpoint ? sub.map(ngToGridItem) : regular.map(ngToGridItem)}
                    showSubBadge={appSettings.nanogptSubUseSubscriptionEndpoint}
                    selectedLabelOverride={appSettings.nanogptSubRequestModel && !appSettings.nanogptSubRequestModelName ? appSettings.nanogptSubRequestModel : undefined}
                    onselect={(_id: string, name: string) => { appSettings.nanogptSubRequestModelName = name; appSettings.nanogptSubProvider = ''; }}
                />
                {#if !appSettings.nanogptSubUseSubscriptionEndpoint}
                    <NanoGPTProviderPicker
                        apiKey={appSettings.nanogptKey}
                        modelId={appSettings.nanogptSubRequestModel}
                        bind:value={appSettings.nanogptSubProvider}
                    />
                {/if}
            {/if}
        {/await}
    {/if}
</BotSettingsProviderSection>
