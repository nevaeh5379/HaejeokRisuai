<script lang="ts">
    import { describeBoundaryError } from "@risuai/protocol/boundaries/error.ts";
    import { useSettingsSave } from "src/ts/setting/debouncedWrite";
    import { DownloadIcon, HardDriveUploadIcon, PencilIcon, PlusIcon, TrashIcon } from "@lucide/svelte";
    import Help from "src/lib/Others/Help.svelte";
    import NumberInput from "src/lib/UI/GUI/NumberInput.svelte";
    import TextAreaInput from "src/lib/UI/GUI/TextAreaInput.svelte";
    import { alertConfirm, alertError, alertInput, alertNormal } from "src/ts/gui/alert";
    import { downloadFile } from "src/ts/core/globalApi.svelte";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import {
        createTranslatorPreset,
        decodeTranslatorPresetFile,
        defaultTranslatorPrompt,
        encodeTranslatorPresetFile,
        getTranslatorPresetDownloadName,
        normalizeTranslatorPresetState,
        translatorPresetImportExtensions,
    } from "src/ts/translator/presets";
    import { selectSingleFile } from "src/ts/util/util";
    import * as m from "src/paraglide/messages";
    import type { TranslatorPreset } from "@risuai/protocol/domain/translatorPresets.ts";
    import { untrack } from "svelte";

    const settingsKeys = [
        "translatorPresets",
        "translatorPresetId",
        "translatorPrompt",
        "translatorMaxResponse",
    ] as const;
    const settingsDefaults: {
        translatorPresets: TranslatorPreset[];
        translatorPresetId: number;
        translatorPrompt: string;
        translatorMaxResponse: number;
    } = {
        translatorPresets: [],
        translatorPresetId: 0,
        translatorPrompt: "",
        translatorMaxResponse: 1000,
    };

    type SqlStorage = Awaited<ReturnType<typeof getSqlStorage>>;

    /**
     * Resolves the active preset ID, falling back to the first preset.
     * 활성 프리셋 ID를 찾고, 없으면 첫 번째 프리셋으로 대체함.
     *
     * @param sql - SQL storage handle. SQL 저장소 핸들.
     * @returns Active or first preset ID, or `null` when none exists. 활성 또는 첫 번째 프리셋 ID, 없을 시 `null`.
     */
    async function resolveActivePresetId(sql: SqlStorage): Promise<string | null> {
        const active = await sql.preset.active.get();
        if (active !== null) return active.id;
        const first = await sql.preset.list({ offset: 0, limit: 1 });
        return first.length > 0 ? first[0].id : null;
    }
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
    const maxResponseQuery = createSqlQuery({
        domains: ["preset"],
        query: async () => {
            const sql = await getSqlStorage();
            const targetId = await resolveActivePresetId(sql);
            if (targetId === null) return null;
            const fields = await sql.preset.read(targetId, "maxResponse");
            return { targetId, value: fields.maxResponse };
        },
    });

    let translatorPresets = $state<TranslatorPreset[]>([]);
    let translatorPresetId = $state(0);
    let hydrated = $state(false);
    const translatorSave = useSettingsSave();
    const responseSave = useSettingsSave();
    let responseDraft = $state<{ targetId: string; value: number }>();

    $effect(() => {
        if (maxResponseQuery.data && !responseSave.pending) responseDraft = undefined;
    });

    /**
     * Normalizes, updates local UI state, and persists the translator preset state.
     * 번역기 프리셋 상태를 정규화하고 로컬 UI 상태를 갱신한 뒤 저장함.
     *
     * @param nextPresets - Presets to save. 저장할 프리셋 목록.
     * @param nextPresetId - Selected preset index. 선택할 프리셋 인덱스.
     * @param debounce - Delay repeated prompt edits. 연속 프롬프트 편집의 저장을 지연할지 여부.
     */
    async function persistTranslatorState(
        nextPresets: TranslatorPreset[],
        nextPresetId: number,
        debounce = false,
    ): Promise<void> {
        const normalized = normalizeTranslatorPresetState({
            translatorPresets: nextPresets.map((preset) => ({ ...preset })),
            translatorPresetId: nextPresetId,
            translatorPrompt: settings.translatorPrompt,
            translatorMaxResponse: settings.translatorMaxResponse,
        });
        const normalizedPresets = normalized.translatorPresets;
        const normalizedId = normalized.translatorPresetId;
        translatorPresets = normalizedPresets.map((preset) => ({ ...preset }));
        translatorPresetId = normalizedId;
        translatorSave.schedule(async () => {
            const sql = await getSqlStorage();
            await Promise.all([
                sql.setting.set("translatorPresets", normalizedPresets),
                sql.setting.set("translatorPresetId", normalizedId),
                sql.setting.set("translatorPrompt", normalized.translatorPrompt),
                sql.setting.set("translatorMaxResponse", normalized.translatorMaxResponse),
            ]);
        });
        if (!debounce) await translatorSave.flush();
    }

    /**
     * Updates the prompt text of one translator preset and persists the change.
     * 번역기 프리셋 하나의 프롬프트를 갱신하고 변경 사항을 저장함.
     *
     * @param index - Preset index to edit. 편집할 프리셋 인덱스.
     * @param value - New prompt text. 새 프롬프트 텍스트.
     */
    async function updatePresetPrompt(index: number, value: string): Promise<void> {
        if (index < 0 || index >= translatorPresets.length) return;
        const presets = translatorPresets.map((preset) => ({ ...preset }));
        const preset = presets[index];
        preset.prompt = value;
        await persistTranslatorState(presets, translatorPresetId, true);
    }

    /**
     * Persists the active preset's shared max response value.
     * 활성 프리셋의 공유 최대 응답 값을 저장함.
     *
     * @param value - New max response value. 새 최대 응답 값.
     */
    function updateMaxResponse(value: number): void {
        const targetId = maxResponseQuery.data?.targetId;
        if (!targetId) return;
        responseDraft = { targetId, value };
        responseSave.schedule(async () => {
            const sql = await getSqlStorage();
            await sql.preset.update(targetId, { maxResponse: value });
        }, targetId);
    }

    $effect(() => {
        if (settingsQuery.data == null) return;
        const incoming = normalizeTranslatorPresetState({
            translatorPresets: settings.translatorPresets.map((preset) => ({
                name: preset.name,
                prompt: preset.prompt,
                maxResponse: preset.maxResponse,
            })),
            translatorPresetId: settings.translatorPresetId,
            translatorPrompt: settings.translatorPrompt,
            translatorMaxResponse: settings.translatorMaxResponse,
        });
        const incomingJson = JSON.stringify([
            incoming.translatorPresets,
            incoming.translatorPresetId,
        ]);
        if (!untrack(() => hydrated)) {
            translatorPresets = incoming.translatorPresets.map((preset) => ({ ...preset }));
            translatorPresetId = incoming.translatorPresetId;
            hydrated = true;
            return;
        }
        if (translatorSave.pending) return;
        const localJson = untrack(() =>
            JSON.stringify([translatorPresets, translatorPresetId]),
        );
        if (incomingJson !== localJson) {
            translatorPresets = incoming.translatorPresets.map((preset) => ({ ...preset }));
            translatorPresetId = incoming.translatorPresetId;
        }
    });
