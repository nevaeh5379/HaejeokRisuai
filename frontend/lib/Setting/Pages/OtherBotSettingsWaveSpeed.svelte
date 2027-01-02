<script lang="ts">
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import SliderInput from "src/lib/UI/GUI/SliderInput.svelte";
    import { alertError, alertNormal } from "src/ts/gui/alert";
    import { globalFetch, saveAsset } from "src/ts/core/globalApi.svelte";
    import { getCharImage } from "src/ts/character/image";
    import { selectSingleFile } from "src/ts/util/util";
    import {
        filterWavespeedModels,
        getWavespeedModelDisplayName,
        parseWavespeedModels,
        type OtherBotSettingsState,
        type WavespeedModel,
    } from "./OtherBotSettingsHelpers";
    import { decodeWaveSpeedModelsPayload } from "src/ts/boundaries/ui";

    type LoraItem = OtherBotSettingsState["wavespeedImage"]["loras"][number];

    interface Props {
        appSettings: OtherBotSettingsState;
    }

    let { appSettings }: Props = $props();
    let wavespeedModels = $state<WavespeedModel[]>([]);
    let isWavespeedLoading = $state(false);
    let wavespeedSearchQuery = $state("");
    let wavespeedLoras = $state<LoraItem[]>([
        { path: "", scale: 1.0 },
        { path: "", scale: 1.0 },
        { path: "", scale: 1.0 },
    ]);

    const filteredModels = $derived(
        filterWavespeedModels(wavespeedModels, wavespeedSearchQuery),
    );
    const selectedModel = $derived(
        wavespeedModels.find(
            (model) => model.model_id === appSettings.wavespeedImage.model,
        ),
    );

    /**
     * Fetches WaveSpeed image models using the configured API key.
     * 설정된 API 키로 WaveSpeed 이미지 모델을 가져옴.
     */
    async function fetchWavespeedModels(): Promise<void> {
        if (
            !appSettings.wavespeedImage.key ||
            appSettings.wavespeedImage.key.trim() === ""
        ) {
            void alertError("WaveSpeed API Key not set");
            return;
        }
        isWavespeedLoading = true;
        try {
            const result = await globalFetch(
                "https://api.wavespeed.ai/api/v3/models",
                {
                    method: "GET",
                    headers: {
                        Authorization: `Bearer ${appSettings.wavespeedImage.key}`,
                    },
                },
            );
            if (!result.ok || !result.data) {
                void alertError("Failed to fetch WaveSpeed models");
                return;
            }
            const decoded = decodeWaveSpeedModelsPayload(
                result.data,
                parseWavespeedModels,
            );
            if (decoded.status === "parse-error") {
                void alertError("Failed to parse WaveSpeed response");
                return;
            }
            if (decoded.status === "invalid") {
                void alertError("Invalid WaveSpeed API response");
                return;
            }
            const models = decoded.models;
            wavespeedModels = models;
            alertNormal(`Successfully loaded ${models.length} models`);
        } catch (error) {
            void alertError(`Failed to fetch models: ${String(error)}`);
        } finally {
            isWavespeedLoading = false;
        }
    }

    /**
     * Resets incompatible WaveSpeed options after model selection changes.
     * 모델 선택이 바뀐 뒤 호환되지 않는 WaveSpeed 옵션을 초기화함.
     */
    function handleModelChange(): void {
        if (selectedModel?.supportsImageInput) {
            appSettings.wavespeedImage.reference_mode = "";
            appSettings.wavespeedImage.reference_image = "";
            appSettings.wavespeedImage.reference_base64image = "";
        }
        if (!selectedModel?.supportsLoras) {
            appSettings.wavespeedImage.loras = [];
        }
    }

    $effect(() => {
        appSettings.wavespeedImage.loras = wavespeedLoras
            .filter((item) => item.path && item.path.trim() !== "")
            .map((item) => ({
                path: item.path,
                scale: item.scale,
            }));
    });
