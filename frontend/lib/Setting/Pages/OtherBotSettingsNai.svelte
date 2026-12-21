<script lang="ts">
    import * as m from "src/paraglide/messages";
    import Check from "src/lib/UI/GUI/CheckInput.svelte";
    import NumberInput from "src/lib/UI/GUI/NumberInput.svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import SliderInput from "src/lib/UI/GUI/SliderInput.svelte";
    import { alertError } from "src/ts/gui/alert";
    import { selectSingleFile } from "src/ts/util/util";
    import { getCharImage } from "src/ts/character/image";
    import { saveAsset } from "src/ts/core/globalApi.svelte";
    import {
        getNaiVibeEncodings,
        getNaiVibeInfoExtracted,
        getNaiVibeModelSelection,
        hasNaiVibeEncoding,
        parseNaiVibeData,
        type NaiVibeData,
        type OtherBotSettingsState,
    } from "./OtherBotSettingsHelpers";

    interface Props {
        appSettings: OtherBotSettingsState;
    }

    let { appSettings }: Props = $props();

    /**
     * Applies loaded NovelAI vibe data to the current settings.
     * 불러온 NovelAI 바이브 데이터를 현재 설정에 적용합니다.
     *
     * @param vibeData - Validated vibe data to store. 저장할 검증된 바이브 데이터입니다.
     */
    function applyVibeData(vibeData: NaiVibeData): void {
        const config = appSettings.NAIImgConfig;
        config.vibe_data = vibeData;
        if (vibeData.thumbnail) {
            config.reference_image_multiple = [];
            const selection = getNaiVibeModelSelection(appSettings.NAIImgModel);
            if (selection !== undefined) config.vibe_model_selection = selection;
            const info = getNaiVibeInfoExtracted(vibeData, config.vibe_model_selection);
            if (info !== undefined) config.InfoExtracted = info;
        }
        if (!Array.isArray(config.reference_strength_multiple)) {
            config.reference_strength_multiple = [0.7];
        }
    }

    /**
     * Handles selection and parsing of a NovelAI vibe transfer file.
     * NovelAI 바이브 전송 파일 선택과 파싱을 처리합니다.
     */
    async function handleVibeUpload(): Promise<void> {
        const file = await selectSingleFile(["naiv4vibe"]);
        if (!file) return;
        try {
            const vibeData = parseNaiVibeData(new TextDecoder().decode(file.data));
            if (vibeData.version !== 1 || vibeData.identifier !== "novelai-vibe-transfer") {
                void alertError("Invalid vibe file. Version must be 1.");
                return;
            }
            applyVibeData(vibeData);
        } catch (error) {
            void alertError(`Error parsing vibe file: ${String(error)}`);
        }
    }

    /**
     * Updates the extracted information value after vibe model selection changes.
     * 바이브 모델 선택이 바뀐 뒤 추출된 정보 값을 갱신합니다.
     */
    function handleVibeModelChange(): void {
        const config = appSettings.NAIImgConfig;
        const info = getNaiVibeInfoExtracted(config.vibe_data, config.vibe_model_selection);
        if (info !== undefined) config.InfoExtracted = info;
    }
