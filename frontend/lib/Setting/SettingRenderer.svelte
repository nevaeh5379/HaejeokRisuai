<script lang="ts">

    import type { SettingItem, SettingContext, SettingsState } from 'src/ts/setting/types';
    import type { LLMModel } from 'src/ts/model/types';
    import type { PresetFields, PresetUpdate } from "@risuai/protocol/domain/preset.ts";
    import { createPresetSettings, PRESET_SETTING_KEYS } from "@risuai/protocol/domain/presetSchema.ts";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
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
                name: raw.name ?? "",
                image: raw.image ?? "",
                settings: createPresetSettings(raw),
            };
        },
    });

    const defaultSettingsState = { ...createPresetSettings() } as unknown as SettingsState;
    // `dbState` is only ever replaced wholesale (never mutated in place), so
    // raw state is enough here. $dbState는 전체 교체만으로 사용하므로 raw면 충분함.
    let dbState = $state.raw<SettingsState>(structuredClone(defaultSettingsState));
    let lastSettingsSnapshot = "";

    $effect(() => {
        const incoming = settingsQuery.data;
        if (!incoming) return;
        const serialized = JSON.stringify(incoming);
        if (serialized === lastSettingsSnapshot) return;
        // `Snapshot<SettingsState>` exceeds TS's instantiation depth for the
        // huge settings type, so the snapshot argument is widened and the
        // result narrowed back. 거대 설정 타입では Snapshot 인스턴스화가 깊이
        // 제한을 넘으므로 인자를 넓혔다가 다시 좁힙니다.
        dbState = structuredClone(
            $state.snapshot(incoming as object) as SettingsState,
        );
        lastSettingsSnapshot = serialized;
    });

    $effect(() => {
        if (!settingsQuery.data) return;
        // Raw state already holds a plain value; snapshotting it is the
        // identity and would re-trigger the same instantiation depth limit.
        const snapshot = dbState;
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
                    const activeHandle = await sql.preset.active.get();
                    const targetId = activeHandle?.id ?? (await sql.preset.list({ offset: 0, limit: 1 }))[0]?.id ?? null;
                    if (targetId) {
                        await sql.preset.update(targetId, { [key]: value } as PresetUpdate);
                    }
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
            void (async () => {
                const sql = await getSqlStorage();
                let active = await sql.preset.active.get();
                if (!active) {
                    const first = await sql.preset.list({ offset: 0, limit: 1 });
                    if (first.length === 0) return;
                    active = sql.preset.ref(first[0].id);
                }
                await active.update(patch as PresetUpdate);
            })();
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
