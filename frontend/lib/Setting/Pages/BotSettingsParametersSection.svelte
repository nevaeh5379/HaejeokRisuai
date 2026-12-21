<script lang="ts">
    import Check from "src/lib/UI/GUI/CheckInput.svelte";
    import * as m from "src/paraglide/messages";
    import { LLMFormat, type LLMModel } from "src/ts/model/modellist";
    import { PlusIcon, TrashIcon } from "@lucide/svelte";
    import SliderInput from "src/lib/UI/GUI/SliderInput.svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import SettingRenderer from "../SettingRenderer.svelte";
    import { allBasicParameterItems } from "src/ts/setting/botSettingsParamsData";
    import OobaSettings from "./OobaSettings.svelte";
    import OpenrouterSettings from "./OpenrouterSettings.svelte";
    import SeparateParametersSection from "./SeparateParametersSection.svelte";
    import ChatFormatSettings from "./ChatFormatSettings.svelte";
    import type { BotPresetSettings, BotSettings } from "./BotSettingsHelpers";

    const separatorPlaceholder = "\\n";

    interface Props {
        appSettings: BotSettings;
        activePreset: BotPresetSettings;
        modelInfo: LLMModel;
        subModelInfo: LLMModel;
    }

    let { appSettings = $bindable(), activePreset = $bindable(), modelInfo, subModelInfo }: Props = $props();

    /**
     * Toggles the local stop string list between enabled and disabled.
     * 로컬 정지 문자열 목록을 활성화와 비활성화 사이에서 전환합니다.
     */
    function toggleLocalStopStrings(): void {
        if (activePreset.localStopStrings === undefined) {
            activePreset.localStopStrings = [];
        } else {
            activePreset.localStopStrings = undefined;
        }
    }

    /**
     * Adds an empty entry to the local stop string list.
     * 로컬 정지 문자열 목록에 빈 항목을 추가합니다.
     */
    function addLocalStopString(): void {
        const localStopStrings = activePreset.localStopStrings;
        if (localStopStrings === undefined) return;
        localStopStrings.push('');
        activePreset.localStopStrings = localStopStrings;
    }

    /**
     * Removes the local stop string entry at the given index.
     * 주어진 인덱스의 로컬 정지 문자열 항목을 제거합니다.
     *
     * @param index - Index of the entry to remove. 제거할 항목의 인덱스입니다.
     */
    function removeLocalStopString(index: number): void {
        const localStopStrings = activePreset.localStopStrings;
        if (localStopStrings === undefined) return;
        localStopStrings.splice(index, 1);
        activePreset.localStopStrings = localStopStrings;
    }
</script>