</script>

    {#if appSettings.sdProvider === 'wavespeed'}
        <span class="text-textcolor">API Key</span>
        <TextInput size="sm" marginBottom placeholder="sk-..." hideText={appSettings.hideApiKey} bind:value={appSettings.wavespeedImage.key}/>

        <span class="text-textcolor">Model</span>
        <button
          class="px-3 py-2 bg-darkbutton rounded-md hover:bg-textcolor2 transition-colors disabled:opacity-50"
          disabled={isWavespeedLoading}
          onclick={fetchWavespeedModels}
        >
            {isWavespeedLoading ? 'Loading...' : 'Refresh Models'}
        </button>
        <TextInput
          bind:value={wavespeedSearchQuery}
          placeholder="Search models..."
          size="sm"
          marginBottom
        />
        <SelectInput className="mb-4" bind:value={appSettings.wavespeedImage.model} onchange={handleModelChange}>
            <OptionInput value="" >Select a model...</OptionInput>
            {#if wavespeedModels.length > 0}
                {#each filteredModels as model (model.model_id)}
                    <OptionInput value={model.model_id}>
                        {getWavespeedModelDisplayName(model)}
                    </OptionInput>
                {/each}
            {:else if appSettings.wavespeedImage.model}
                <OptionInput value={appSettings.wavespeedImage.model}> {appSettings.wavespeedImage.model} </OptionInput>
            {/if}
        </SelectInput>

        <span class="text-textcolor mt-4">LoRAs</span>
        {#if wavespeedModels.find(m => m.model_id === appSettings.wavespeedImage.model)?.supportsLoras}
            {#each wavespeedLoras as lora, index (index)}
                <TextInput
                  size="sm"
                  marginBottom
                  marginTop
                  placeholder={`LoRA ${index + 1} URL (optional)`}
                  bind:value={lora.path}
                />
                <SliderInput
                  marginBottom
                  min={0}
                  max={4}
                  step={0.1}
                  fixed={1}
                  bind:value={lora.scale}
                />
            {/each}
            <span class="text-textcolor2 text-xs mb-2 block">
                Only .safetensors files are supported. Use owner/model-name (Hugging Face) or direct URL (Civitai).
            </span>
        {:else}
            <span class="text-textcolor2 text-xs mb-2 block">
                Model does not support LoRA. Or refresh model list to update model status.
            </span>
        {/if}

        <span class="text-textcolor">Image Reference</span>
        {#if wavespeedModels.find(m => m.model_id === appSettings.wavespeedImage.model)?.supportsImageInput}
            <SelectInput className="mb-4" bind:value={appSettings.wavespeedImage.reference_mode}>
                <OptionInput value="" >None</OptionInput>
                <OptionInput value="image" >Upload Image</OptionInput>
                <OptionInput value="character" >Use Character Image</OptionInput>
            </SelectInput>

            {#if appSettings.wavespeedImage.reference_mode === 'image'}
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

                        appSettings.wavespeedImage.reference_base64image = Buffer.from(imageData).toString('base64');
                        const saveId = await saveAsset(imageData)
                        appSettings.wavespeedImage.reference_image = saveId
                        console.log('Character image set:', appSettings.wavespeedImage.reference_image)
                    }}>
                        {#if !appSettings.wavespeedImage.reference_image || appSettings.wavespeedImage.reference_image === ''}
                            <div class="rounded-md h-20 w-20 shadow-lg bg-textcolor2 cursor-pointer hover:text-green-500 flex items-center justify-center">
                                <span class="text-sm">Upload<br />Image</span>
                            </div>
                        {:else}
                            {#await getCharImage(appSettings.wavespeedImage.reference_image, 'plain')}
                                <div class="rounded-md h-20 w-20 shadow-lg bg-textcolor2 cursor-pointer hover:text-green-500 flex items-center justify-center">
                                    <span class="text-sm">Uploading<br />Image..</span>
                                </div>
                            {:then im}
                                <img src={im} class="rounded-md h-40 shadow-lg bg-textcolor2 cursor-pointer hover:text-green-500" alt="Base Preview"/>
                            {/await}
                        {/if}
                    </button>

                    {#if appSettings.wavespeedImage.reference_image && appSettings.wavespeedImage.reference_image !== ''}
                        <button
                          onclick={() => {
                                appSettings.wavespeedImage.reference_image = '';
                                appSettings.wavespeedImage.reference_base64image = '';
                            }}
                          class="absolute top-2 right-2 bg-red-500 hover:bg-red-700 text-white font-bold py-1 px-2 rounded-sm"
                        >
                            Delete
                        </button>
                    {/if}
                </div>
            {/if}
            {#if appSettings.wavespeedImage.reference_mode === 'character'}
                <span class="text-textcolor2 text-xs mb-2 block">Use the character's default image.</span>
            {/if}
        {:else}
            <span class="text-textcolor2 text-xs mb-2 block">
                Model does not support image input. Or refresh model list to update model status.
            </span>
        {/if}
    {/if}
