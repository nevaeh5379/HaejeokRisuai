<script lang="ts">
    import * as m from "src/paraglide/messages";
    import SegmentedControl from "src/lib/UI/GUI/SegmentedControl.svelte";
    import type { ProviderRole } from "./BotSettingsHelpers";

    interface Props {
        providerName: string;
        seperateModelsForAxModels: boolean;
        providerModelRole: ProviderRole;
    }

    let { providerName, seperateModelsForAxModels, providerModelRole = $bindable() }: Props = $props();
</script>

<span class="text-xs text-textcolor2">{providerName} {m.model()}</span>
{#if seperateModelsForAxModels}
    <div class="flex flex-wrap gap-1">
        <SegmentedControl
            bind:value={providerModelRole}
            options={[
                { value: 'main', label: m.mainModelCardTitle() || m.model() },
                { value: 'memory', label: 'Memory' },
                { value: 'translate', label: 'Translate' },
                { value: 'emotion', label: 'Emotion' },
                { value: 'otherAx', label: 'OtherAux' },
            ]}
            size="md"
        />
    </div>
{:else}
    <SegmentedControl
        bind:value={providerModelRole}
        options={[
            { value: 'main', label: m.mainModelCardTitle() || m.model() },
            { value: 'sub', label: m.subModelCardTitle() || m.submodel() }
        ]}
        size="md"
    />
{/if}