<!-- Data-driven basic parameters -->
<SettingRenderer items={allBasicParameterItems} {modelInfo} {subModelInfo} />
{#if activePreset.aiModel === 'textgen_webui' || activePreset.aiModel === 'mancer' || activePreset.aiModel.startsWith('local_') || activePreset.aiModel.startsWith('hf:::')}
    <span class="text-textcolor">Repetition Penalty</span>
    <SliderInput min={1} max={1.5} step={0.01} fixed={2} marginBottom bind:value={activePreset.ooba.repetition_penalty}/>
    <span class="text-textcolor">Length Penalty</span>
    <SliderInput min={-5} max={5} step={0.05} marginBottom fixed={2} bind:value={activePreset.ooba.length_penalty}/>
    <span class="text-textcolor">Top K</span>
    <SliderInput min={0} max={100} step={1} marginBottom bind:value={activePreset.ooba.top_k} />
    <span class="text-textcolor">Top P</span>
    <SliderInput min={0} max={1} step={0.01} marginBottom fixed={2} bind:value={activePreset.ooba.top_p}/>
    <span class="text-textcolor">Typical P</span>
    <SliderInput min={0} max={1} step={0.01} marginBottom fixed={2} bind:value={activePreset.ooba.typical_p}/>
    <span class="text-textcolor">Top A</span>
    <SliderInput min={0} max={1} step={0.01} marginBottom fixed={2} bind:value={activePreset.ooba.top_a}/>
    <span class="text-textcolor">No Repeat n-gram Size</span>
    <SliderInput min={0} max={20} step={1} marginBottom bind:value={activePreset.ooba.no_repeat_ngram_size}/>
    <div class="flex items-center mt-4">
        <Check bind:check={activePreset.ooba.do_sample} name="Do Sample"/>
    </div>
    <div class="flex items-center mt-4">
        <Check bind:check={activePreset.ooba.add_bos_token} name="Add BOS Token"/>
    </div>
    <div class="flex items-center mt-4">
        <Check bind:check={activePreset.ooba.ban_eos_token} name="Ban EOS Token"/>
    </div>
    <div class="flex items-center mt-4">
        <Check bind:check={activePreset.ooba.skip_special_tokens} name="Skip Special Tokens"/>
    </div>
    <div class="flex items-center mt-4">
        <Check check={Boolean(activePreset.localStopStrings)} name={m.customStopWords()} onChange={toggleLocalStopStrings} />
    </div>
    {#if activePreset.localStopStrings}
        <div class="flex flex-col p-2 rounded-sm border border-selected mt-2 gap-1">
            <div class="p-2">
                <button class="font-medium flex justify-center items-center h-full cursor-pointer hover:text-green-500 w-full" onclick={addLocalStopString}><PlusIcon /></button>
            </div>
            {#each activePreset.localStopStrings as stopString, i (i)}
                <div class="flex w-full">
                    <div class="grow" data-stop-string={stopString}>
                        <TextInput marginBottom bind:value={activePreset.localStopStrings[i]} fullwidth fullh/>
                    </div>
                    <div>
                        <button class="font-medium flex justify-center items-center h-full cursor-pointer hover:text-green-500 w-full" onclick={() => removeLocalStopString(i)}><TrashIcon /></button>
                    </div>
                </div>
            {/each}
        </div>
    {/if}
    <div class="flex flex-col p-3 rounded-md border-selected border mt-4">
        <ChatFormatSettings />
    </div>
    <Check bind:check={activePreset.ooba.formating.useName} name={m.useNamePrefix()}/>

{:else if modelInfo.format === LLMFormat.NovelAI}
    <div class="flex flex-col p-3 bg-darkbg mt-4">
        <span class="text-textcolor">Starter</span>
        <TextInput bind:value={activePreset.NAISettings.starter} placeholder="⁂" />
        <span class="text-textcolor">Seperator</span>
        <TextInput bind:value={activePreset.NAISettings.seperator} placeholder={separatorPlaceholder}/>
    </div>
    <span class="text-textcolor">Top P</span>
    <SliderInput min={0} max={1} step={0.01} marginBottom fixed={2} bind:value={activePreset.NAISettings.topP}/>
    <span class="text-textcolor">Top K</span>
    <SliderInput min={0} max={100} step={1} marginBottom fixed={2} bind:value={activePreset.NAISettings.topK}/>
    <span class="text-textcolor">Top A</span>
    <SliderInput min={0} max={1} step={0.01} marginBottom fixed={2} bind:value={activePreset.NAISettings.topA}/>
    <span class="text-textcolor">Tailfree Sampling</span>
    <SliderInput min={0} max={1} step={0.001} marginBottom fixed={3} bind:value={activePreset.NAISettings.tailFreeSampling}/>
    <span class="text-textcolor">Typical P</span>
    <SliderInput min={0} max={1} step={0.01} marginBottom fixed={2} bind:value={activePreset.NAISettings.typicalp}/>
    <span class="text-textcolor">Repetition Penalty</span>
    <SliderInput min={0} max={3} step={0.01} marginBottom fixed={2} bind:value={activePreset.NAISettings.repetitionPenalty}/>
    <span class="text-textcolor">Repetition Penalty Range</span>
    <SliderInput min={0} max={8192} step={1} marginBottom fixed={0} bind:value={activePreset.NAISettings.repetitionPenaltyRange}/>
    <span class="text-textcolor">Repetition Penalty Slope</span>
    <SliderInput min={0} max={10} step={0.01} marginBottom fixed={2} bind:value={activePreset.NAISettings.repetitionPenaltySlope}/>
    <span class="text-textcolor">Frequency Penalty</span>
    <SliderInput min={-2} max={2} step={0.01} marginBottom fixed={2} bind:value={activePreset.NAISettings.frequencyPenalty}/>
    <span class="text-textcolor">Presence Penalty</span>
    <SliderInput min={-2} max={2} step={0.01} marginBottom fixed={2} bind:value={activePreset.NAISettings.presencePenalty}/>
    <span class="text-textcolor">Mirostat LR</span>
    <SliderInput min={0} max={1} step={0.01} marginBottom fixed={2} bind:value={activePreset.NAISettings.mirostat_lr}/>
    <span class="text-textcolor">Mirostat Tau</span>
    <SliderInput min={0} max={6} step={0.01} marginBottom fixed={2} bind:value={activePreset.NAISettings.mirostat_tau}/>
    <span class="text-textcolor">Cfg Scale</span>
    <SliderInput min={1} max={3} step={0.01} marginBottom fixed={2} bind:value={activePreset.NAISettings.cfg_scale}/>

{:else if modelInfo.format === LLMFormat.NovelList}
    <span class="text-textcolor">Top P</span>
    <SliderInput min={0} max={2} step={0.01} marginBottom fixed={2} bind:value={activePreset.ainconfig.top_p}/>
    <span class="text-textcolor">Reputation Penalty</span>
    <SliderInput min={0} max={2} step={0.01} marginBottom fixed={2} bind:value={activePreset.ainconfig.rep_pen}/>
    <span class="text-textcolor">Reputation Penalty Range</span>
    <SliderInput min={0} max={2048} step={1} marginBottom fixed={2} bind:value={activePreset.ainconfig.rep_pen_range}/>
    <span class="text-textcolor">Reputation Penalty Slope</span>
    <SliderInput min={0} max={10} step={0.1} marginBottom fixed={2} bind:value={activePreset.ainconfig.rep_pen_slope}/>
    <span class="text-textcolor">Top K</span>
    <SliderInput min={1} max={500} step={1} marginBottom fixed={2} bind:value={activePreset.ainconfig.top_k}/>
    <span class="text-textcolor">Top A</span>
    <SliderInput min={0} max={1} step={0.01} marginBottom fixed={2} bind:value={activePreset.ainconfig.top_a}/>
    <span class="text-textcolor">Typical P</span>
    <SliderInput min={0} max={1} step={0.01} marginBottom fixed={2} bind:value={activePreset.ainconfig.typical_p}/>
{:else}
    <!-- Standard parameters now handled by SettingRenderer above -->
{/if}

{#if (appSettings.reverseProxyOobaMode && activePreset.aiModel === 'reverse_proxy') || (activePreset.aiModel === 'ooba')}
    <OobaSettings instructionMode={activePreset.aiModel === 'ooba'} />
{/if}

{#if activePreset.aiModel.startsWith('openrouter')}
    <OpenrouterSettings />
{/if}

<!-- Separate Parameters - handled by custom component -->
<SeparateParametersSection />
