<script lang="ts">
    import { normalizeMemoryRatios } from "src/ts/process/memory/hypav3Preset";
    import * as m from "src/paraglide/messages";
    import Accordion from "src/lib/UI/Accordion.svelte";
    import Check from "src/lib/UI/GUI/CheckInput.svelte";
    import NumberInput from "src/lib/UI/GUI/NumberInput.svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import TextAreaInput from "src/lib/UI/GUI/TextAreaInput.svelte";
    import SliderInput from "src/lib/UI/GUI/SliderInput.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import Help from "src/lib/Others/Help.svelte";
    import { alertConfirm, alertError, alertInput, alertNormal } from "src/ts/gui/alert";
    import { downloadFile } from "src/ts/core/globalApi.svelte";
    import { selectSingleFile } from "src/ts/util/util";
    import { PlusIcon, PencilIcon, TrashIcon, DownloadIcon, HardDriveUploadIcon } from "@lucide/svelte";
    import { createHypaV3Preset } from "src/ts/process/memory/hypav3";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
    import { tokenizePreset } from "src/ts/process/chat/prompt";
    import { getCharToken } from "src/ts/tokenizer/tokenizer";
    import { createPresetSettings, PRESET_SETTING_KEYS } from "@risuai/protocol/domain/presetSchema.ts";
    import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
    import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
    import {
        parseHypaV3Import,
        type MemorySettingKey,
        type MemorySettingsState,
    } from "./OtherBotSettingsHelpers";

    type HypaV3PresetSettings = MemorySettingsState["hypaV3Presets"][number]["settings"];

    interface Props {
        settings: MemorySettingsState;
        disabled: boolean;
        updateSetting: <K extends MemorySettingKey>(
            key: K,
            value: SettingFields[K],
            immediate?: boolean,
        ) => void;
        updateSettingsBatch: (
            apply: (set: <K extends MemorySettingKey>(key: K, value: SettingFields[K]) => void) => void,
        ) => void;
    }

    let { settings, disabled, updateSetting, updateSettingsBatch }: Props = $props();

    const presetReadKeys: [keyof PresetFields, ...(keyof PresetFields)[]] = [
        "id",
        "position",
        "name",
        "image",
        ...PRESET_SETTING_KEYS,
    ];

    /**
     * Returns the active long-term memory algorithm identifier.
     * 현재 활성 장기 기억 알고리즘 식별자를 반환함.
     *
     * @returns Selected memory algorithm identifier. 선택된 기억 알고리즘 식별자.
     */
    function getMemoryAlgorithmType(): string {
        if (settings.hypaV3) return "hypaV3";
        if (settings.hypav2) return "hypaV2";
        if (settings.supaModelType !== "none") return "supaMemory";
        if (settings.hanuraiEnable) return "hanuraiMemory";
        return "none";
    }

    /**
     * Applies a long-term memory algorithm selection to the settings flags.
     * 장기 기억 알고리즘 선택을 설정 플래그에 적용함.
     *
     * @param value - Selected algorithm identifier. 선택된 알고리즘 식별자.
     */
    function handleMemoryAlgorithmChange(value: string): void {
        updateSettingsBatch((set) => {
            if (value === "supaMemory") {
                set("supaModelType", "distilbart");
                set("memoryAlgorithmType", "supaMemory");
                set("hypav2", false);
                set("hanuraiEnable", false);
                set("hypaV3", false);
            } else if (value === "hanuraiMemory") {
                set("supaModelType", "none");
                set("memoryAlgorithmType", "hanuraiMemory");
                set("hypav2", false);
                set("hanuraiEnable", true);
                set("hypaV3", false);
            } else if (value === "hypaV2") {
                set("supaModelType", "distilbart");
                set("memoryAlgorithmType", "hypaMemoryV2");
                set("hypav2", true);
                set("hanuraiEnable", false);
                set("hypaV3", false);
            } else if (value === "hypaV3") {
                set("memoryAlgorithmType", "hypaMemoryV3");
                set("supaModelType", "none");
                set("hanuraiEnable", false);
                set("hypav2", false);
                set("hypaV3", true);
            } else {
                set("supaModelType", "none");
                set("memoryAlgorithmType", "none");
                set("hypav2", false);
                set("hanuraiEnable", false);
                set("hypaV3", false);
            }
        });
    }

    /**
     * Updates one or more fields on the currently selected HypaV3 preset.
     * 현재 선택된 HypaV3 프리셋의 하나 이상의 필드를 갱신함.
     *
     * @param patch - Partial HypaV3 preset settings update. 부분 HypaV3 프리셋 설정 업데이트.
     * @param immediate - When `true`, persists immediately instead of debouncing. `true`이면 디바운스 없이 즉시 저장함.
     */
    function updateActiveHypaV3Settings(
        patch: Partial<HypaV3PresetSettings>,
        immediate = false,
    ): void {
        const activeIndex = settings.hypaV3PresetId;
        const nextPresets = settings.hypaV3Presets.map((preset, index) =>
            index === activeIndex
                ? { ...preset, settings: { ...preset.settings, ...patch } }
                : preset,
        );
        updateSetting("hypaV3Presets", nextPresets, immediate);
    }

    let lastNormalized: HypaV3PresetSettings | undefined;
    $effect(() => {
        if (settings.hypaV3PresetId < 0) return;
        const active = settings.hypaV3Presets.at(settings.hypaV3PresetId);
        if (!active || active.settings === lastNormalized) return;
        const normalized = normalizeMemoryRatios(active.settings);
        if (normalized === active.settings) return;
        lastNormalized = active.settings;
        updateActiveHypaV3Settings(normalized, true);
    });

    /**
     * Updates the HypaV3 recent memory ratio while clamping combined ratios to at most 1.
     * 합산 비율이 1을 넘지 않도록 제한하면서 HypaV3 최근 기억 비율을 갱신함.
     *
     * @param rawValue - Next recent memory ratio. 새 최근 기억 비율.
     * @param currentSimilar - Current similar memory ratio. 현재 유사 기억 비율.
     */
    function updateRecentMemoryRatio(rawValue: number, currentSimilar: number): void {
        const nextRecent = Math.min(rawValue, 1);
        const nextSimilar =
            nextRecent + currentSimilar > 1 ? 1 - nextRecent : currentSimilar;
        updateActiveHypaV3Settings({
            recentMemoryRatio: nextRecent,
            similarMemoryRatio: nextSimilar,
        });
    }

    /**
     * Updates the HypaV3 similar memory ratio while clamping combined ratios to at most 1.
     * 합산 비율이 1을 넘지 않도록 제한하면서 HypaV3 유사 기억 비율을 갱신함.
     *
     * @param rawValue - Next similar memory ratio. 새 유사 기억 비율.
     * @param currentRecent - Current recent memory ratio. 현재 최근 기억 비율.
     */
    function updateSimilarMemoryRatio(rawValue: number, currentRecent: number): void {
        const nextSimilar = Math.min(rawValue, 1);
        const nextRecent =
            nextSimilar + currentRecent > 1 ? 1 - nextSimilar : currentRecent;
        updateActiveHypaV3Settings({
            similarMemoryRatio: nextSimilar,
            recentMemoryRatio: nextRecent,
        });
    }

    /**
     * Updates a field on `hypaCustomSettings`.
     * `hypaCustomSettings`의 필드를 갱신함.
     *
     * @param patch - Partial custom embedding settings update. 부분 사용자 정의 임베딩 설정 업데이트.
     */
    function updateHypaCustomSettings(
        patch: Partial<MemorySettingsState["hypaCustomSettings"]>,
    ): void {
        updateSetting("hypaCustomSettings", {
            ...settings.hypaCustomSettings,
            ...patch,
        });
    }

    /**
     * Computes the maximum safe memory token ratio for the current character and preset.
     * 현재 캐릭터와 프리셋의 최대 안전 기억 토큰 비율을 계산함.
     *
     * @returns Maximum memory ratio clamped to [0, 1]. [0, 1] 범위로 제한된 최대 기억 비율.
     */
    async function getMaxMemoryRatio(): Promise<number> {
        const chaId = activeSelection.chaId;
        const sql = await getSqlStorage();
        const [active, charFields] = await Promise.all([
            (async () => {
                const activePreset = await sql.preset.active.get();
                let targetId = activePreset?.id ?? null;
                if (!targetId) {
                    const first = await sql.preset.list({ offset: 0, limit: 1 });
                    targetId = first.at(0)?.id ?? null;
                }
                if (!targetId) {
                    return {
                        id: null,
                        name: "",
                        image: "",
                        settings: createPresetSettings(),
                    };
                }
                const raw = await sql.preset.read(targetId, ...presetReadKeys);
                return {
                    id: targetId,
                    name: raw.name,
                    image: raw.image ?? "",
                    settings: createPresetSettings(raw),
                };
            })(),
            chaId ? sql.character.read(chaId, "loreSettings") : Promise.resolve(null),
        ]);
        const promptTemplateToken = await tokenizePreset(active.settings.promptTemplate ?? []);
        if (!chaId) return 0;
        const charToken = await getCharToken();
        const maxLoreToken = charFields?.loreSettings?.tokenBudget ?? settings.loreBookToken;
        const maxResponse = active.settings.maxResponse;
        const requiredToken = promptTemplateToken + charToken.persistant + Math.min(charToken.dynamic, maxLoreToken) + maxResponse * 3;
        const maxContext = active.settings.maxContext;

        if (maxContext === 0) {
            return 0;
        }

        const maxMemoryRatio = Math.max((maxContext - requiredToken) / maxContext, 0);

        return parseFloat(maxMemoryRatio.toFixed(2));
    }
