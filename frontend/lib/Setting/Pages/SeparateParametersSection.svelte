<script lang="ts">

import { language } from 'src/lang';
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { loadActivePreset, updateActivePreset } from "src/ts/storage/sql/presetActions";
    import { createPresetSettings, type PresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
    import type { PresetUpdate } from "@risuai/protocol/domain/preset.ts";

    import Accordion from 'src/lib/UI/Accordion.svelte';
    import CheckInput from 'src/lib/UI/GUI/CheckInput.svelte';
    import AllSeperateParameters from 'src/lib/Others/AllSeperateParameters.svelte';

    const paramLabels: Record<ParamKey, string> = {
        memory: language.longTermMemory,
        emotion: language.emotionImage,
        translate: language.translator,
        otherAx: language.others,
    };
    const paramKeys = ["memory", "emotion", "translate", "otherAx"] as const;
    type ParamKey = (typeof paramKeys)[number];

    const presetQuery = createSqlQuery({
        domains: ["preset"],
        query: () => loadActivePreset(),
    });
    let seperateParametersEnabled = $state(false);
    let seperateParameters = $state<PresetSettings["seperateParameters"]>(
        createPresetSettings().seperateParameters,
    );
    let initialized = $state(false);
    let lastSnapshot = "";

    $effect(() => {
        if (initialized || !presetQuery.data) return;
        const settings = presetQuery.data.settings;
        seperateParametersEnabled = settings.seperateParametersEnabled;
        seperateParameters = structuredClone($state.snapshot(settings.seperateParameters));
        lastSnapshot = JSON.stringify({
            seperateParametersEnabled,
            seperateParameters: $state.snapshot(seperateParameters),
        });
        initialized = true;
    });

    $effect(() => {
        if (!initialized) return;
        const snapshot = {
            seperateParametersEnabled,
            seperateParameters: $state.snapshot(seperateParameters),
        };
        const serialized = JSON.stringify(snapshot);
        if (serialized === lastSnapshot) return;
        const previous = JSON.parse(lastSnapshot) as typeof snapshot;
        lastSnapshot = serialized;
        const patch: PresetUpdate = {};
        if (snapshot.seperateParametersEnabled !== previous.seperateParametersEnabled) {
            patch.seperateParametersEnabled = snapshot.seperateParametersEnabled;
        }
        if (JSON.stringify(snapshot.seperateParameters) !== JSON.stringify(previous.seperateParameters)) {
            patch.seperateParameters = snapshot.seperateParameters;
        }
        if (Object.keys(patch).length > 0) void updateActivePreset(patch);
    });
</script>

<Accordion name={language.seperateParameters} styled>
    <CheckInput bind:check={seperateParametersEnabled} name={language.seperateParametersEnabled} />
    {#if seperateParametersEnabled}
        {#each paramKeys as param}
            <Accordion name={paramLabels[param]} styled>
                <AllSeperateParameters bind:value={seperateParameters[param as ParamKey]} paramKey={param} />
            </Accordion>
        {/each}
    {/if}
</Accordion>
