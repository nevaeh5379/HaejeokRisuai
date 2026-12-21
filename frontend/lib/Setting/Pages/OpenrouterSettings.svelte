<script lang="ts">

import * as m from "src/paraglide/messages";
    import Accordion from "src/lib/UI/Accordion.svelte";
    import Check from "src/lib/UI/GUI/CheckInput.svelte";

    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { PRESET_SETTING_KEYS, createPresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
    import type { PresetFields, PresetUpdate } from "@risuai/protocol/domain/preset.ts";
    import ChatFormatSettings from "./ChatFormatSettings.svelte";
    import OpenrouterProviderList from "src/lib/UI/OpenrouterProviderList.svelte";
    import { PlusIcon, TrashIcon } from "@lucide/svelte";
    import { getOpenRouterProviders } from 'src/ts/model/openrouter'

    const settingsKeys = ["openrouterFallback", "openrouterMiddleOut"] as const;
    const settingsDefaults = { openrouterFallback: false, openrouterMiddleOut: false };
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(settingsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(settingsKeys);
        },
    });
    const settings = $derived({
        ...settingsDefaults,
        ...(settingsQuery.data ?? {}),
    });
    const ALL_PRESET_READ_KEYS: [keyof PresetFields, ...(keyof PresetFields)[]] = [
        "id",
        "position",
        "name",
        "image",
        ...PRESET_SETTING_KEYS,
    ];

    async function loadActivePreset() {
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
    }

    async function updateActivePreset(patch: PresetUpdate): Promise<void> {
        if (Object.keys(patch).length === 0) return;
        const sql = await getSqlStorage();
        let active = await sql.preset.active.get();
        if (!active) {
            const first = await sql.preset.list({ offset: 0, limit: 1 });
            if (first.length === 0) return;
            active = sql.preset.ref(first[0].id);
        }
        await active.update(patch);
    }

    const presetQuery = createSqlQuery({
        domains: ["preset"],
        query: () => loadActivePreset(),
    });
    const activePreset = $derived(presetQuery.data?.settings ?? createPresetSettings());
    interface ProviderLists {
        order: string[];
        only: string[];
        ignore: string[];
    }
    /**
     * Creates empty OpenRouter provider lists for a preset without provider settings.
     * 프로바이더 설정이 없는 프리셋을 위한 빈 OpenRouter 프로바이더 목록을 생성합니다.
     *
     * @returns Empty provider lists. 빈 프로바이더 목록입니다.
     */
    function emptyProviderLists(): ProviderLists {
        return { order: [], only: [], ignore: [] };
    }
    const provider = $derived(
        activePreset.openrouterProvider ?? emptyProviderLists(),
    );

    type ProviderField = keyof ProviderLists;

    /**
     * Returns a mutable copy of the active preset's OpenRouter provider lists.
     * 활성 프리셋의 OpenRouter 프로바이더 목록을 수정 가능한 복사본으로 반환합니다.
     *
     * @returns Copied provider lists for editing. 편집용으로 복사된 프로바이더 목록입니다.
     */
    function copyProviderLists() {
        return {
            order: [...(activePreset.openrouterProvider?.order ?? [])],
            only: [...(activePreset.openrouterProvider?.only ?? [])],
            ignore: [...(activePreset.openrouterProvider?.ignore ?? [])],
        };
    }

    /**
     * Persists one boolean root setting directly in SQL storage.
     * 불리언 루트 설정 하나를 SQL 저장소에 직접 저장합니다.
     *
     * @param key - Setting key to update. 수정할 설정 키입니다.
     * @param value - New boolean value. 저장할 불리언 값입니다.
     */
    async function persistSetting(
        key: "openrouterFallback" | "openrouterMiddleOut",
        value: boolean,
    ): Promise<void> {
        const sql = await getSqlStorage();
        await sql.setting.set(key, value);
    }

    /**
     * Updates one OpenRouter provider list entry on the active preset.
     * 활성 프리셋의 OpenRouter 프로바이더 목록 항목 하나를 갱신합니다.
     *
     * @param field - Target provider list. 대상 프로바이더 목록입니다.
     * @param index - Entry index to update. 갱신할 항목 인덱스입니다.
     * @param value - New provider slug. 새 프로바이더 슬러그입니다.
     */
    async function setProviderItem(field: ProviderField, index: number, value: string): Promise<void> {
        const next = copyProviderLists();
        next[field][index] = value;
        await updateActivePreset({ openrouterProvider: next });
    }

    /**
     * Mutates one copied OpenRouter provider list and persists it on the active preset.
     * 복사한 OpenRouter 프로바이더 목록 하나를 변경한 뒤 활성 프리셋에 저장합니다.
     *
     * @param field - Target provider list. 대상 프로바이더 목록입니다.
     * @param mutate - Callback that edits the list in place. 목록을 직접 수정하는 콜백입니다.
     */
    async function updateProvider(field: ProviderField, mutate: (values: string[]) => void): Promise<void> {
        const next = copyProviderLists();
        mutate(next[field]);
        await updateActivePreset({ openrouterProvider: next });
    }
