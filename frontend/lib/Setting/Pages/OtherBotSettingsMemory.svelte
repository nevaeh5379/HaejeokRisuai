<script lang="ts">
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
    import {
        parseHypaV3Import,
        type MemorySettingsState,
    } from "./OtherBotSettingsHelpers";

    interface Props {
        appSettings: MemorySettingsState;
        disabled: boolean;
    }

    let { appSettings, disabled }: Props = $props();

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
        if (appSettings.hypaV3) return "hypaV3";
        if (appSettings.hypav2) return "hypaV2";
        if (appSettings.supaModelType !== "none") return "supaMemory";
        if (appSettings.hanuraiEnable) return "hanuraiMemory";
        return "none";
    }

    /**
     * Applies a long-term memory algorithm selection to the settings flags.
     * 장기 기억 알고리즘 선택을 설정 플래그에 적용함.
     *
     * @param value - Selected algorithm identifier. 선택된 알고리즘 식별자.
     */
    function handleMemoryAlgorithmChange(value: string): void {
        if (value === "supaMemory") {
            appSettings.supaModelType = "distilbart";
            appSettings.memoryAlgorithmType = "supaMemory";
            appSettings.hypav2 = false;
            appSettings.hanuraiEnable = false;
            appSettings.hypaV3 = false;
        } else if (value === "hanuraiMemory") {
            appSettings.supaModelType = "none";
            appSettings.memoryAlgorithmType = "hanuraiMemory";
            appSettings.hypav2 = false;
            appSettings.hanuraiEnable = true;
            appSettings.hypaV3 = false;
        } else if (value === "hypaV2") {
            appSettings.supaModelType = "distilbart";
            appSettings.memoryAlgorithmType = "hypaMemoryV2";
            appSettings.hypav2 = true;
            appSettings.hanuraiEnable = false;
            appSettings.hypaV3 = false;
        } else if (value === "hypaV3") {
            appSettings.memoryAlgorithmType = "hypaMemoryV3";
            appSettings.supaModelType = "none";
            appSettings.hanuraiEnable = false;
            appSettings.hypav2 = false;
            appSettings.hypaV3 = true;
        } else {
            appSettings.supaModelType = "none";
            appSettings.memoryAlgorithmType = "none";
            appSettings.hypav2 = false;
            appSettings.hanuraiEnable = false;
            appSettings.hypaV3 = false;
        }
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
        const maxLoreToken = charFields?.loreSettings?.tokenBudget ?? appSettings.loreBookToken;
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

    {#if appSettings.hanuraiEnable}
        <span class="mb-2 text-textcolor2 text-sm text-wrap wrap-break-word max-w-full">{m.hanuraiDesc()}</span>
        <span>Chunk Size</span>
        <NumberInput size="sm" marginBottom bind:value={appSettings.hanuraiTokens} min={100} />
        <div class="flex mb-4">
            <Check bind:check={appSettings.hanuraiSplit} name="Text Spliting"/>
        </div>
    {:else if appSettings.hypav2}
        <span class="mb-2 text-textcolor2 text-sm text-wrap wrap-break-word max-w-full">{m.hypaV2Desc()}</span>
        <span class="text-textcolor mt-4">{m.SuperMemory()} {m.model()}</span>
        <SelectInput className="mt-2 mb-2" bind:value={appSettings.supaModelType}>
            <OptionInput value="distilbart">distilbart-cnn-6-6 (Free/Local)</OptionInput>
            <OptionInput value="instruct35">OpenAI 3.5 Turbo Instruct</OptionInput>
            <OptionInput value="subModel">{m.submodel()}</OptionInput>
        </SelectInput>
        {#if appSettings.supaModelType === 'davinci' || appSettings.supaModelType === 'curie' || appSettings.supaModelType === 'instruct35'}
        <span class="text-textcolor">{m.SuperMemory()} OpenAI Key</span>
        <TextInput size="sm" marginBottom bind:value={appSettings.supaMemoryKey}/>
        {/if}
        <span class="text-textcolor">{m.summarizationPrompt()} <Help key="summarizationPrompt" /></span>
        <TextAreaInput size="sm" bind:value={appSettings.supaMemoryPrompt} placeholder="Leave it blank to use default"/>
        <span class="text-textcolor">{m.hypaChunkSize()}</span>
        <NumberInput size="sm" marginBottom bind:value={appSettings.hypaChunkSize} min={100} />
        <span class="text-textcolor">{m.hypaAllocatedTokens()}</span>
        <NumberInput size="sm" marginBottom bind:value={appSettings.hypaAllocatedTokens} min={100} />
    {:else if appSettings.hypaV3}
        <span class="max-w-full mb-6 text-sm text-wrap wrap-break-word text-textcolor2">{m.hypaV3Settings_descriptionLabel()}</span>
        <span class="text-textcolor">Preset</span>
        <select class="risu-select border border-darkborderc focus:border-borderc rounded-md shadow-xs text-textcolor bg-transparent focus:ring-borderc focus:ring-2 focus:outline-hidden transition-colors duration-200 text-md px-4 py-2 mb-1"
            bind:value={appSettings.hypaV3PresetId}
        >
            {#each appSettings.hypaV3Presets as preset, i (i)}
                <option class="bg-darkbg appearance-none" value={i}>{preset.name}</option>
            {/each}
        </select>

        <div class="flex items-center mb-8">
            <button class="mr-2 text-textcolor2 hover:text-green-500 cursor-pointer" onclick={() => {
                const newPreset = createHypaV3Preset()
                const presets = appSettings.hypaV3Presets

                presets.push(newPreset)
                appSettings.hypaV3Presets = presets
                appSettings.hypaV3PresetId = appSettings.hypaV3Presets.length - 1
            }}>
                <PlusIcon size={24}/>
            </button>

            <button class="mr-2 text-textcolor2 hover:text-green-500 cursor-pointer" onclick={async () => {
                const presets = appSettings.hypaV3Presets

                if(presets.length === 0){
                    void alertError("There must be least one preset.")
                    return
                }

                const id = appSettings.hypaV3PresetId
                const preset = presets[id]
                const newName = await alertInput(`Enter new name for ${preset.name}`, [], preset.name)

                if (!newName || newName.trim().length === 0) return

                preset.name = newName
                appSettings.hypaV3Presets = presets
            }}>
                <PencilIcon size={24}/>
            </button>

            <button class="mr-2 text-textcolor2 hover:text-green-500 cursor-pointer" onclick={async () => {
                const presets = appSettings.hypaV3Presets

                if(presets.length <= 1){
                    void alertError("There must be least one preset.")
                    return
                }

                const id = appSettings.hypaV3PresetId
                const preset = presets[id]
                const confirmed = await alertConfirm(`${m.removeConfirm()}${preset.name}`)

                if (!confirmed) return

                appSettings.hypaV3PresetId = 0
                presets.splice(id, 1)
                appSettings.hypaV3Presets = presets
            }}>
                <TrashIcon size={24}/>
            </button>

            <div class="ml-2 mr-4 w-px h-full bg-darkborderc"></div>

            <button class="mr-2 text-textcolor2 hover:text-green-500 cursor-pointer" onclick={async() => {
                try {
                    const presets = appSettings.hypaV3Presets

                    if(presets.length === 0){
                        void alertError("There must be least one preset.")
                        return
                    }

                    const id = appSettings.hypaV3PresetId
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
                    const presets = appSettings.hypaV3Presets

                    presets.push(newPreset)
                    appSettings.hypaV3Presets = presets
                    appSettings.hypaV3PresetId = appSettings.hypaV3Presets.length - 1

                    alertNormal(m.successImport())
                } catch (error) {
                    void alertError(`${error}`)
                }
            }}>
                <HardDriveUploadIcon size={24}/>
            </button>
        </div>

        {#if appSettings.hypaV3Presets.at(appSettings.hypaV3PresetId)}
            {@const settings = appSettings.hypaV3Presets[appSettings.hypaV3PresetId].settings}

            <span class="text-textcolor">{m.summarizationPrompt()} <Help key="summarizationPrompt"/></span>
            <div class="mb-4">
                <TextAreaInput size="sm" placeholder={m.hypaV3Settings_supaMemoryPromptPlaceHolder()} bind:value={settings.summarizationPrompt} />
            </div>
            <span class="text-textcolor">{m.reSummarizationPrompt()} <Help key="reSummarizationPrompt"/></span>
            <div class="mb-4">
                <TextAreaInput size="sm" placeholder={m.hypaV3Settings_supaMemoryPromptPlaceHolder()} bind:value={settings.reSummarizationPrompt} />
            </div>
            {#await getMaxMemoryRatio() then maxMemoryRatio}
            <span class="text-textcolor">{m.hypaV3Settings_maxMemoryTokensRatioLabel()}</span>
            <NumberInput marginBottom disabled size="sm" value={maxMemoryRatio} />
            {:catch}
            <span class="mb-4 text-red-400">{m.hypaV3Settings_maxMemoryTokensRatioError()}</span>
            {/await}
            <span class="text-textcolor">{m.hypaV3Settings_memoryTokensRatioLabel()} <Help key="hypaV3MemoryTokensRatio"/></span>
            <SliderInput marginBottom min={0} max={1} step={0.01} fixed={2} bind:value={settings.memoryTokensRatio} />
            <span class="text-textcolor">{m.hypaV3Settings_extraSummarizationRatioLabel()} <Help key="hypaV3ExtraSummarizationRatio"/></span>
            <SliderInput marginBottom min={0} max={1 - settings.memoryTokensRatio} step={0.01} fixed={2} bind:value={settings.extraSummarizationRatio} />
            <span class="text-textcolor">{m.hypaV3Settings_maxChatsPerSummaryLabel()} <Help key="hypaV3MaxChatsPerSummary"/></span>
            <NumberInput marginBottom size="sm" min={1} bind:value={settings.maxChatsPerSummary} />
            <span class="text-textcolor">{m.hypaV3Settings_queryChatCountLabel()} <Help key="hypaV3QueryChatCount"/></span>
            <NumberInput marginBottom size="sm" min={1} max={20} bind:value={settings.queryChatCount} />
            <span class="text-textcolor">{m.hypaV3Settings_summaryChunkSeparatorLabel()} <Help key="hypaV3SummaryChunkSeparator"/></span>
            <TextInput marginBottom size="sm" bind:value={settings.summaryChunkSeparator} />
            <span class="text-textcolor">{m.hypaV3Settings_recentMemoryRatioLabel()} <Help key="hypaV3RecentMemoryRatio"/></span>
            <SliderInput marginBottom min={0} max={1} step={0.01} fixed={2} bind:value={settings.recentMemoryRatio} />
            <span class="text-textcolor">{m.hypaV3Settings_similarMemoryRatioLabel()} <Help key="hypaV3SimilarMemoryRatio"/></span>
            <SliderInput marginBottom min={0} max={1} step={0.01} fixed={2} bind:value={settings.similarMemoryRatio} />
            <span class="text-textcolor">{m.hypaV3Settings_randomMemoryRatioLabel()} <Help key="hypaV3RandomMemoryRatio"/></span>
            <NumberInput marginBottom disabled size="sm" value={parseFloat((1 - settings.recentMemoryRatio - settings.similarMemoryRatio).toFixed(2))} />
            <div class="mb-2 flex items-center">
                <Check name={m.hypaV3Settings_preserveOrphanedMemoryLabel()} bind:check={settings.preserveOrphanedMemory} />
                <Help key="hypaV3PreserveOrphanedMemory"/>
            </div>
            <div class="mb-2 flex items-center">
                <Check name={m.hypaV3Settings_applyRegexScriptWhenRerollingLabel()} bind:check={settings.processRegexScript} />
                <Help key="hypaV3ProcessRegexScript"/>
            </div>
            <div class="mb-2 flex items-center">
                <Check name={m.hypaV3Settings_doNotSummarizeUserMessageLabel()} bind:check={settings.doNotSummarizeUserMessage} />
                <Help key="hypaV3DoNotSummarizeUserMessage"/>
            </div>
            <Accordion name="Advanced Settings" styled>
                <div class="mb-2 flex items-center">
                    <Check name="Use Experimental Implementation" bind:check={settings.useExperimentalImpl} />
                    <Help key="hypaV3UseExperimentalImpl"/>
                </div>
                <div class="mb-2 flex items-center">
                    <Check name="Always Toggle On" bind:check={settings.alwaysToggleOn} />
                    <Help key="hypaV3AlwaysToggleOn"/>
                </div>
                {#if settings.useExperimentalImpl}
                    <span class="text-textcolor">Summarization Requests Per Minute <Help key="hypaV3SummarizationRequestsPerMinute"/></span>
                    <NumberInput marginBottom size="sm" min={1} bind:value={settings.summarizationRequestsPerMinute} />
                    <span class="text-textcolor">Summarization Max Concurrent <Help key="hypaV3SummarizationMaxConcurrent"/></span>
                    <NumberInput marginBottom size="sm" min={1} max={10} bind:value={settings.summarizationMaxConcurrent} />
                    <span class="text-textcolor">Embedding Requests Per Minute <Help key="hypaV3EmbeddingRequestsPerMinute"/></span>
                    <NumberInput marginBottom size="sm" min={1} bind:value={settings.embeddingRequestsPerMinute} />
                    <span class="text-textcolor">Embedding Max Concurrent <Help key="hypaV3EmbeddingMaxConcurrent"/></span>
                    <NumberInput marginBottom size="sm" min={1} max={10} bind:value={settings.embeddingMaxConcurrent} />
                {:else}
                    <div class="mb-2 flex items-center">
                        <Check name={m.hypaV3Settings_enableSimilarityCorrectionLabel()} bind:check={settings.enableSimilarityCorrection} />
                        <Help key="hypaV3EnableSimilarityCorrection"/>
                    </div>
                {/if}
            </Accordion>
        {/if}

        <div class="mb-8"></div>
    {:else if appSettings.supaModelType !== 'none'}
        <span class="mb-2 text-textcolor2 text-sm text-wrap wrap-break-word max-w-full">{m.supaDesc()}</span>
        <span class="text-textcolor mt-4">{m.SuperMemory()} {m.model()}</span>
        <SelectInput className="mt-2 mb-2" bind:value={appSettings.supaModelType}>
            <OptionInput value="distilbart" >distilbart-cnn-6-6 (Free/Local)</OptionInput>
            <OptionInput value="instruct35" >OpenAI 3.5 Turbo Instruct</OptionInput>
            <OptionInput value="subModel" >{m.submodel()}</OptionInput>
        </SelectInput>
        <span class="text-textcolor">{m.maxSupaChunkSize()}</span>
        <NumberInput size="sm" marginBottom bind:value={appSettings.maxSupaChunkSize} min={100} />
        {#if appSettings.supaModelType === 'davinci' || appSettings.supaModelType === 'curie' || appSettings.supaModelType === 'instruct35'}
            <span class="text-textcolor">{m.SuperMemory()} OpenAI Key</span>
            <TextInput size="sm" marginBottom bind:value={appSettings.supaMemoryKey}/>
        {/if}
        {#if appSettings.supaModelType !== 'none'}
            <span class="text-textcolor">{m.SuperMemory()} Prompt</span>
            <TextInput size="sm" marginBottom bind:value={appSettings.supaMemoryPrompt} placeholder="Leave it blank to use default"/>
        {/if}
        <div class="flex mb-4">
            <Check bind:check={appSettings.hypaMemory} name={m.enable() + ' ' + m.HypaMemory()}/>
        </div>
    {/if}

    <span class="text-textcolor">{m.embedding()} <Help key="embedding"/></span>
    <SelectInput className="mb-4" bind:value={appSettings.hypaModel}>
        <OptionInput value="openai3small">OpenAI text-embedding-3-small</OptionInput>
        <OptionInput value="openai3large">OpenAI text-embedding-3-large</OptionInput>
        <OptionInput value="ada">OpenAI Ada</OptionInput>
        <OptionInput value="voyageContext3">Voyage Context 3</OptionInput>
        <OptionInput value="voyageContext4">Voyage Context 4</OptionInput>
        <OptionInput value="custom">Custom (OpenAI-compatible)</OptionInput>
    </SelectInput>

    {#if appSettings.hypaModel === 'openai3small' || appSettings.hypaModel === 'openai3large' || appSettings.hypaModel === 'ada'}
        <span class="text-textcolor">OpenAI API Key</span>
        <TextInput size="sm" marginBottom bind:value={appSettings.supaMemoryKey}/>
    {/if}

    {#if appSettings.hypaModel === 'custom'}
        <span class="text-textcolor">URL</span>
        <TextInput size="sm" marginBottom bind:value={appSettings.hypaCustomSettings.url}/>
        <span class="text-textcolor">Key/Password</span>
        <TextInput size="sm" marginBottom bind:value={appSettings.hypaCustomSettings.key}/>
        <span class="text-textcolor">Request Model</span>
        <TextInput size="sm" marginBottom bind:value={appSettings.hypaCustomSettings.model}/>
    {/if}

    {#if appSettings.hypaModel === 'voyageContext3' || appSettings.hypaModel === 'voyageContext4'}
        <span class="text-textcolor">Voyage API Key</span>
        <TextInput size="sm" marginBottom hideText={appSettings.hideApiKey} bind:value={appSettings.voyageApiKey}/>
    {/if}

</Accordion>