</script>

<Accordion name={m.longTermMemory()} styled {disabled}>
    <span class="text-textcolor mt-4">{m.type()}</span>

    <SelectInput
        className="mb-4"
        value={getMemoryAlgorithmType()}
        onchange={(event: Event & { currentTarget: EventTarget & HTMLSelectElement }) => {
            handleMemoryAlgorithmChange(event.currentTarget.value)
        }}
    >
        <OptionInput value="none" >None</OptionInput>
        <OptionInput value="supaMemory" >{m.SuperMemory()}</OptionInput>
        <OptionInput value="hypaV2" >{m.HypaMemory()} V2</OptionInput>
        <OptionInput value="hanuraiMemory" >{m.hanuraiMemory()}</OptionInput>
        <OptionInput value="hypaV3" >{m.HypaMemory()} V3</OptionInput>
    </SelectInput>

    {#if settings.hanuraiEnable}
        <span class="mb-2 text-textcolor2 text-sm text-wrap wrap-break-word max-w-full">{m.hanuraiDesc()}</span>
        <span>Chunk Size</span>
        <NumberInput
            size="sm"
            marginBottom
            bind:value={() => settings.hanuraiTokens, (v) => updateSetting("hanuraiTokens", v)}
            min={100}
        />
        <div class="flex mb-4">
            <Check
                bind:check={() => settings.hanuraiSplit, (v) => updateSetting("hanuraiSplit", v, true)}
                name="Text Spliting"
            />
        </div>
    {:else if settings.hypav2}
        <span class="mb-2 text-textcolor2 text-sm text-wrap wrap-break-word max-w-full">{m.hypaV2Desc()}</span>
        <span class="text-textcolor mt-4">{m.SuperMemory()} {m.model()}</span>
        <SelectInput
            className="mt-2 mb-2"
            bind:value={() => settings.supaModelType, (v) => updateSetting("supaModelType", v, true)}
        >
            <OptionInput value="distilbart">distilbart-cnn-6-6 (Free/Local)</OptionInput>
            <OptionInput value="instruct35">OpenAI 3.5 Turbo Instruct</OptionInput>
            <OptionInput value="subModel">{m.submodel()}</OptionInput>
        </SelectInput>
        {#if settings.supaModelType === 'davinci' || settings.supaModelType === 'curie' || settings.supaModelType === 'instruct35'}
        <span class="text-textcolor">{m.SuperMemory()} OpenAI Key</span>
        <TextInput
            size="sm"
            marginBottom
            bind:value={() => settings.supaMemoryKey, (v) => updateSetting("supaMemoryKey", v)}
        />
        {/if}
        <span class="text-textcolor">{m.summarizationPrompt()} <Help key="summarizationPrompt" /></span>
        <TextAreaInput
            size="sm"
            bind:value={() => settings.supaMemoryPrompt, (v) => updateSetting("supaMemoryPrompt", v)}
            placeholder="Leave it blank to use default"
        />
        <span class="text-textcolor">{m.hypaChunkSize()}</span>
        <NumberInput
            size="sm"
            marginBottom
            bind:value={() => settings.hypaChunkSize, (v) => updateSetting("hypaChunkSize", v)}
            min={100}
        />
        <span class="text-textcolor">{m.hypaAllocatedTokens()}</span>
        <NumberInput
            size="sm"
            marginBottom
            bind:value={() => settings.hypaAllocatedTokens, (v) => updateSetting("hypaAllocatedTokens", v)}
            min={100}
        />
    {:else if settings.hypaV3}
        <span class="max-w-full mb-6 text-sm text-wrap wrap-break-word text-textcolor2">{m.hypaV3Settings_descriptionLabel()}</span>
        <span class="text-textcolor">Preset</span>
        <select class="risu-select border border-darkborderc focus:border-borderc rounded-md shadow-xs text-textcolor bg-transparent focus:ring-borderc focus:ring-2 focus:outline-hidden transition-colors duration-200 text-md px-4 py-2 mb-1"
            bind:value={() => settings.hypaV3PresetId, (v) => updateSetting("hypaV3PresetId", v, true)}
        >
            {#each settings.hypaV3Presets as preset, i (i)}
                <option class="bg-darkbg appearance-none" value={i}>{preset.name}</option>
            {/each}
        </select>

        <div class="flex items-center mb-8">
            <button class="mr-2 text-textcolor2 hover:text-green-500 cursor-pointer" onclick={() => {
                const newPreset = createHypaV3Preset()
                const nextPresets = [...settings.hypaV3Presets, newPreset]
                updateSettingsBatch((set) => {
                    set("hypaV3Presets", nextPresets)
                    set("hypaV3PresetId", nextPresets.length - 1)
                })
            }}>
                <PlusIcon size={24}/>
            </button>

            <button class="mr-2 text-textcolor2 hover:text-green-500 cursor-pointer" onclick={async () => {
                const presets = settings.hypaV3Presets

                if(presets.length === 0){
                    void alertError("There must be least one preset.")
                    return
                }

                const id = settings.hypaV3PresetId
                const preset = presets[id]
                const newName = await alertInput(`Enter new name for ${preset.name}`, [], preset.name)

                if (!newName || newName.trim().length === 0) return

                const nextPresets = settings.hypaV3Presets.map((item, index) =>
                    index === id ? { ...item, name: newName } : item,
                )
                updateSetting("hypaV3Presets", nextPresets, true)
            }}>
                <PencilIcon size={24}/>
            </button>

            <button class="mr-2 text-textcolor2 hover:text-green-500 cursor-pointer" onclick={async () => {
                const presets = settings.hypaV3Presets

                if(presets.length <= 1){
                    void alertError("There must be least one preset.")
                    return
                }

                const id = settings.hypaV3PresetId
                const preset = presets[id]
                const confirmed = await alertConfirm(`${m.removeConfirm()}${preset.name}`)

                if (!confirmed) return

                const nextPresets = settings.hypaV3Presets.filter((_, index) => index !== id)
                updateSettingsBatch((set) => {
                    set("hypaV3PresetId", 0)
                    set("hypaV3Presets", nextPresets)
                })
            }}>
                <TrashIcon size={24}/>
            </button>

            <div class="ml-2 mr-4 w-px h-full bg-darkborderc"></div>

            <button class="mr-2 text-textcolor2 hover:text-green-500 cursor-pointer" onclick={async() => {
                try {
                    const presets = settings.hypaV3Presets

                    if(presets.length === 0){
                        void alertError("There must be least one preset.")
                        return
                    }

                    const id = settings.hypaV3PresetId
                    const preset = presets[id]
                    const bytesExport = Buffer.from(JSON.stringify({
                        type: 'risu',
                        ver: 1,
                        data: preset
                    }), 'utf-8')

                    await downloadFile(`hypaV3_export_${preset.name}.json`, bytesExport)
                    alertNormal(m.successExport())
                } catch (error) {
                    void alertError(`${error}`)
                }
            }}>
                <DownloadIcon size={24}/>
            </button>

            <button class="mr-2 text-textcolor2 hover:text-green-500 cursor-pointer" onclick={async() => {
                try {
                    const selectedFile = await selectSingleFile(['json'])
                    if(!selectedFile) return
                    const imported = parseHypaV3Import(
                        Buffer.from(selectedFile.data).toString('utf-8'),
                    )
                    if(!imported) return

                    const newPreset = createHypaV3Preset(
                        imported.name,
                        imported.settings
                    );
                    const nextPresets = [...settings.hypaV3Presets, newPreset]
                    updateSettingsBatch((set) => {
                        set("hypaV3Presets", nextPresets)
                        set("hypaV3PresetId", nextPresets.length - 1)
                    })

                    alertNormal(m.successImport())
                } catch (error) {
                    void alertError(`${error}`)
                }
            }}>
                <HardDriveUploadIcon size={24}/>
            </button>
        </div>

        {#if settings.hypaV3Presets.at(settings.hypaV3PresetId)}
            {@const hypaSettings = settings.hypaV3Presets[settings.hypaV3PresetId].settings}

            <span class="text-textcolor">{m.summarizationPrompt()} <Help key="summarizationPrompt"/></span>
            <div class="mb-4">
                <TextAreaInput
                    size="sm"
                    placeholder={m.hypaV3Settings_supaMemoryPromptPlaceHolder()}
                    bind:value={() => hypaSettings.summarizationPrompt, (v) => updateActiveHypaV3Settings({ summarizationPrompt: v })}
                />
            </div>
            <span class="text-textcolor">{m.reSummarizationPrompt()} <Help key="reSummarizationPrompt"/></span>
            <div class="mb-4">
                <TextAreaInput
                    size="sm"
                    placeholder={m.hypaV3Settings_supaMemoryPromptPlaceHolder()}
                    bind:value={() => hypaSettings.reSummarizationPrompt, (v) => updateActiveHypaV3Settings({ reSummarizationPrompt: v })}
                />
            </div>
            {#await getMaxMemoryRatio() then maxMemoryRatio}
            <span class="text-textcolor">{m.hypaV3Settings_maxMemoryTokensRatioLabel()}</span>
            <NumberInput marginBottom disabled size="sm" value={maxMemoryRatio} />
            {:catch}
            <span class="mb-4 text-red-400">{m.hypaV3Settings_maxMemoryTokensRatioError()}</span>
            {/await}
            <span class="text-textcolor">{m.hypaV3Settings_memoryTokensRatioLabel()} <Help key="hypaV3MemoryTokensRatio"/></span>
            <SliderInput
                marginBottom
                min={0}
                max={1}
                step={0.01}
                fixed={2}
                bind:value={() => hypaSettings.memoryTokensRatio, (v) => updateActiveHypaV3Settings({ memoryTokensRatio: v })}
            />
            <span class="text-textcolor">{m.hypaV3Settings_extraSummarizationRatioLabel()} <Help key="hypaV3ExtraSummarizationRatio"/></span>
            <SliderInput
                marginBottom
                min={0}
                max={1 - hypaSettings.memoryTokensRatio}
                step={0.01}
                fixed={2}
                bind:value={() => hypaSettings.extraSummarizationRatio, (v) => updateActiveHypaV3Settings({ extraSummarizationRatio: v })}
            />
            <span class="text-textcolor">{m.hypaV3Settings_maxChatsPerSummaryLabel()} <Help key="hypaV3MaxChatsPerSummary"/></span>
            <NumberInput
                marginBottom
                size="sm"
                min={1}
                bind:value={() => hypaSettings.maxChatsPerSummary, (v) => updateActiveHypaV3Settings({ maxChatsPerSummary: v })}
            />
            <span class="text-textcolor">{m.hypaV3Settings_queryChatCountLabel()} <Help key="hypaV3QueryChatCount"/></span>
            <NumberInput
                marginBottom
                size="sm"
                min={1}
                max={20}
                bind:value={() => hypaSettings.queryChatCount, (v) => updateActiveHypaV3Settings({ queryChatCount: v })}
            />
            <span class="text-textcolor">{m.hypaV3Settings_summaryChunkSeparatorLabel()} <Help key="hypaV3SummaryChunkSeparator"/></span>
            <TextInput
                marginBottom
                size="sm"
                bind:value={() => hypaSettings.summaryChunkSeparator, (v) => updateActiveHypaV3Settings({ summaryChunkSeparator: v })}
            />
            <span class="text-textcolor">{m.hypaV3Settings_recentMemoryRatioLabel()} <Help key="hypaV3RecentMemoryRatio"/></span>
            <SliderInput
                marginBottom
                min={0}
                max={1}
                step={0.01}
                fixed={2}
                bind:value={() => hypaSettings.recentMemoryRatio, (v) => updateRecentMemoryRatio(v, hypaSettings.similarMemoryRatio)}
            />
            <span class="text-textcolor">{m.hypaV3Settings_similarMemoryRatioLabel()} <Help key="hypaV3SimilarMemoryRatio"/></span>
            <SliderInput
                marginBottom
                min={0}
                max={1}
                step={0.01}
                fixed={2}
                bind:value={() => hypaSettings.similarMemoryRatio, (v) => updateSimilarMemoryRatio(v, hypaSettings.recentMemoryRatio)}
            />
            <span class="text-textcolor">{m.hypaV3Settings_randomMemoryRatioLabel()} <Help key="hypaV3RandomMemoryRatio"/></span>
            <NumberInput marginBottom disabled size="sm" value={parseFloat((1 - hypaSettings.recentMemoryRatio - hypaSettings.similarMemoryRatio).toFixed(2))} />
            <div class="mb-2 flex items-center">
                <Check
                    name={m.hypaV3Settings_preserveOrphanedMemoryLabel()}
                    bind:check={() => hypaSettings.preserveOrphanedMemory, (v) => updateActiveHypaV3Settings({ preserveOrphanedMemory: v }, true)}
                />
                <Help key="hypaV3PreserveOrphanedMemory"/>
            </div>
            <div class="mb-2 flex items-center">
                <Check
                    name={m.hypaV3Settings_applyRegexScriptWhenRerollingLabel()}
                    bind:check={() => hypaSettings.processRegexScript, (v) => updateActiveHypaV3Settings({ processRegexScript: v }, true)}
                />
                <Help key="hypaV3ProcessRegexScript"/>
            </div>
            <div class="mb-2 flex items-center">
                <Check
                    name={m.hypaV3Settings_doNotSummarizeUserMessageLabel()}
                    bind:check={() => hypaSettings.doNotSummarizeUserMessage, (v) => updateActiveHypaV3Settings({ doNotSummarizeUserMessage: v }, true)}
                />
                <Help key="hypaV3DoNotSummarizeUserMessage"/>
            </div>
            <Accordion name="Advanced Settings" styled>
                <div class="mb-2 flex items-center">
                    <Check
                        name="Use Experimental Implementation"
                        bind:check={() => hypaSettings.useExperimentalImpl, (v) => updateActiveHypaV3Settings({ useExperimentalImpl: v }, true)}
                    />
                    <Help key="hypaV3UseExperimentalImpl"/>
                </div>
                <div class="mb-2 flex items-center">
                    <Check
                        name="Always Toggle On"
                        bind:check={() => hypaSettings.alwaysToggleOn, (v) => updateActiveHypaV3Settings({ alwaysToggleOn: v }, true)}
                    />
                    <Help key="hypaV3AlwaysToggleOn"/>
                </div>
                {#if hypaSettings.useExperimentalImpl}
                    <span class="text-textcolor">Summarization Requests Per Minute <Help key="hypaV3SummarizationRequestsPerMinute"/></span>
                    <NumberInput
                        marginBottom
                        size="sm"
                        min={1}
                        bind:value={() => hypaSettings.summarizationRequestsPerMinute, (v) => updateActiveHypaV3Settings({ summarizationRequestsPerMinute: v })}
                    />
                    <span class="text-textcolor">Summarization Max Concurrent <Help key="hypaV3SummarizationMaxConcurrent"/></span>
                    <NumberInput
                        marginBottom
                        size="sm"
                        min={1}
                        max={10}
                        bind:value={() => hypaSettings.summarizationMaxConcurrent, (v) => updateActiveHypaV3Settings({ summarizationMaxConcurrent: v })}
                    />
                    <span class="text-textcolor">Embedding Requests Per Minute <Help key="hypaV3EmbeddingRequestsPerMinute"/></span>
                    <NumberInput
                        marginBottom
                        size="sm"
                        min={1}
                        bind:value={() => hypaSettings.embeddingRequestsPerMinute, (v) => updateActiveHypaV3Settings({ embeddingRequestsPerMinute: v })}
                    />
                    <span class="text-textcolor">Embedding Max Concurrent <Help key="hypaV3EmbeddingMaxConcurrent"/></span>
                    <NumberInput
                        marginBottom
                        size="sm"
                        min={1}
                        max={10}
                        bind:value={() => hypaSettings.embeddingMaxConcurrent, (v) => updateActiveHypaV3Settings({ embeddingMaxConcurrent: v })}
                    />
                {:else}
                    <div class="mb-2 flex items-center">
                        <Check
                            name={m.hypaV3Settings_enableSimilarityCorrectionLabel()}
                            bind:check={() => hypaSettings.enableSimilarityCorrection, (v) => updateActiveHypaV3Settings({ enableSimilarityCorrection: v }, true)}
                        />
                        <Help key="hypaV3EnableSimilarityCorrection"/>
                    </div>
                {/if}
            </Accordion>
        {/if}

        <div class="mb-8"></div>
    {:else if settings.supaModelType !== 'none'}
        <span class="mb-2 text-textcolor2 text-sm text-wrap wrap-break-word max-w-full">{m.supaDesc()}</span>
        <span class="text-textcolor mt-4">{m.SuperMemory()} {m.model()}</span>
        <SelectInput
            className="mt-2 mb-2"
            bind:value={() => settings.supaModelType, (v) => updateSetting("supaModelType", v, true)}
        >
            <OptionInput value="distilbart" >distilbart-cnn-6-6 (Free/Local)</OptionInput>
            <OptionInput value="instruct35" >OpenAI 3.5 Turbo Instruct</OptionInput>
            <OptionInput value="subModel" >{m.submodel()}</OptionInput>
        </SelectInput>
        <span class="text-textcolor">{m.maxSupaChunkSize()}</span>
        <NumberInput
            size="sm"
            marginBottom
            bind:value={() => settings.maxSupaChunkSize, (v) => updateSetting("maxSupaChunkSize", v)}
            min={100}
        />
        {#if settings.supaModelType === 'davinci' || settings.supaModelType === 'curie' || settings.supaModelType === 'instruct35'}
            <span class="text-textcolor">{m.SuperMemory()} OpenAI Key</span>
            <TextInput
                size="sm"
                marginBottom
                bind:value={() => settings.supaMemoryKey, (v) => updateSetting("supaMemoryKey", v)}
            />
        {/if}
        {#if settings.supaModelType !== 'none'}
            <span class="text-textcolor">{m.SuperMemory()} Prompt</span>
            <TextInput
                size="sm"
                marginBottom
                bind:value={() => settings.supaMemoryPrompt, (v) => updateSetting("supaMemoryPrompt", v)}
                placeholder="Leave it blank to use default"
            />
        {/if}
        <div class="flex mb-4">
            <Check
                bind:check={() => settings.hypaMemory, (v) => updateSetting("hypaMemory", v, true)}
                name={m.enable() + ' ' + m.HypaMemory()}
            />
        </div>
    {/if}

    <span class="text-textcolor">{m.embedding()} <Help key="embedding"/></span>
    <SelectInput
        className="mb-4"
        bind:value={() => settings.hypaModel, (v) => updateSetting("hypaModel", v, true)}
    >
        <OptionInput value="openai3small">OpenAI text-embedding-3-small</OptionInput>
        <OptionInput value="openai3large">OpenAI text-embedding-3-large</OptionInput>
        <OptionInput value="ada">OpenAI Ada</OptionInput>
        <OptionInput value="voyageContext3">Voyage Context 3</OptionInput>
        <OptionInput value="custom">Custom (OpenAI-compatible)</OptionInput>
    </SelectInput>

    {#if settings.hypaModel === 'openai3small' || settings.hypaModel === 'openai3large' || settings.hypaModel === 'ada'}
        <span class="text-textcolor">OpenAI API Key</span>
        <TextInput
            size="sm"
            marginBottom
            bind:value={() => settings.supaMemoryKey, (v) => updateSetting("supaMemoryKey", v)}
        />
    {/if}

    {#if settings.hypaModel === 'custom'}
        <span class="text-textcolor">URL</span>
        <TextInput
            size="sm"
            marginBottom
            bind:value={() => settings.hypaCustomSettings.url, (v) => updateHypaCustomSettings({ url: v })}
        />
        <span class="text-textcolor">Key/Password</span>
        <TextInput
            size="sm"
            marginBottom
            bind:value={() => settings.hypaCustomSettings.key, (v) => updateHypaCustomSettings({ key: v })}
        />
        <span class="text-textcolor">Request Model</span>
        <TextInput
            size="sm"
            marginBottom
            bind:value={() => settings.hypaCustomSettings.model, (v) => updateHypaCustomSettings({ model: v })}
        />
    {/if}

    {#if settings.hypaModel === 'voyageContext3'}
        <span class="text-textcolor">Voyage API Key</span>
        <TextInput
            size="sm"
            marginBottom
            hideText={settings.hideApiKey}
            bind:value={() => settings.voyageApiKey, (v) => updateSetting("voyageApiKey", v)}
        />
    {/if}

</Accordion>
