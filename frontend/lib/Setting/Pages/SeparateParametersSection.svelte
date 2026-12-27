<script lang="ts">

import * as m from "src/paraglide/messages";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { PRESET_SETTING_KEYS, createPresetSettings, type PresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
    import type { PresetFields, PresetUpdate } from "@risuai/protocol/domain/preset.ts";

    import Accordion from 'src/lib/UI/Accordion.svelte';
    import CheckInput from 'src/lib/UI/GUI/CheckInput.svelte';
    import AllSeperateParameters from 'src/lib/Others/AllSeperateParameters.svelte';

    const paramLabels: Record<ParamKey, string> = {
        memory: m.longTermMemory(),
        emotion: m.emotionImage(),
        translate: m.translator(),
        otherAx: m.others(),
    };
    const paramKeys = ["memory", "emotion", "translate", "otherAx"] as const;
    type ParamKey = (typeof paramKeys)[number];
    const ALL_PRESET_READ_KEYS: [keyof PresetFields, ...(keyof PresetFields)[]] = [
        "id",
        "position",
        "name",
        "image",
        ...PRESET_SETTING_KEYS,
    ];

    const presetQuery = createSqlQuery({
        domains: ["preset"],
        query: async () => {
            const sql = await getSqlStorage();
            const active = await sql.preset.active.get();
            let targetId = active?.id ?? null;
            if (!targetId) {
                const first = await sql.preset.list({ offset: 0, limit: 1 });
                targetId = first[0]?.id ?? null;
            }
            if (!targetId) {
                return {
                    id: null,
                    name: "",
                    image: "",
                    settings: createPresetSettings(),
                };
            }
            const raw = await sql.preset.read(
                targetId,
                ...ALL_PRESET_READ_KEYS,
            );
            return {
                id: targetId,
                name: raw.name,
                image: raw.image ?? "",
                settings: createPresetSettings(raw),
            };
        },
    });
    async function persistActivePreset(patch: PresetUpdate, targetPresetId?: string | null) {
        const sql = await getSqlStorage();
        if (targetPresetId) {
            await sql.preset.update(targetPresetId, patch);
            return;
        }
        const active = await sql.preset.active.get();
        let targetId = active?.id ?? null;
        if (!targetId) {
            const first = await sql.preset.list({ offset: 0, limit: 1 });
            targetId = first[0]?.id ?? null;
        }
        if (!targetId) return;
        await sql.preset.update(targetId, patch);
    }
    let seperateParametersEnabled = $state(false);
    let seperateParameters = $state<PresetSettings["seperateParameters"]>(
        createPresetSettings().seperateParameters,
    );
    let initialized = $state(false);
    let loadedPresetId: string | null = null;
    let lastSnapshot = "";
    let previousSnapshot: {
        seperateParametersEnabled: boolean;
        seperateParameters: PresetSettings["seperateParameters"];
    } | null = null;

    $effect(() => {
        const data = presetQuery.data;
        if (!data) return;
        if (initialized && data.id === loadedPresetId) return;
        const settings = data.settings;
        const nextParams = $state.snapshot(settings.seperateParameters);
        seperateParametersEnabled = settings.seperateParametersEnabled;
        seperateParameters = nextParams;
        previousSnapshot = {
            seperateParametersEnabled: settings.seperateParametersEnabled,
            seperateParameters: structuredClone(nextParams),
        };
        lastSnapshot = JSON.stringify(previousSnapshot);
        loadedPresetId = data.id;
        initialized = true;
    });

    $effect(() => {
        if (!initialized || previousSnapshot === null) return;
        const snapshot = {
            seperateParametersEnabled,
            seperateParameters: $state.snapshot(seperateParameters),
        };
        const serialized = JSON.stringify(snapshot);
        if (serialized === lastSnapshot) return;
        const previous = previousSnapshot;
        previousSnapshot = snapshot;
        lastSnapshot = serialized;
        const patch: PresetUpdate = {};
        if (snapshot.seperateParametersEnabled !== previous.seperateParametersEnabled) {
            patch.seperateParametersEnabled = snapshot.seperateParametersEnabled;
        }
        if (JSON.stringify(snapshot.seperateParameters) !== JSON.stringify(previous.seperateParameters)) {
            patch.seperateParameters = snapshot.seperateParameters;
        }
        if (Object.keys(patch).length > 0) void persistActivePreset(patch, loadedPresetId);
    });
</script>

<Accordion name={m.seperateParameters()} styled>
    <CheckInput bind:check={seperateParametersEnabled} name={m.seperateParametersEnabled()} />
    {#if seperateParametersEnabled}
        {#each paramKeys as param (param)}
            <Accordion name={paramLabels[param]} styled>
                <AllSeperateParameters bind:value={seperateParameters[param]} paramKey={param} />
            </Accordion>
        {/each}
    {/if}
</Accordion>
