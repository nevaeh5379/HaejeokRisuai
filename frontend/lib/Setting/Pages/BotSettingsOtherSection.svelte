<script lang="ts">
    import Check from "src/lib/UI/GUI/CheckInput.svelte";
    import * as m from "src/paraglide/messages";
    import { downloadFile } from "src/ts/core/globalApi.svelte";
    import { selectSingleFile } from "src/ts/util/util";
    import { getMimeType } from "src/ts/media";
    import { LLMFlags } from "src/ts/model/modellist";
    import { openPresetList } from "src/ts/core/stores.svelte";
    import type { PresetUpdate } from "@risuai/protocol/domain/preset.ts";
    import { PlusIcon, TrashIcon, DownloadIcon, HardDriveUploadIcon, UploadIcon } from "@lucide/svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import NumberInput from "src/lib/UI/GUI/NumberInput.svelte";
    import TextAreaInput from "src/lib/UI/GUI/TextAreaInput.svelte";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import Accordion from "src/lib/UI/Accordion.svelte";
    import PromptSettings from "./PromptSettings.svelte";
    import RegexList from "src/lib/SideBars/Scripts/RegexList.svelte";
    import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
    import { parseBiasImport, type BotPresetSettings } from "./BotSettingsHelpers";

    interface PresetMeta {
        activeId: string;
        activeImage: string;
        activeName: string;
    }

    interface Props {
        additionalParams: SettingFields["additionalParams"];
        activePreset: BotPresetSettings;
        isLegacy?: boolean;
        presetMeta: PresetMeta | null;
        updateActivePreset: (patch: PresetUpdate, targetPresetId: string) => Promise<void>;
        onIconSaved: (data: string, targetPresetId: string) => void;
    }

    let { additionalParams = $bindable(), activePreset = $bindable(), isLegacy = false, presetMeta, updateActivePreset, onIconSaved }: Props = $props();

    /**
     * Adds an empty bias entry to the active preset.
     * 활성 프리셋에 빈 편향 항목을 추가함.
     */
    function addBias(): void {
        const bias = activePreset.bias;
        bias.push(['', 0]);
        activePreset.bias = bias;
    }

    /**
     * Removes the bias entry at the given index.
     * 주어진 인덱스의 편향 항목을 제거함.
     *
     * @param index - Index of the entry to remove. 제거할 항목의 인덱스.
     */
    function removeBias(index: number): void {
        const bias = activePreset.bias;
        bias.splice(index, 1);
        activePreset.bias = bias;
    }

    /**
     * Downloads the current bias list as a JSON file.
     * 현재 편향 목록을 JSON 파일로 다운로드함.
     */
    function downloadBias(): void {
        const data = JSON.stringify(activePreset.bias, null, 2);
        void downloadFile('bias.json', data);
    }

    /**
     * Imports a bias list from a JSON file selected by the user.
     * 사용자가 선택한 JSON 파일에서 편향 목록을 가져옵니다.
     */
    async function importBias(): Promise<void> {
        const sel = await selectSingleFile(['json']);
        if (!sel) return;
        const utf8 = new TextDecoder().decode(sel.data);
        const parsed = parseBiasImport(utf8);
        if (parsed !== null) {
            activePreset.bias = parsed;
        }
    }

    /**
     * Adds an empty additional parameter entry to the app settings.
     * 앱 설정에 빈 추가 매개변수 항목을 추가함.
     */
    function addAdditionalParam(): void {
        additionalParams.push(['', '']);
    }

    /**
     * Removes the additional parameter entry at the given index.
     * 주어진 인덱스의 추가 매개변수 항목을 제거함.
     *
     * @param index - Index of the entry to remove. 제거할 항목의 인덱스.
     */
    function removeAdditionalParam(index: number): void {
        additionalParams.splice(index, 1);
    }

    /**
     * Enables the prompt template by initializing it to an empty list.
     * 빈 목록으로 초기화하여 프롬프트 템플릿을 활성화함.
     */
    function enablePromptTemplate(): void {
        activePreset.promptTemplate = [];
    }

    /**
     * Toggles a custom model flag on the active preset.
     * 활성 프리셋의 사용자 정의 모델 플래그를 전환함.
     *
     * @param flag - Custom flag to toggle. 전환할 사용자 정의 플래그.
     */
    function toggleCustomFlag(flag: LLMFlags): void {
        if (activePreset.customFlags.includes(flag)) {
            activePreset.customFlags = activePreset.customFlags.filter((candidate: LLMFlags) => candidate !== flag);
        } else {
            activePreset.customFlags.push(flag);
        }
    }

    /**
     * Toggles the search model tool on the active preset.
     * 활성 프리셋의 검색 모델 도구를 전환함.
     */
    function toggleSearchTool(): void {
        if (activePreset.modelTools.includes('search')) {
            activePreset.modelTools = activePreset.modelTools.filter((tool: string) => tool !== 'search');
        } else {
            activePreset.modelTools.push('search');
        }
    }

    /**
     * Uploads a preset icon, resizing it to 48 by 48 before persisting it.
     * 프리셋 아이콘을 업로드하며, 저장 전에 48x48로 크기를 조정함.
     *
     * @param targetPresetId - Target preset ID to persist the resized icon to. 크기가 조정된 아이콘을 저장할 대상 프리셋 ID.
     */
    async function uploadPresetIcon(targetPresetId: string): Promise<void> {
        const sel = await selectSingleFile(['png', 'jpg', 'jpeg', 'webp']);
        if (!sel) return;
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const img = new Image();
        const bytes = new Uint8Array(sel.data);
        const blob = new Blob([bytes], {type: getMimeType(sel.name)});
        const objectUrl = URL.createObjectURL(blob);
        img.src = objectUrl;
        try {
            await img.decode();
            canvas.width = 48;
            canvas.height = 48;
            ctx.drawImage(img, 0, 0, 48, 48);
            const data = canvas.toDataURL('image/jpeg', 0.7);
            await updateActivePreset({ image: data }, targetPresetId);
            onIconSaved(data, targetPresetId);
        } finally {
            img.src = '';
            URL.revokeObjectURL(objectUrl);
        }
    }