</script>

<span class="text-textcolor mt-4">Preset</span>
<select
    class="risu-select border border-darkborderc focus:border-borderc rounded-md shadow-xs text-textcolor bg-transparent focus:ring-borderc focus:ring-2 focus:outline-hidden transition-colors duration-200 text-md px-4 py-2 mb-1"
    value={translatorPresetId}
    onchange={(event) => {
        void persistTranslatorState(translatorPresets, Number(event.currentTarget.value));
    }}
>
    {#each translatorPresets as preset, i (i)}
        <option class="bg-darkbg appearance-none" value={i}>{preset.name}</option>
    {/each}
</select>

<div class="flex items-center mb-4">
    <button
        class="mr-2 text-textcolor2 hover:text-green-500 cursor-pointer"
        onclick={() => {
            const presets = translatorPresets.map((preset) => ({ ...preset }));
            presets.push(createTranslatorPreset());
            void persistTranslatorState(presets, presets.length - 1);
        }}
    >
        <PlusIcon size={24} />
    </button>

    <button
        class="mr-2 text-textcolor2 hover:text-green-500 cursor-pointer"
        onclick={async () => {
            const presets = translatorPresets.map((preset) => ({ ...preset }));

            if (presets.length === 0) {
                await alertError("There must be at least one preset.");
                return;
            }

            const id = translatorPresetId;
            if (id < 0 || id >= presets.length) return;
            const preset = presets[id];
            const newName = await alertInput(`Enter new name for ${preset.name}`, [], preset.name);

            if (!newName || newName.trim().length === 0) return;

            preset.name = newName;
            await persistTranslatorState(presets, id);
        }}
    >
        <PencilIcon size={24} />
    </button>

    <button
        class="mr-2 text-textcolor2 hover:text-green-500 cursor-pointer"
        onclick={async () => {
            const presets = translatorPresets.map((preset) => ({ ...preset }));

            if (presets.length <= 1) {
                await alertError("There must be at least one preset.");
                return;
            }

            const id = translatorPresetId;
            if (id < 0 || id >= presets.length) return;
            const preset = presets[id];
            const confirmed = await alertConfirm(`${m.removeConfirm()}${preset.name}`);

            if (!confirmed) return;

            presets.splice(id, 1);
            await persistTranslatorState(presets, 0);
        }}
    >
        <TrashIcon size={24} />
    </button>

    <div class="ml-2 mr-4 w-px h-full bg-darkborderc"></div>

    <button
        class="mr-2 text-textcolor2 hover:text-green-500 cursor-pointer"
        onclick={async () => {
            try {
                const presets = translatorPresets;

                if (presets.length === 0) {
                    await alertError("There must be at least one preset.");
                    return;
                }

                if (translatorPresetId < 0 || translatorPresetId >= presets.length) return;
                const preset = presets[translatorPresetId];
                await downloadFile(
                    getTranslatorPresetDownloadName(preset.name),
                    await encodeTranslatorPresetFile(preset)
                );
                alertNormal(m.successExport());
            } catch (error) {
                await alertError(describeBoundaryError(error));
            }
        }}
    >
        <DownloadIcon size={24} />
    </button>

    <button
        class="mr-2 text-textcolor2 hover:text-green-500 cursor-pointer"
        onclick={async () => {
            try {
                const selectedFile = await selectSingleFile(translatorPresetImportExtensions);

                if (!selectedFile) return;

                const newPreset = await decodeTranslatorPresetFile(selectedFile.data);
                const presets = translatorPresets.map((preset) => ({ ...preset }));

                presets.push(newPreset);
                await persistTranslatorState(presets, presets.length - 1);

                alertNormal(m.successImport());
            } catch (error) {
                await alertError(describeBoundaryError(error));
            }
        }}
    >
        <HardDriveUploadIcon size={24} />
    </button>
</div>

{#if translatorPresets[translatorPresetId]}
    <span class="text-textcolor mt-4">{m.translationResponseSize()}</span>
    <NumberInput
        min={0}
        max={2048}
        marginBottom={true}
        bind:value={() => (responseDraft && responseDraft.targetId === maxResponseQuery.data?.targetId ? responseDraft.value : maxResponseQuery.data?.value ?? 300), (value: number) => {
            void updateMaxResponse(value);
        }}
    />
    <span class="text-textcolor mt-4">{m.translatorPrompt()} <Help key="translatorPrompt" /></span>
    <TextAreaInput
        bind:value={() => translatorPresets[translatorPresetId]?.prompt ?? "", (value: string) => {
            void updatePresetPrompt(translatorPresetId, value);
        }}
        placeholder={defaultTranslatorPrompt}
    />
{/if}
