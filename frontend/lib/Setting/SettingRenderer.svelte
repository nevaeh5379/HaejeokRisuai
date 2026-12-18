<script lang="ts">

    import type { SettingItem, SettingContext, SettingsState } from 'src/ts/setting/types';
    import type { LLMModel } from 'src/ts/model/types';
    import type { PresetFields, PresetUpdate } from "@risuai/protocol/domain/preset.ts";
    import { createPresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { loadActivePreset, updateActivePreset } from "src/ts/storage/sql/presetActions";
    import { isPresetStoreSettingKey } from "src/ts/storage/sql/sqlDeferredSettings";
    import { getModelInfo } from 'src/ts/model/modellist';
    import { settingRegistry } from 'src/ts/setting/settingRegistry';
    import { checkCondition } from 'src/ts/setting/utils';

    interface Props {
        items: SettingItem[];
        /** Optional modelInfo, derived automatically if not provided */
        modelInfo?: LLMModel;
        /** Optional subModelInfo, derived automatically if not provided */
        subModelInfo?: LLMModel;
    }

    let { items, modelInfo, subModelInfo }: Props = $props();

    const settingsQuery = createSqlQuery({
        domains: ["setting"],
        query: async () => {
            const sql = await getSqlStorage();
            const keys = await sql.setting.keys();
            const values = keys.length > 0 ? await sql.setting.getMany(keys) : {};
            return { ...createPresetSettings(), ...values } as unknown as SettingsState;
        },
    });
    const presetQuery = createSqlQuery({
        domains: ["preset"],
        query: () => loadActivePreset(),
    });

    const defaultSettingsState = { ...createPresetSettings() } as unknown as SettingsState;
    let dbState = $state<SettingsState>(structuredClone($state.snapshot(defaultSettingsState)));
    let lastSettingsSnapshot = "";

    $effect(() => {
        const incoming = settingsQuery.data;
        if (!incoming) return;
        const serialized = JSON.stringify(incoming);
        if (serialized === lastSettingsSnapshot) return;
        dbState = structuredClone($state.snapshot(incoming));
        lastSettingsSnapshot = serialized;
    });

    $effect(() => {
        if (!settingsQuery.data) return;
        const snapshot = $state.snapshot(dbState);
        const serialized = JSON.stringify(snapshot);
        if (serialized === lastSettingsSnapshot) return;
        const previous = JSON.parse(lastSettingsSnapshot) as Record<string, unknown>;
        lastSettingsSnapshot = serialized;
        const record = snapshot as unknown as Record<string, unknown>;
        void (async () => {
            const sql = await getSqlStorage();
            for (const key of Object.keys(record) as Array<keyof SettingsState>) {
                const value = record[key as string];
                if (JSON.stringify(previous[key as string]) === JSON.stringify(value)) continue;
                if (isPresetStoreSettingKey(key as string)) {
                    await updateActivePreset({ [key]: value } as PresetUpdate);
                } else {
                    await sql.setting.set(key, value as SettingsState[typeof key]);
                }
            }
        })();
    });

    let presetState = $state<PresetFields>({
        ...createPresetSettings(),
        id: "",
        position: 0,
        name: "",
    });
    let lastPresetSnapshot = "";

    $effect(() => {
        const data = presetQuery.data;
        if (!data) return;
        const next: PresetFields = {
            ...data.settings,
            id: data.id ?? "",
            position: 0,
            name: data.name,
        };
        const serialized = JSON.stringify(next);
        if (serialized === lastPresetSnapshot) return;
        presetState = structuredClone($state.snapshot(next));
        lastPresetSnapshot = serialized;
    });

    $effect(() => {
        if (!presetQuery.data) return;
        const snapshot = $state.snapshot(presetState) as unknown as Record<string, unknown>;
        const serialized = JSON.stringify(snapshot);
        if (serialized === lastPresetSnapshot) return;
        const previous = JSON.parse(lastPresetSnapshot) as Record<string, unknown>;
        lastPresetSnapshot = serialized;
        const patch: Record<string, unknown> = {};
        for (const key of Object.keys(snapshot)) {
            if (key === "id" || key === "position") continue;
            if (JSON.stringify(previous[key]) !== JSON.stringify(snapshot[key])) {
                patch[key] = snapshot[key];
            }
        }
        if (Object.keys(patch).length > 0) {
            void updateActivePreset(patch as PresetUpdate);
        }
    });

    // Derive modelInfo if not provided
    let effectiveModelInfo = $derived(modelInfo ?? getModelInfo(presetState.aiModel));
    let effectiveSubModelInfo = $derived(subModelInfo ?? getModelInfo(presetState.subModel));

    // Build context for condition checks
    let ctx: SettingContext = $derived({
        db: dbState,
        preset: presetState,
        modelInfo: effectiveModelInfo,
        subModelInfo: effectiveSubModelInfo,
    });
</script>

{#each items as item (item.id)}
    {#if checkCondition(item, ctx)}
        {@const Component = settingRegistry[item.type]}
        {#if Component}
            <div class="contents" data-setting-id={item.id}>
                <Component {item} {ctx} />
            </div>
        {:else}
            <div class="text-draculared text-xs mt-2">Unknown setting type: {item.type}</div>
        {/if}
    {/if}
{/each}