</script>

    {#if appSettings.sdProvider === 'novelai'}
        <span class="text-textcolor mt-2">Novel AI {m.providerURL()}</span>
        <TextInput size="sm" marginBottom placeholder="https://image.novelai.net" bind:value={appSettings.NAIImgUrl}/>
        <span class="text-textcolor">API Key</span>
        <TextInput size="sm" marginBottom placeholder="pst-..." bind:value={appSettings.NAIApiKey}/>

        <span class="text-textcolor">Model</span>
        <SelectInput className="mb-4" bind:value={appSettings.NAIImgModel} >
            <OptionInput value="nai-diffusion-5-full" >nai-diffusion-5-full</OptionInput>
            <OptionInput value="nai-diffusion-5-curated" >nai-diffusion-5-curated</OptionInput>
            <OptionInput value="nai-diffusion-4-5-full" >nai-diffusion-4-5-full</OptionInput>
            <OptionInput value="nai-diffusion-4-5-curated" >nai-diffusion-4-5-curated</OptionInput>
            <OptionInput value="nai-diffusion-4-full" >nai-diffusion-4-full</OptionInput>
            <OptionInput value="nai-diffusion-4-curated-preview" >nai-diffusion-4-curated-preview</OptionInput>
            <OptionInput value="nai-diffusion-3" >nai-diffusion-3</OptionInput>
            <OptionInput value="nai-diffusion-furry-3" >nai-diffusion-furry-3</OptionInput>
            <OptionInput value="nai-diffusion-2" >nai-diffusion-2</OptionInput>

        </SelectInput>

        <span class="text-textcolor">Width</span>
        <NumberInput size="sm" marginBottom min={0} max={2048} bind:value={appSettings.NAIImgConfig.width}/>
        <span class="text-textcolor">Height</span>
        <NumberInput size="sm" marginBottom min={0} max={2048} bind:value={appSettings.NAIImgConfig.height}/>
        <span class="text-textcolor">Sampler</span>

        {#if appSettings.NAIImgModel === 'nai-diffusion-4-full'
        || appSettings.NAIImgModel === 'nai-diffusion-4-curated-preview'
        || appSettings.NAIImgModel === 'nai-diffusion-4-5-full'
        || appSettings.NAIImgModel === 'nai-diffusion-4-5-curated'}
            <SelectInput className="mb-4" bind:value={appSettings.NAIImgConfig.sampler}>
                <OptionInput value="k_euler_ancestral" >Euler Ancestral</OptionInput>
                <OptionInput value="k_dpmpp_2s_ancestral" >DPM++ 2S Ancestral</OptionInput>
                <OptionInput value="k_dpmpp_2m_sde" >DPM++ 2M SDE</OptionInput>
                <OptionInput value="k_euler" >Euler</OptionInput>
                <OptionInput value="k_dpmpp_2m" >DPM++ 2M</OptionInput>
                <OptionInput value="k_dpmpp_sde" >DPM++ SDE</OptionInput>
            </SelectInput>
        {:else}
            <SelectInput className="mb-4" bind:value={appSettings.NAIImgConfig.sampler}>
                <OptionInput value="k_euler_ancestral" >Euler Ancestral</OptionInput>
                <OptionInput value="k_dpmpp_2s_ancestral" >DPM++ 2S Ancestral</OptionInput>
                <OptionInput value="k_dpmpp_sde" >DPM++ SDE</OptionInput>
                <OptionInput value="k_euler" >Euler</OptionInput>
                <OptionInput value="k_dpmpp_2m" >DPM++ 2M</OptionInput>
                <OptionInput value="k_dpmpp_2s" >DPM++ 2S</OptionInput>
                <OptionInput value="ddim_v3" >DDIM</OptionInput>
            </SelectInput>
        {/if}

        <span class="text-textcolor">Noise Schedule</span>
        <SelectInput className="mb-4" bind:value={appSettings.NAIImgConfig.noise_schedule}>
            <OptionInput value="native" >native</OptionInput>
            <OptionInput value="karras" >karras</OptionInput>
            <OptionInput value="exponential" >exponential</OptionInput>
            <OptionInput value="polyexponential" >polyexponential</OptionInput>
        </SelectInput>

        <span class="text-textcolor">steps</span>
        <NumberInput size="sm" marginBottom min={0} max={2048} bind:value={appSettings.NAIImgConfig.steps}/>
        <span class="text-textcolor">CFG scale</span>
        <NumberInput size="sm" marginBottom min={0} max={2048} bind:value={appSettings.NAIImgConfig.scale}/>
        <span class="text-textcolor">CFG rescale</span>
        <NumberInput size="sm" marginBottom min={0} max={1} bind:value={appSettings.NAIImgConfig.cfg_rescale}/>

        <span class="text-textcolor">Image Reference</span>
        <SelectInput className="mb-4" bind:value={appSettings.NAIImgConfig.reference_mode}>
            <OptionInput value="" >None</OptionInput>
            <OptionInput value="vibe" >Vibe Trasfer</OptionInput>
            {#if appSettings.NAIImgModel === 'nai-diffusion-4-5-full' || appSettings.NAIImgModel === 'nai-diffusion-4-5-curated'}
                <OptionInput value="character" >Character Reference</OptionInput>
            {/if}
        </SelectInput>

        {#if appSettings.NAIImgConfig.reference_mode === 'vibe'}
            <div class="relative">
            <button class="mb-4" onclick={() => { void handleVibeUpload(); }}>
                {#if !appSettings.NAIImgConfig.vibe_data || !appSettings.NAIImgConfig.vibe_data.thumbnail}
                    <div class="rounded-md h-20 w-20 shadow-lg bg-textcolor2 cursor-pointer hover:text-green-500 flex items-center justify-center">
                        <span class="text-sm">Upload<br />Vibe</span>
                    </div>
                {:else}
                    <img src={appSettings.NAIImgConfig.vibe_data.thumbnail} alt="Vibe Preview" class="rounded-md h-40 shadow-lg bg-textcolor2 cursor-pointer hover:text-green-500" />
                {/if}
            </button>

            {#if appSettings.NAIImgConfig.vibe_data}
                <button
                    onclick={() => {
                        appSettings.NAIImgConfig.vibe_data = undefined;
                        appSettings.NAIImgConfig.vibe_model_selection = undefined;
                    }}
                    class="absolute top-2 right-2 bg-red-500 hover:bg-red-700 text-white font-bold py-1 px-2 rounded-sm"
                >
                    Delete
                </button>
            {/if}

            </div>

            {#if appSettings.NAIImgConfig.vibe_data}
                {@const vibeData = appSettings.NAIImgConfig.vibe_data}

                <span class="text-textcolor">Vibe Model</span>
                <SelectInput className="mb-2" bind:value={() => appSettings.NAIImgConfig.vibe_model_selection ?? "", (v: string | number) => {
                    appSettings.NAIImgConfig.vibe_model_selection = v === "" ? undefined : String(v);
                }} onchange={handleVibeModelChange}>
                    {#if hasNaiVibeEncoding(vibeData, 'v4full')}
                        <OptionInput value="v4full">nai-diffusion-4-full</OptionInput>
                    {/if}
                    {#if hasNaiVibeEncoding(vibeData, 'v4curated')}
                        <OptionInput value="v4curated">nai-diffusion-4-curated</OptionInput>
                    {/if}
                    {#if hasNaiVibeEncoding(vibeData, 'v4-5full')}
                        <OptionInput value="v4-5full">nai-diffusion-4-5-full</OptionInput>
                    {/if}
                    {#if hasNaiVibeEncoding(vibeData, 'v4-5curated')}
                        <OptionInput value="v4-5curated">nai-diffusion-4-5-curated</OptionInput>
                    {/if}
                </SelectInput>

                <span class="text-textcolor">Information Extracted</span>
                <SelectInput className="mb-2" bind:value={appSettings.NAIImgConfig.InfoExtracted}>
                    {#if appSettings.NAIImgConfig.vibe_model_selection}
                        {#each getNaiVibeEncodings(vibeData, appSettings.NAIImgConfig.vibe_model_selection) as encoding (encoding.key)}
                            <OptionInput value={encoding.value.params.information_extracted}>{encoding.value.params.information_extracted}</OptionInput>
                        {/each}
                    {/if}
                </SelectInput>

                <span class="text-textcolor">Reference Strength Multiple</span>
                <SliderInput
                    marginBottom
                    min={0}
                    max={1}
                    step={0.1}
                    fixed={2}
                    bind:value={() => appSettings.NAIImgConfig.reference_strength_multiple?.[0] ?? 0.7, (value: number) => {
                        const current = appSettings.NAIImgConfig.reference_strength_multiple ?? [];
                        appSettings.NAIImgConfig.reference_strength_multiple = [value, ...current.slice(1)];
                    }}
                />
            {/if}
        {/if}

        {#if appSettings.NAIImgConfig.reference_mode === 'character' &&
            (appSettings.NAIImgModel === 'nai-diffusion-4-5-full' || appSettings.NAIImgModel === 'nai-diffusion-4-5-curated')}

            <div class="relative">
                <button class="mb-2" onclick={async () => {
                    const img = await selectSingleFile([
                        'jpg',
                        'jpeg',
                        'png',
                        'webp'
                    ])
                    if(!img){
                        return null
                    }

                    const imageData = img.data;

                    appSettings.NAIImgConfig.character_base64image = Buffer.from(imageData).toString('base64');
                    const saveId = await saveAsset(imageData)
                    appSettings.NAIImgConfig.character_image = saveId
                    console.log('Character image set:', appSettings.NAIImgConfig.character_image)
                }}>
                    {#if !appSettings.NAIImgConfig.character_image || appSettings.NAIImgConfig.character_image === ''}
                        <div class="rounded-md h-20 w-20 shadow-lg bg-textcolor2 cursor-pointer hover:text-green-500 flex items-center justify-center">
                            <span class="text-sm">Upload<br />Image</span>
                        </div>
                    {:else}
                        {#await getCharImage(appSettings.NAIImgConfig.character_image, 'plain')}
                            <div class="rounded-md h-20 w-20 shadow-lg bg-textcolor2 cursor-pointer hover:text-green-500 flex items-center justify-center">
                                <span class="text-sm">Uploading<br />Image..</span>
                            </div>
                        {:then im}
                            <img src={im} class="rounded-md h-40 shadow-lg bg-textcolor2 cursor-pointer hover:text-green-500" alt="Base Preview"/>
                        {/await}
                    {/if}
                </button>

                {#if appSettings.NAIImgConfig.character_image && appSettings.NAIImgConfig.character_image !== ''}
                    <button
                        onclick={() => {
                            appSettings.NAIImgConfig.character_image = '';
                            appSettings.NAIImgConfig.character_base64image = '';
                        }}
                        class="absolute top-2 right-2 bg-red-500 hover:bg-red-700 text-white font-bold py-1 px-2 rounded-sm"
                    >
                        Delete
                    </button>
                {/if}
            </div>

            <span class="text-textcolor2 text-xs mb-2 block">Leave blank to use the character's default image.</span>

            <Check className="mb-4" bind:check={appSettings.NAIImgConfig.style_aware} name="Style Aware"/>

        {/if}




        {#if (appSettings.NAIImgModel === 'nai-diffusion-3' || appSettings.NAIImgModel === 'nai-diffusion-furry-3' || appSettings.NAIImgModel === 'nai-diffusion-2')
        && appSettings.NAIImgConfig.sampler !== 'ddim_v3'}
            <Check bind:check={appSettings.NAIImgConfig.sm} name="Use SMEA"/>
        {/if}

        {#if appSettings.NAIImgModel === 'nai-diffusion-3' && appSettings.NAIImgConfig.sampler !== 'ddim_v3'}
            <Check bind:check={appSettings.NAIImgConfig.sm_dyn} name='Use DYN'/>
        {/if}

        {#if appSettings.NAIImgModel === 'nai-diffusion-4-5-full' || appSettings.NAIImgModel === 'nai-diffusion-4-5-curated'
        || appSettings.NAIImgModel === 'nai-diffusion-4-full' || appSettings.NAIImgModel === 'nai-diffusion-4-curated-preview'
        || appSettings.NAIImgModel === 'nai-diffusion-3' || appSettings.NAIImgModel === 'nai-diffusion-furry-3'}
            <Check bind:check={appSettings.NAIImgConfig.variety_plus} name="Variety+"/>
        {/if}

        {#if appSettings.NAIImgModel === 'nai-diffusion-3' || appSettings.NAIImgModel === 'nai-diffusion-furry-3' || appSettings.NAIImgModel === 'nai-diffusion-2'}
            <Check bind:check={appSettings.NAIImgConfig.decrisp} name="Decrisp"/>
        {/if}

        {#if appSettings.NAIImgModel === 'nai-diffusion-4-full'
        || appSettings.NAIImgModel === 'nai-diffusion-4-curated-preview'}
            <Check bind:check={appSettings.NAIImgConfig.legacy_uc} name='Use legacy uc'/>
        {/if}

        <Check className="mt-4 mb-4" bind:check={appSettings.NAII2I} name="Enable I2I"/>

        {#if appSettings.NAII2I}
            <div class="relative">
                <button class="mb-2" onclick={async () => {
                    const img = await selectSingleFile([
                        'jpg',
                        'jpeg',
                        'png',
                        'webp'
                    ])
                    if(!img){
                        return null
                    }
                    appSettings.NAIImgConfig.base64image = Buffer.from(img.data).toString('base64');
                    const saveId = await saveAsset(img.data)
                    appSettings.NAIImgConfig.image = saveId
                }}>
                    {#if !appSettings.NAIImgConfig.image || appSettings.NAIImgConfig.image === ''}
                        <div class="rounded-md h-20 w-20 shadow-lg bg-textcolor2 cursor-pointer hover:text-green-500 flex items-center justify-center">
                            <span class="text-sm">Upload<br />Image</span>
                        </div>
                    {:else}
                        {#await getCharImage(appSettings.NAIImgConfig.image, 'plain')}
                            <div class="rounded-md h-20 w-20 shadow-lg bg-textcolor2 cursor-pointer hover:text-green-500 flex items-center justify-center">
                                <span class="text-sm">Uploading<br />Image..</span>
                            </div>
                        {:then im}
                            <img src={im} class="rounded-md h-40 shadow-lg bg-textcolor2 cursor-pointer hover:text-green-500" alt="Base Preview"/>
                        {/await}
                    {/if}
                </button>

                {#if appSettings.NAIImgConfig.image && appSettings.NAIImgConfig.image !== ''}
                    <button
                        onclick={() => {
                            appSettings.NAIImgConfig.image = '';
                            appSettings.NAIImgConfig.base64image = '';
                        }}
                        class="absolute top-2 right-2 bg-red-500 hover:bg-red-700 text-white font-bold py-1 px-2 rounded-sm"
                    >
                        Delete
                    </button>
                {/if}
            </div>
            <span class="text-textcolor2 text-xs block">Leave blank to use the character's default image.</span>


            <span class="text-textcolor mt-2">Strength</span>
            <SliderInput min={0} max={0.99} step={0.01} fixed={2} bind:value={appSettings.NAIImgConfig.strength}/>
            <span class="text-textcolor mt-2">Noise</span>
            <SliderInput min={0} max={0.99} step={0.01} fixed={2} bind:value={appSettings.NAIImgConfig.noise}/>


        {/if}
    {/if}
