<script lang="ts">

import { language } from "src/lang";
    import Accordion from "src/lib/UI/Accordion.svelte";
    import Check from "src/lib/UI/GUI/CheckInput.svelte";

    import { createSettingsQuery, createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { loadActivePreset, updateActivePreset } from "src/ts/storage/sql/presetActions";
    import { createPresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
    import ChatFormatSettings from "./ChatFormatSettings.svelte";
    import OpenrouterProviderList from "src/lib/UI/OpenrouterProviderList.svelte";
    import { PlusIcon, TrashIcon } from "@lucide/svelte";
    import { getOpenRouterProviders } from 'src/ts/model/openrouter'

    const settingsQuery = createSettingsQuery(
        ["openrouterFallback", "openrouterMiddleOut"] as const,
        { openrouterFallback: false, openrouterMiddleOut: false },
    );
    const presetQuery = createSqlQuery({
        domains: ["preset"],
        query: () => loadActivePreset(),
    });
    const activePreset = $derived(presetQuery.data?.settings ?? createPresetSettings());
    const provider = $derived(
        activePreset.openrouterProvider ?? {
            order: [] as string[],
            only: [] as string[],
            ignore: [] as string[],
        },
    );

    type ProviderField = "order" | "only" | "ignore";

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

<Accordion name={`OpenRouter ${language.settings}`} styled>
    <div class="flex items-center mb-4">
        <Check check={settingsQuery.values.openrouterFallback} onChange={(value) => { void persistSetting("openrouterFallback", value) }} name={language.openRouterFallback}/>
    </div>
    <div class="flex items-center mb-4">
        <Check check={settingsQuery.values.openrouterMiddleOut} onChange={(value) => { void persistSetting("openrouterMiddleOut", value) }} name={language.openRouterMiddleOut}/>
    </div>
    <div class="flex items-center mb-4">
        <Check check={activePreset.useInstructPrompt} onChange={(value) => { void updateActivePreset({ useInstructPrompt: value }) }} name={language.useInstructPrompt}/>
    </div>
    {#await getOpenRouterProviders()}
        <Accordion name={language.openRouterProviderOrder} help="openRouterProviderOrder" styled>
            <p>{language.loading}...</p>
        </Accordion>
        <Accordion name={language.openRouterProviderOnly} help="openRouterProviderOnly" styled>
            <p>{language.loading}...</p>
        </Accordion>
        <Accordion name={language.openRouterProviderIgnore} help="openRouterProviderIgnore" styled>
            <p>{language.loading}...</p>
        </Accordion>
    {:then openRouterProviders}
        <Accordion name={language.openRouterProviderOrder} help="openRouterProviderOrder" styled>
            {#each provider.order as _, i}
                <span class="text-textcolor mt-4">
                    {language.provider} {i + 1}
                </span>
                <OpenrouterProviderList value={provider.order[i]} onChange={(value) => { void setProviderItem("order", i, value) }} options={openRouterProviders} />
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

        <Accordion name={language.openRouterProviderOnly} help="openRouterProviderOnly" styled>
            {#each provider.only as model, i}
                <span class="text-textcolor mt-4">
                    {language.provider} {i + 1}
                </span>
                <OpenrouterProviderList value={provider.only[i]} onChange={(value) => { void setProviderItem("only", i, value) }} options={openRouterProviders} />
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

        <Accordion name={language.openRouterProviderIgnore} help="openRouterProviderIgnore" styled>
            {#each provider.ignore as model, i}
                <span class="text-textcolor mt-4">
                    {language.provider} {i + 1}
                </span>
                <OpenrouterProviderList value={provider.ignore[i]} onChange={(value) => { void setProviderItem("ignore", i, value) }} options={openRouterProviders} />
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
