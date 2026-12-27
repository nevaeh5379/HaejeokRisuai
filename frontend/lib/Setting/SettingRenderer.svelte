<script lang="ts">
    import type { SettingItem, SettingContext, SettingsState } from 'src/ts/setting/types';
    import type { LLMModel } from 'src/ts/model/types';
    import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
    import { createPresetSettings, PRESET_SETTING_KEYS } from "@risuai/protocol/domain/presetSchema.ts";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { isPresetStoreSettingKey } from "src/ts/storage/sql/sqlDeferredSettings";
    import { getModelInfo } from 'src/ts/model/modellist';
    import { settingRegistry } from 'src/ts/setting/settingRegistry';
    import { checkCondition } from 'src/ts/setting/utils';
    import {
        persistDbStateChanges,
        persistPresetFieldChanges,
    } from "./settingRendererSync";

    interface Props {
        items: SettingItem[];
        /** Optional modelInfo, derived automatically if not provided */
        modelInfo?: LLMModel;
        /** Optional subModelInfo, derived automatically if not provided */
        subModelInfo?: LLMModel;
    }

    let { items, modelInfo, subModelInfo }: Props = $props();

    const settingsQuery = createSqlQuery<Partial<SettingsState>>({
        domains: ["setting"],
        query: async () => {
            const sql = await getSqlStorage();
            const keys = await sql.setting.keys();
            const values = keys.length > 0 ? await sql.setting.getMany(keys) : {};
            return { ...createPresetSettings(), ...values };
        },
    });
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
            let targetId: string | null = active?.id ?? null;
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
            const raw = await sql.preset.read(targetId, ...ALL_PRESET_READ_KEYS);
            return {
                id: targetId,
                name: raw.name,
                image: raw.image ?? "",
                settings: createPresetSettings(raw),
            };
        },
    });

    // `dbState` is only ever replaced wholesale (never mutated in place), so
    // raw state is enough here. $dbState는 전체 교체만으로 사용하므로 raw면 충분함.
    let dbState = $state.raw<Partial<SettingsState>>(createPresetSettings());
    let previousDbState: Partial<SettingsState> | null = null;
    let lastSettingsSnapshot = "";

    $effect(() => {
        const incoming = settingsQuery.data;
        if (!incoming) return;
        const serialized = JSON.stringify(incoming);
        if (serialized === lastSettingsSnapshot) return;
        const plainIncoming = $state.snapshot(incoming);
        dbState = structuredClone(plainIncoming);
        previousDbState = structuredClone(plainIncoming);
        lastSettingsSnapshot = serialized;
    });

    $effect(() => {
        if (!settingsQuery.data) return;
        // Unwrap any reactive proxies before cloning so structuredClone never
        // fails with DataCloneError on Svelte 5 state proxies.
        // Svelte 5 상태 프록시에서 structuredClone이 DataCloneError로 실패하지
        // 않도록 클론 전에 반응형 프록시를 벗김.
        const snapshot = structuredClone($state.snapshot(dbState));
        if (previousDbState === null) {
            previousDbState = snapshot;
            return;
        }
        const previous = previousDbState;
        previousDbState = snapshot;
        void persistDbStateChanges(snapshot, previous);
    });

    let presetState = $state<PresetFields>({
        ...createPresetSettings(),
        id: "",
        position: 0,
        name: "",
    });
    let previousPresetState: PresetFields | null = null;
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
        const plainNext = $state.snapshot(next);
        presetState = structuredClone(plainNext);
        previousPresetState = structuredClone(plainNext);
        lastPresetSnapshot = serialized;
    });

    $effect(() => {
        if (!presetQuery.data) return;
        const snapshot = structuredClone($state.snapshot(presetState));
        if (previousPresetState === null) {
            previousPresetState = snapshot;
            return;
        }
        const previous = previousPresetState;
        previousPresetState = snapshot;
        void persistPresetFieldChanges(snapshot, previous, ALL_PRESET_READ_KEYS);
    });

    // Derive modelInfo if not provided
    let effectiveModelInfo = $derived(
        modelInfo ??
            getModelInfo(presetState.aiModel, {
                customModels: dbState.customModels,
            }),
    );
    let effectiveSubModelInfo = $derived(
        subModelInfo ??
            getModelInfo(presetState.subModel, {
                customModels: dbState.customModels,
            }),
    );

    // Build context for condition checks
    let ctx: SettingContext = $derived({
        db: dbState,
        preset: presetState,
        modelInfo: effectiveModelInfo,
        subModelInfo: effectiveSubModelInfo,
    });

    let queryError = $derived(settingsQuery.error ?? presetQuery.error);

    /**
     * Retries any initial settings or preset SQL query that failed.
     * 실패한 초기 설정 또는 프리셋 SQL 쿼리를 다시 시도함.
     */
    function retryLoadSettings(): void {
        if (settingsQuery.error) settingsQuery.refresh();
        if (presetQuery.error) presetQuery.refresh();
    }
</script>

{#if settingsQuery.data && presetQuery.data}
    {#each items as item (item.id)}
        {#if checkCondition(item, ctx)}
            {@const Component = settingRegistry[item.type]}
            {#if Component}
                <div class="contents" data-setting-id={item.id}>
                    {#key item.bindKey && isPresetStoreSettingKey(item.bindKey) ? ctx.preset.id : item.id}
                        <Component {item} {ctx} />
                    {/key}
                </div>
            {:else}
                <div class="text-draculared text-xs mt-2">Unknown setting type: {item.type}</div>
            {/if}
        {/if}
    {/each}
{:else if queryError}
    <div
        class="mt-2 flex flex-col gap-2 rounded-md border border-draculared/40 bg-darkbg p-3 text-sm"
        role="alert"
    >
        <p class="text-draculared">
            {queryError.message || "Failed to load settings."}
        </p>
        <button
            type="button"
            class="self-start rounded-md border border-darkborderc px-3 py-1 text-xs text-textcolor hover:border-selected"
            onclick={retryLoadSettings}
        >
            Retry
        </button>
    </div>
{/if}
