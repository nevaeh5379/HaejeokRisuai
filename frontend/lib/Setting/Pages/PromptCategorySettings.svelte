<script lang="ts">
    import { onDestroy, untrack } from "svelte";
    import { SvelteSet } from "svelte/reactivity";
    import * as m from "src/paraglide/messages";
    import type { PresetUpdate } from "@risuai/protocol/domain/preset.ts";
    import { createPresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
    import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { batchStorageNotifications, trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import BotSettingsOtherSection from "./BotSettingsOtherSection.svelte";
    import BotSettingsPromptSection from "./BotSettingsPromptSection.svelte";
    import {
        ALL_PRESET_READ_KEYS,
        ALL_PRESET_UPDATE_KEYS,
        buildPresetUpdatePatch,
        findChangedKeys,
        normalizePresetSettings,
        type BotPresetSettings,
        type PresetSnapshot,
    } from "./BotSettingsHelpers";

    const promptCategorySettingKeys = [
        "useLegacyGUI",
        "additionalParams",
    ] as const satisfies readonly (keyof SettingFields)[];

    type PromptCategorySettingKey = (typeof promptCategorySettingKeys)[number];
    type PromptCategoryAppSettings = Pick<SettingFields, PromptCategorySettingKey>;

    /**
     * Creates default app settings for the prompt category page.
     * 프롬프트 카테고리 페이지의 기본 앱 설정을 생성함.
     *
     * @returns Default prompt category app settings. 기본 프롬프트 카테고리 앱 설정.
     */
    function createPromptCategorySettingsDefaults(): PromptCategoryAppSettings {
        return {
            useLegacyGUI: false,
            additionalParams: [],
        };
    }

    /**
     * Applies a partial update to the active preset (or an explicit target preset), creating or selecting one if absent.
     * 활성 프리셋(또는 명시된 대상 프리셋)에 부분 업데이트를 적용하며, 없으면 생성하거나 선택함.
     *
     * @param patch - Partial preset update to persist. 저장할 부분 프리셋 업데이트.
     * @param targetPresetId - Optional explicit preset ID to update directly. 직접 업데이트할 선택적 프리셋 ID.
     */
    async function updateActivePreset(patch: PresetUpdate, targetPresetId?: string): Promise<void> {
        if (Object.keys(patch).length === 0) return;
        const sql = await getSqlStorage();
        if (targetPresetId) {
            await sql.preset.update(targetPresetId, patch);
            return;
        }
        let active = await sql.preset.active.get();
        if (!active) {
            const first = await sql.preset.list({ offset: 0, limit: 1 });
            if (first.length === 0) {
                active = await sql.preset.create(activePresetMeta.name || "Default");
            } else {
                active = sql.preset.ref(first[0].id);
            }
            await sql.preset.active.set(active.id);
            activePresetMeta = { ...activePresetMeta, id: active.id };
        }
        await active.update(patch);
    }

    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(promptCategorySettingKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(promptCategorySettingKeys);
        },
    });
    let appSettings = $state<PromptCategoryAppSettings>(createPromptCategorySettingsDefaults());
    let settingsInitialized = $state(false);
    let lastSettingsSnapshot: PromptCategoryAppSettings | null = null;
    let settingsSaveTimer: ReturnType<typeof setTimeout> | null = null;
    const pendingSettingKeys = new SvelteSet<PromptCategorySettingKey>();

    $effect(() => {
        if (settingsInitialized || settingsQuery.data == null) return;
        const normalized: PromptCategoryAppSettings = {
            ...createPromptCategorySettingsDefaults(),
            ...settingsQuery.data,
        };
        appSettings = normalized;
        lastSettingsSnapshot = $state.snapshot(normalized);
        settingsInitialized = true;
    });

    /**
     * Immediately persists all pending prompt category setting changes and clears any debounce timer.
     * 대기 중인 모든 프롬프트 카테고리 설정 변경 사항을 즉시 저장하고 디바운스 타이머를 정리함.
     */
    function flushSettingsSave(): void {
        if (settingsSaveTimer) {
            clearTimeout(settingsSaveTimer);
            settingsSaveTimer = null;
        }
        if (pendingSettingKeys.size === 0) return;
        const keys = [...pendingSettingKeys];
        pendingSettingKeys.clear();
        const toSave = $state.snapshot(appSettings);
        void (async () => {
            const sql = await getSqlStorage();
            await batchStorageNotifications(async () => {
                for (const key of keys) {
                    await sql.setting.set(key, toSave[key]);
                }
            });
        })();
    }

    $effect(() => {
        if (!settingsInitialized) return;
        const previous = lastSettingsSnapshot;
        if (previous === null) return;
        const changed = findChangedKeys(previous, appSettings, promptCategorySettingKeys);
        if (changed.length === 0) return;
        lastSettingsSnapshot = $state.snapshot(appSettings);
        for (const key of changed) {
            pendingSettingKeys.add(key);
        }
        if (settingsSaveTimer) clearTimeout(settingsSaveTimer);
        settingsSaveTimer = setTimeout(flushSettingsSave, 150);
    });

    const activePresetQuery = createSqlQuery({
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
    let activePreset = $state<BotPresetSettings>(normalizePresetSettings(createPresetSettings()));
    let activePresetMeta = $state<{ id: string | null; name: string; image: string }>({
        id: null,
        name: "",
        image: "",
    });
    const presetMeta = $derived.by(() => {
        if (activePresetMeta.id === null) return null;
        return {
            activeId: activePresetMeta.id,
            activeImage: activePresetMeta.image,
            activeName: activePresetMeta.name,
        };
    });
    let presetInitialized = $state(false);
    let lastPresetSnapshot: PresetSnapshot | null = null;
    let presetSaveTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingPresetTargetId: string | null = null;
    const pendingPresetKeys = new SvelteSet<keyof PresetUpdate>();

    $effect(() => {
        const data = activePresetQuery.data;
        if (!data) return;
        untrack(() => {
            if (presetInitialized && data.id === activePresetMeta.id) return;
            if (presetInitialized) {
                flushPresetSave(true);
            }
            const normalized = normalizePresetSettings(data.settings);
            activePreset = normalized;
            activePresetMeta = { id: data.id, name: data.name, image: data.image };
            lastPresetSnapshot = {
                ...$state.snapshot(normalized),
                name: data.name,
                image: data.image,
            };
            presetInitialized = true;
        });
    });

    /**
     * Immediately persists all pending active preset changes and clears any scheduled debounce timer.
     * 대기 중인 모든 활성 프리셋 변경 사항을 즉시 저장하고 예약된 디바운스 타이머를 정리함.
     *
     * @param discardIfUnbound - When `true`, discards pending writes if no preset ID was bound during editing (prevents overwriting a newly active preset on switch). `true`이면 편집 중 바인딩된 프리셋 ID가 없을 때 대기 중인 쓰기를 폐기함(전환 시 새 활성 프리셋 덮어쓰기 방지).
     */
    function flushPresetSave(discardIfUnbound = false): void {
        if (presetSaveTimer) {
            clearTimeout(presetSaveTimer);
            presetSaveTimer = null;
        }
        const targetPresetId = pendingPresetTargetId;
        pendingPresetTargetId = null;
        if (pendingPresetKeys.size === 0) return;
        const keys = [...pendingPresetKeys];
        pendingPresetKeys.clear();
        if (targetPresetId === null && discardIfUnbound) return;
        const current: PresetSnapshot = {
            ...$state.snapshot(activePreset),
            name: activePresetMeta.name,
            image: activePresetMeta.image,
        };
        const patch = buildPresetUpdatePatch(current, keys);
        if (Object.keys(patch).length === 0) return;
        void updateActivePreset(patch, targetPresetId ?? undefined);
    }

    $effect(() => {
        if (!presetInitialized) return;
        const previous = lastPresetSnapshot;
        if (previous === null) return;
        const snapshot = $state.snapshot(activePreset);
        const currentPatch: PresetSnapshot = {
            ...snapshot,
            name: activePresetMeta.name,
            image: activePresetMeta.image,
        };
        const changed = findChangedKeys(previous, currentPatch, ALL_PRESET_UPDATE_KEYS);
        if (changed.length === 0) return;
        lastPresetSnapshot = currentPatch;
        pendingPresetTargetId = untrack(() => activePresetMeta.id);
        for (const key of changed) {
            pendingPresetKeys.add(key);
        }
        if (presetSaveTimer) clearTimeout(presetSaveTimer);
        presetSaveTimer = setTimeout(() => flushPresetSave(), 150);
    });

    /**
     * Records a saved preset icon in local state and resets the preset snapshot when the target preset is still active.
     * 대상 프리셋이 여전히 활성 상태일 때 저장된 프리셋 아이콘을 로컬 상태에 기록하고 프리셋 스냅샷을 재설정함.
     *
     * @param data - Data URL of the resized icon. 조정된 아이콘의 데이터 URL.
     * @param targetPresetId - Preset ID captured when icon selection began. 아이콘 선택 시작 시 캡처된 프리셋 ID.
     */
    function handlePresetIconSaved(data: string, targetPresetId: string): void {
        if (activePresetMeta.id !== targetPresetId) return;
        activePresetMeta = { ...activePresetMeta, image: data };
        lastPresetSnapshot = {
            ...$state.snapshot(activePreset),
            name: activePresetMeta.name,
            image: data,
        };
    }

    onDestroy(() => {
        flushSettingsSave();
        flushPresetSave();
    });

    let tokens = $state({
        mainPrompt: 0,
        jailbreak: 0,
        globalNote: 0,
    });

    interface Props {
        goPromptTemplate?: () => void;
        targetSubmenu?: number;
        hideTabs?: boolean;
    }

    let { goPromptTemplate = () => {}, targetSubmenu, hideTabs = false }: Props = $props();

    let submenu = $state(0);
    let submenuInitialized = $state(false);
    $effect(() => {
        if (submenuInitialized || !settingsInitialized) return;
        submenuInitialized = true;
        submenu = appSettings.useLegacyGUI ? -1 : (targetSubmenu ?? 0);
    });
    $effect(() => {
        if (targetSubmenu !== undefined && !appSettings.useLegacyGUI) {
            submenu = targetSubmenu;
        }
    });

    /**
     * Returns the section title for the active prompt category submenu.
     * 활성화된 프롬프트 카테고리 서브메뉴의 섹션 제목을 반환함.
     *
     * @param submenuValue - Submenu index (0: template, 1: details). 서브메뉴 인덱스(0: 템플릿, 1: 세부 설정).
     * @returns Section title for the submenu. 서브메뉴의 섹션 제목.
     */
    function sectionTitleForSubmenu(submenuValue: number): string {
        if (submenuValue === 0) return m.template();
        if (submenuValue === 1) return m.promptDetails();
        return "";
    }

    let currentSectionTitle = $derived(sectionTitleForSubmenu(submenu));
</script>

<div class="mb-3 flex items-center justify-between">
    <div class="flex items-baseline gap-2.5">
        <h2 class="text-2xl font-bold">{m.prompt()}</h2>
        {#if hideTabs && currentSectionTitle}
            <span class="text-base font-medium text-textcolor2">/ {currentSectionTitle}</span>
        {/if}
    </div>
</div>

{#if !hideTabs && submenu !== -1}
    <div class="flex w-full rounded-xl border border-darkborderc overflow-hidden bg-darkbg/40 p-1 gap-1 mb-4">
        <button
            onclick={() => {
                submenu = 0;
            }}
            class="py-2 px-3 flex-1 rounded-lg text-xs sm:text-sm font-bold transition-colors flex items-center justify-center {submenu === 0 ? 'bg-darkbutton text-textcolor shadow-sm' : 'text-textcolor2 hover:text-textcolor'}"
        >
            <span>{m.template()}</span>
        </button>
        <button
            onclick={() => {
                submenu = 1;
            }}
            class="py-2 px-3 flex-1 rounded-lg text-xs sm:text-sm font-bold transition-colors flex items-center justify-center {submenu === 1 ? 'bg-darkbutton text-textcolor shadow-sm' : 'text-textcolor2 hover:text-textcolor'}"
        >
            <span>{m.promptDetails()}</span>
        </button>
    </div>
{/if}

{#if submenu === 0 || submenu === -1}
    <BotSettingsPromptSection
        bind:activePreset
        bind:tokens
        isLegacy={submenu === -1}
        {goPromptTemplate}
    />
{/if}

{#if submenu === 1 || submenu === -1}
    <BotSettingsOtherSection
        bind:additionalParams={appSettings.additionalParams}
        bind:activePreset
        isLegacy={submenu === -1}
        {presetMeta}
        {updateActivePreset}
        onIconSaved={handlePresetIconSaved}
    />
{/if}