</script>

<Accordion name={`OpenRouter ${m.settings()}`} styled>
    <div class="flex items-center mb-4">
        <Check check={settings.openrouterFallback} onChange={(value: boolean) => { void persistSetting("openrouterFallback", value) }} name={m.openRouterFallback()}/>
    </div>
    <div class="flex items-center mb-4">
        <Check check={settings.openrouterMiddleOut} onChange={(value: boolean) => { void persistSetting("openrouterMiddleOut", value) }} name={m.openRouterMiddleOut()}/>
    </div>
    <div class="flex items-center mb-4">
        <Check check={activePreset.useInstructPrompt} onChange={(value: boolean) => { void updateActivePreset({ useInstructPrompt: value }) }} name={m.useInstructPrompt()}/>
    </div>
    {#await getOpenRouterProviders()}
        <Accordion name={m.openRouterProviderOrder()} help="openRouterProviderOrder" styled>
            <p>{m.loading()}...</p>
        </Accordion>
        <Accordion name={m.openRouterProviderOnly()} help="openRouterProviderOnly" styled>
            <p>{m.loading()}...</p>
        </Accordion>
        <Accordion name={m.openRouterProviderIgnore()} help="openRouterProviderIgnore" styled>
            <p>{m.loading()}...</p>
        </Accordion>
    {:then openRouterProviders}
        <Accordion name={m.openRouterProviderOrder()} help="openRouterProviderOrder" styled>
            {#each provider.order as currentValue, i (i)}
                <span class="text-textcolor mt-4">
                    {m.provider()} {i + 1}
                </span>
                <OpenrouterProviderList value={currentValue} onChange={(value: string) => { void setProviderItem("order", i, value) }} options={openRouterProviders} />
            {/each}
            <div class="flex gap-2">
                <button class="bg-selected text-textcolor p-2 rounded-md" onclick={() => {
                    void updateProvider("order", (values) => {
                        values.push('')
                    })
            }}><PlusIcon /></button>
                <button class="bg-red-500 text-white p-2 rounded-md" onclick={() => {
                    void updateProvider("order", (values) => {
                        values.pop()
                    })
            }}><TrashIcon /></button>
            </div>
        </Accordion>

        <Accordion name={m.openRouterProviderOnly()} help="openRouterProviderOnly" styled>
            {#each provider.only as model, i (i)}
                <span class="text-textcolor mt-4">
                    {m.provider()} {i + 1}
                </span>
                <OpenrouterProviderList value={model} onChange={(value: string) => { void setProviderItem("only", i, value) }} options={openRouterProviders} />
            {/each}
            <div class="flex gap-2">
                <button class="bg-selected text-textcolor p-2 rounded-md" onclick={() => {
                    void updateProvider("only", (values) => {
                        values.push('')
                    })
            }}><PlusIcon /></button>
                <button class="bg-red-500 text-white p-2 rounded-md" onclick={() => {
                    void updateProvider("only", (values) => {
                        values.pop()
                    })
            }}><TrashIcon /></button>
            </div>
        </Accordion>

        <Accordion name={m.openRouterProviderIgnore()} help="openRouterProviderIgnore" styled>
            {#each provider.ignore as model, i (i)}
                <span class="text-textcolor mt-4">
                    {m.provider()} {i + 1}
                </span>
                <OpenrouterProviderList value={model} onChange={(value: string) => { void setProviderItem("ignore", i, value) }} options={openRouterProviders} />
            {/each}
            <div class="flex gap-2">
                <button class="bg-selected text-textcolor p-2 rounded-md" onclick={() => {
                    void updateProvider("ignore", (values) => {
                        values.push('')
                    })
            }}><PlusIcon /></button>
                <button class="bg-red-500 text-white p-2 rounded-md" onclick={() => {
                    void updateProvider("ignore", (values) => {
                        values.pop()
                    })
            }}><TrashIcon /></button>
            </div>
        </Accordion>
    {/await}

    {#if activePreset.useInstructPrompt}
        <ChatFormatSettings />
    {/if}
</Accordion>