</script>

<Accordion styled name="Bias " help="bias">
    <table class="contain w-full max-w-full tabler">
        <tbody>
        <tr>
            <th class="font-medium">Bias</th>
            <th class="font-medium">{m.value()}</th>
            <th>
                <button class="font-medium cursor-pointer hover:text-green-500 w-full flex justify-center items-center" onclick={addBias}><PlusIcon /></button>
            </th>
        </tr>
        {#if activePreset.bias.length === 0}
            <tr>
                <td colspan="3" class="text-textcolor2">{m.noBias()}</td>
            </tr>
        {/if}
        {#each activePreset.bias as entry, i (i)}
            <tr>
                <td class="font-medium truncate">
                    <TextInput bind:value={entry[0]} size="lg" fullwidth/>
                </td>
                <td class="font-medium truncate">
                    <NumberInput bind:value={entry[1]} max={100} min={-101} size="lg" fullwidth/>
                </td>
                <td>
                    <button class="font-medium flex justify-center items-center h-full cursor-pointer hover:text-green-500 w-full" onclick={() => removeBias(i)}><TrashIcon /></button>
                </td>
            </tr>
        {/each}
        </tbody>
    </table>
    <div class="text-textcolor2 mt-2 flex items-center gap-2">
        <button class="font-medium cursor-pointer hover:text-textcolor gap-2" onclick={downloadBias}><DownloadIcon /></button>
        <button class="font-medium cursor-pointer hover:text-textcolor" onclick={importBias}><HardDriveUploadIcon /></button>
    </div>
</Accordion>

<Accordion styled name={`${m.additionalParams()} `} help="additionalParams">
    <table class="contain w-full max-w-full tabler">
        <tbody>
        <tr>
            <th class="font-medium">{m.key()}</th>
            <th class="font-medium">{m.value()}</th>
            <th>
                <button class="font-medium cursor-pointer hover:text-green-500 w-full flex justify-center items-center" onclick={addAdditionalParam}><PlusIcon /></button>
            </th>
        </tr>
        {#if additionalParams.length === 0}
            <tr class="text-textcolor2">
                <td colspan="3">{m.noData()}</td>
            </tr>
        {/if}
        {#each additionalParams as entry, i (i)}
            <tr>
                <td class="font-medium truncate">
                    <TextInput bind:value={entry[0]} size="lg" fullwidth/>
                </td>
                <td class="font-medium truncate">
                    <TextInput bind:value={entry[1]} size="lg" fullwidth/>
                </td>
                <td>
                    <button class="font-medium flex justify-center items-center h-full cursor-pointer hover:text-green-500 w-full" onclick={() => removeAdditionalParam(i)}><TrashIcon /></button>
                </td>
            </tr>
        {/each}
        </tbody>
    </table>
</Accordion>

<Accordion styled name={m.promptTemplate()}>
    {#if activePreset.promptTemplate}
        {#if !isLegacy}
            <PromptSettings mode='inline' subMenu={1} />
        {/if}
    {:else}
        <Check check={false} name={m.usePromptTemplate()} onChange={enablePromptTemplate}/>
    {/if}
</Accordion>

{#snippet CustomFlagButton(name: string, flag: LLMFlags)}
    <Button className="mt-2" onclick={() => toggleCustomFlag(flag)} styled={activePreset.customFlags.includes(flag) ? 'primary' : 'outlined'}>
        {name}
    </Button>
{/snippet}

<Accordion styled name={m.customFlags()}>
    <Check bind:check={activePreset.enableCustomFlags} name={m.enableCustomFlags()}/>

    {#if activePreset.enableCustomFlags}
        {@render CustomFlagButton('hasImageInput', LLMFlags.hasImageInput)}
        {@render CustomFlagButton('hasImageOutput', LLMFlags.hasImageOutput)}
        {@render CustomFlagButton('hasAudioInput', LLMFlags.hasAudioInput)}
        {@render CustomFlagButton('hasAudioOutput', LLMFlags.hasAudioOutput)}
        {@render CustomFlagButton('hasPrefill', LLMFlags.hasPrefill)}
        {@render CustomFlagButton('hasCache', LLMFlags.hasCache)}
        {@render CustomFlagButton('hasFullSystemPrompt', LLMFlags.hasFullSystemPrompt)}
        {@render CustomFlagButton('hasFirstSystemPrompt', LLMFlags.hasFirstSystemPrompt)}
        {@render CustomFlagButton('hasStreaming', LLMFlags.hasStreaming)}
        {@render CustomFlagButton('requiresAlternateRole', LLMFlags.requiresAlternateRole)}
        {@render CustomFlagButton('mustStartWithUserInput', LLMFlags.mustStartWithUserInput)}
        {@render CustomFlagButton('hasVideoInput', LLMFlags.hasVideoInput)}
        {@render CustomFlagButton('OAICompletionTokens', LLMFlags.OAICompletionTokens)}
        {@render CustomFlagButton('DeveloperRole', LLMFlags.DeveloperRole)}
        {@render CustomFlagButton('geminiThinking', LLMFlags.geminiThinking)}
        {@render CustomFlagButton('geminiBlockOff', LLMFlags.geminiBlockOff)}
        {@render CustomFlagButton('deepSeekPrefix', LLMFlags.deepSeekPrefix)}
        {@render CustomFlagButton('deepSeekThinkingInput', LLMFlags.deepSeekThinkingInput)}
        {@render CustomFlagButton('deepSeekThinkingOutput', LLMFlags.deepSeekThinkingOutput)}
        {@render CustomFlagButton('noCivilIntegrity', LLMFlags.noCivilIntegrity)}
        {@render CustomFlagButton('claudeThinking', LLMFlags.claudeThinking)}
        {@render CustomFlagButton('claudeAdaptiveThinking', LLMFlags.claudeAdaptiveThinking)}
        {@render CustomFlagButton('claudeXHighEffort', LLMFlags.claudeXHighEffort)}
        {@render CustomFlagButton('deepSeekThinkingToggle', LLMFlags.deepSeekThinkingToggle)}
        {@render CustomFlagButton('geminiThinkingLevel', LLMFlags.geminiThinkingLevel)}
    {/if}
</Accordion>

<Accordion styled name={m.moduleIntergration()} help="moduleIntergration">
    <TextAreaInput bind:value={activePreset.moduleIntergration} fullwidth height="32" autocomplete="off"/>
</Accordion>

<Accordion styled name={m.tools()}>
    <Check name={m.search()} check={activePreset.modelTools.includes('search')} onChange={toggleSearchTool} />
</Accordion>

<Accordion styled name={m.regexScript()}>
    <RegexList bind:value={activePreset.regex} buttons />
</Accordion>

{#if presetMeta}
<Accordion styled name={m.icon()}>
    <div class="p-2 rounded-md border border-darkborderc flex flex-col items-center gap-2">
        <span>
            {m.preview()}
        </span>
        <div class="flex items-center justify-center gap-2">
            {#if presetMeta.activeImage}
                <img src={presetMeta.activeImage} alt="icon" class="w-6 h-6 rounded-md" decoding="async"/>
                <span class="text-textcolor2">{presetMeta.activeName}</span>
            {:else}
                <span class="text-textcolor2">{m.noImages()}</span>
            {/if}
        </div>
    </div>
    <button class="mt-2 text-textcolor2 hover:text-textcolor focus-within:text-textcolor" onclick={() => { void uploadPresetIcon(presetMeta.activeId); }}>
        <UploadIcon />
    </button>
</Accordion>
{/if}
{#if !isLegacy}
    <Button onclick={() => {$openPresetList = true}} className="mt-4">{m.presets()}</Button>
{/if}
