<script lang="ts">

  import IllustrationSettings from "./IllustrationSettings.svelte";
  import ComfyWorkflowSettings from "./ComfyWorkflowSettings.svelte";
  import Check from "src/lib/UI/GUI/CheckInput.svelte";
  import * as m from "src/paraglide/messages";
  import Help from "src/lib/Others/Help.svelte";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { batchStorageNotifications, trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import { isTauri } from "src/ts/core/platform";
  import NumberInput from "src/lib/UI/GUI/NumberInput.svelte";
  import TextInput from "src/lib/UI/GUI/TextInput.svelte";
  import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
  import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
  import SliderInput from "src/lib/UI/GUI/SliderInput.svelte";
  import Accordion from "src/lib/UI/Accordion.svelte";
  import CheckInput from "src/lib/UI/GUI/CheckInput.svelte";
  import OtherBotSettingsNai from "./OtherBotSettingsNai.svelte";
  import OtherBotSettingsWaveSpeed from "./OtherBotSettingsWaveSpeed.svelte";
  import {
    createOtherBotSettingsDefaults,
    otherBotSettingKeys,
    type OtherBotSettingsState,
  } from "./OtherBotSettingsHelpers";

  interface Props {
    targetSubmenu?: number;
    hideTabs?: boolean;
  }

  let { targetSubmenu, hideTabs = false }: Props = $props();

  const defaultOtherBotSettings = createOtherBotSettingsDefaults();
  const settingsQuery = createSqlQuery({
    query: async () => {
      trackSettingKeys(otherBotSettingKeys);
      const sql = await getSqlStorage();
      return sql.setting.getMany(otherBotSettingKeys);
    },
  });
  const settingsValues = $derived({
    ...defaultOtherBotSettings,
    ...(settingsQuery.data ?? {}),
  });
  let appSettings = $state<OtherBotSettingsState>(createOtherBotSettingsDefaults());
  let lastSettingsSnapshot = "";
  let previousSettingsSnapshot: OtherBotSettingsState | null = null;
  let pendingSettingsWrites = 0;
  let settingsWriteQueue: Promise<void> = Promise.resolve();
  let submenu = $state(-1);
  let submenuInitialized = $state(false);

  $effect(() => {
    if (settingsQuery.data == null) return;
    if (pendingSettingsWrites > 0) return;
    const incoming = $state.snapshot(settingsValues);
    if (incoming.NAIImgConfig.vibe_data && !incoming.NAIImgConfig.reference_strength_multiple) {
      incoming.NAIImgConfig.reference_strength_multiple = [0.7];
    }
    const serialized = JSON.stringify(incoming);
    if (serialized === lastSettingsSnapshot) return;
    appSettings = incoming;
    lastSettingsSnapshot = serialized;
    previousSettingsSnapshot = structuredClone(incoming);
    if (!submenuInitialized) {
      submenu = appSettings.useLegacyGUI ? -1 : (targetSubmenu ?? 0);
      submenuInitialized = true;
    }
  });

  $effect(() => {
    if (settingsQuery.data == null) return;
    const snapshot = $state.snapshot(appSettings);
    const serialized = JSON.stringify(snapshot);
    if (serialized === lastSettingsSnapshot) return;
    const previous = previousSettingsSnapshot;
    lastSettingsSnapshot = serialized;
    previousSettingsSnapshot = snapshot;
    if (!previous) return;
    const changedKeys = otherBotSettingKeys.filter(
      (key) => JSON.stringify(previous[key]) !== JSON.stringify(snapshot[key]),
    );
    if (changedKeys.length === 0) return;
    pendingSettingsWrites += 1;
    const runWrite = async (): Promise<void> => {
      const sql = await getSqlStorage();
      await batchStorageNotifications(async () => {
        for (const key of changedKeys) {
          await sql.setting.set(key, snapshot[key]);
        }
      });
    };
    settingsWriteQueue = settingsWriteQueue
      .then(runWrite, runWrite)
      .finally(() => {
        pendingSettingsWrites -= 1;
      });
  });

  $effect(() => {
    if (targetSubmenu !== undefined && !appSettings.useLegacyGUI) {
      submenu = targetSubmenu;
    }
  });

  /**
   * Returns the section title for the active media submenu.
   * 활성화된 미디어 서브메뉴의 섹션 제목을 반환함.
   *
   * @param submenuValue - Media submenu index (0: TTS, 1: emotion image, 2: image generation). 미디어 서브메뉴 인덱스(0: TTS, 1: 감정 이미지, 2: 이미지 생성).
   * @returns Section title for the submenu. 서브메뉴의 섹션 제목.
   */
  function sectionTitleForSubmenu(submenuValue: number): string {
    if (submenuValue === 0) return "TTS";
    if (submenuValue === 1) return m.emotionImage();
    if (submenuValue === 2) return m.imageGeneration();
    return "";
  }

  let currentSectionTitle = $derived(sectionTitleForSubmenu(submenu));
</script>
<div class="mb-3 flex items-center justify-between">
    <div class="flex items-baseline gap-2.5">
        <h2 class="text-2xl font-bold">{m.mediaSettings()}</h2>
        {#if hideTabs && currentSectionTitle}
            <span class="text-base font-medium text-textcolor2">/ {currentSectionTitle}</span>
        {/if}
    </div>
</div>


{#if !hideTabs && submenu !== -1}
    <div class="flex w-full rounded-xl border border-darkborderc overflow-hidden bg-darkbg/40 p-1 gap-1 mb-4">
        <button onclick={() => {
            submenu = 0
        }} class="py-2 px-3 flex-1 rounded-lg text-xs sm:text-sm font-bold transition-colors flex items-center justify-center {submenu === 0 ? 'bg-darkbutton text-textcolor shadow-sm' : 'text-textcolor2 hover:text-textcolor'}" aria-pressed={submenu === 0}>
            <span>TTS</span>
        </button>
        <button onclick={() => {
            submenu = 1
        }} class="py-2 px-3 flex-1 rounded-lg text-xs sm:text-sm font-bold transition-colors flex items-center justify-center {submenu === 1 ? 'bg-darkbutton text-textcolor shadow-sm' : 'text-textcolor2 hover:text-textcolor'}" aria-pressed={submenu === 1}>
            <span>{m.emotionImage()}</span>
        </button>
        <button onclick={() => {
            submenu = 2
        }} class="py-2 px-3 flex-1 rounded-lg text-xs sm:text-sm font-bold transition-colors flex items-center justify-center {submenu === 2 ? 'bg-darkbutton text-textcolor shadow-sm' : 'text-textcolor2 hover:text-textcolor'}" aria-pressed={submenu === 2}>
            <span>{m.imageGeneration()}</span>
        </button>
    </div>
{/if}

{#if submenu === 2 || submenu === -1}
    {#if appSettings.useChatIllustrations}
        <IllustrationSettings />
    {/if}
    <Accordion name={m.imageGeneration()} styled disabled={submenu !== -1}>
        <span class="text-textcolor mt-2">{m.imageGeneration()} {m.provider()} <Help key="sdProvider"/></span>
        <SelectInput className="mt-2 mb-4" bind:value={appSettings.sdProvider}>
            <OptionInput value="" >None</OptionInput>
            <OptionInput value="webui" >Stable Diffusion WebUI</OptionInput>
            <OptionInput value="novelai" >Novel AI</OptionInput>
            <OptionInput value="dalle" >Dall-E</OptionInput>
            <OptionInput value="stability" >Stability API</OptionInput>
            <OptionInput value="fal" >Fal.ai</OptionInput>
            <OptionInput value="comfyui" >ComfyUI</OptionInput>
            <OptionInput value="Imagen" >Imagen</OptionInput>
            <OptionInput value="openai-compat" >OpenAI Compatible</OptionInput>
            <OptionInput value="wavespeed" >WaveSpeedAI</OptionInput>

            <!-- Legacy -->
            {#if appSettings.sdProvider === 'comfy'}
                <OptionInput value="comfy" >ComfyUI (Legacy)</OptionInput>
            {/if}
        </SelectInput>

        {#if appSettings.sdProvider === 'webui'}
        <span class="text-draculared text-xs mb-2">You must use WebUI with --api flag</span>
            <span class="text-draculared text-xs mb-2">You must use WebUI without agpl license or use unmodified version with agpl license to observe the contents of the agpl license.</span>
            {#if !isTauri}
                <span class="text-draculared text-xs mb-2">You are using web version. you must use ngrok or other tunnels to use your local webui.</span>
            {/if}
            <span class="text-textcolor mt-2">WebUI {m.providerURL()}</span>
            <TextInput size="sm" marginBottom placeholder="https://..." bind:value={appSettings.webUiUrl}/>
            <span class="text-textcolor">Steps</span>
            <NumberInput size="sm" marginBottom min={0} max={100} bind:value={appSettings.sdSteps}/>

            <span class="text-textcolor">CFG Scale</span>
            <NumberInput size="sm" marginBottom min={0} max={20} bind:value={appSettings.sdCFG}/>

            <span class="text-textcolor">Width</span>
            <NumberInput size="sm" marginBottom min={0} max={2048} bind:value={appSettings.sdConfig.width}/>
            <span class="text-textcolor">Height</span>
            <NumberInput size="sm" marginBottom min={0} max={2048} bind:value={appSettings.sdConfig.height}/>
            <span class="text-textcolor">Sampler</span>
            <TextInput size="sm" marginBottom bind:value={appSettings.sdConfig.sampler_name}/>

            <div class="flex items-center mt-2">
                <Check bind:check={appSettings.sdConfig.enable_hr} name='Enable Hires'/>
            </div>
            {#if appSettings.sdConfig.enable_hr === true}
                <span class="text-textcolor">denoising_strength</span>
                <NumberInput size="sm" marginBottom  min={0} max={10} bind:value={appSettings.sdConfig.denoising_strength}/>
                <span class="text-textcolor">hr_scale</span>
                <NumberInput size="sm" marginBottom  min={0} max={10} bind:value={appSettings.sdConfig.hr_scale}/>
                <span class="text-textcolor">Upscaler</span>
                <TextInput size="sm" marginBottom bind:value={appSettings.sdConfig.hr_upscaler}/>
            {/if}
        {/if}

        <OtherBotSettingsNai {appSettings} />

        {#if appSettings.sdProvider === 'dalle'}
            <span class="text-textcolor">OpenAI API Key</span>
            <TextInput size="sm" marginBottom placeholder="sk-..." bind:value={appSettings.openAIKey}/>

            <span class="text-textcolor mt-4">Dall-E Quality</span>
            <SelectInput className="mt-2 mb-4" bind:value={appSettings.dallEQuality}>
                <OptionInput value="standard" >Standard</OptionInput>
                <OptionInput value="hd" >HD</OptionInput>
            </SelectInput>

        {/if}

        {#if appSettings.sdProvider === 'stability'}
            <span class="text-textcolor">Stability API Key</span>
            <TextInput size="sm" marginBottom placeholder="..." bind:value={appSettings.stabilityKey}/>

            <span class="text-textcolor">Stability Model</span>
            <SelectInput className="mt-2 mb-4" bind:value={appSettings.stabilityModel}>
                <OptionInput value="ultra" >SD Ultra</OptionInput>
                <OptionInput value="core" >SD Core</OptionInput>
                <OptionInput value="sd3-large" >SD3 Large</OptionInput>
                <OptionInput value="sd3-medium" >SD3 Medium</OptionInput>
            </SelectInput>

            {#if appSettings.stabilityModel === 'core'}
                <span class="text-textcolor">SD Core Style</span>
                <SelectInput className="mt-2 mb-4" bind:value={appSettings.stabllityStyle}>
                    <OptionInput value="" >Unspecified</OptionInput>
                    <OptionInput value="3d-model" >3D Model</OptionInput>
                    <OptionInput value="analog-film" >Analog Film</OptionInput>
                    <OptionInput value="anime" >Anime</OptionInput>
                    <OptionInput value="cinematic" >Cinematic</OptionInput>
                    <OptionInput value="comic-book" >Comic Book</OptionInput>
                    <OptionInput value="digital-art" >Digital Art</OptionInput>
                    <OptionInput value="enhance" >Enhance</OptionInput>
                    <OptionInput value="fantasy-art" >Fantasy Art</OptionInput>
                    <OptionInput value="isometric" >Isometric</OptionInput>
                    <OptionInput value="line-art" >Line Art</OptionInput>
                    <OptionInput value="low-poly" >Low Poly</OptionInput>
                    <OptionInput value="modeling-compound" >Modeling Compound</OptionInput>
                    <OptionInput value="neon-punk" >Neon Punk</OptionInput>
                    <OptionInput value="origami" >Origami</OptionInput>
                    <OptionInput value="photographic" >Photographic</OptionInput>
                    <OptionInput value="pixel-art" >Pixel Art</OptionInput>
                    <OptionInput value="tile-texture" >Tile Texture</OptionInput>
                </SelectInput>
            {/if}
        {/if}

        {#if appSettings.sdProvider === 'comfyui'}
            <span class="text-textcolor mt-2">ComfyUI {m.providerURL()}</span>
            <TextInput size="sm" marginBottom placeholder="http://127.0.0.1:8188" bind:value={appSettings.comfyUiUrl}/>

            <ComfyWorkflowSettings />

            <span class="text-textcolor">Timeout (sec)</span>
            <NumberInput size="sm" marginBottom bind:value={appSettings.comfyConfig.timeout} min={1} max={120} />
        {/if}

        {#if appSettings.sdProvider === 'comfy'}
            <span class="text-draculared text-xs mb-2">The first image generated by the prompt will be selected. </span>
            {#if !isTauri}
                <span class="text-draculared text-xs mb-2">"Please run comfyUI with --enable-cors-header."</span>
            {/if}
            <span class="text-textcolor mt-2">ComfyUI {m.providerURL()}</span>
            <TextInput size="sm" marginBottom placeholder="http://127.0.0.1:8188" bind:value={appSettings.comfyUiUrl}/>
            <ComfyWorkflowSettings />

            <span class="text-textcolor">Positive Text Node: ID</span>
            <TextInput size="sm" marginBottom placeholder="eg. 1, 3, etc" bind:value={appSettings.comfyConfig.posNodeID}/>
            <span class="text-textcolor">Positive Text Node: Input Field Name</span>
            <TextInput size="sm" marginBottom placeholder="eg. text" bind:value={appSettings.comfyConfig.posInputName}/>
            <span class="text-textcolor">Negative Text Node: ID</span>
            <TextInput size="sm" marginBottom placeholder="eg. 1, 3, etc" bind:value={appSettings.comfyConfig.negNodeID}/>
            <span class="text-textcolor">Positive Text Node: Input Field Name</span>
            <TextInput size="sm" marginBottom placeholder="eg. text" bind:value={appSettings.comfyConfig.negInputName}/>
            <span class="text-textcolor">Timeout (sec)</span>
            <NumberInput size="sm" marginBottom bind:value={appSettings.comfyConfig.timeout} min={1} max={120} />
        {/if}

        {#if appSettings.sdProvider === 'fal'}
            <span class="text-textcolor">Fal.ai API Key</span>
            <TextInput size="sm" marginBottom placeholder="..." bind:value={appSettings.falToken}/>

            <span class="text-textcolor mt-4">Width</span>
            <NumberInput size="sm" marginBottom min={0} max={2048} bind:value={appSettings.sdConfig.width}/>
            <span class="text-textcolor mt-4">Height</span>
            <NumberInput size="sm" marginBottom min={0} max={2048} bind:value={appSettings.sdConfig.height}/>

            <span class="text-textcolor mt-4">Model</span>
            <SelectInput className="mt-2" bind:value={appSettings.falModel}>
                <OptionInput value="fal-ai/flux/dev" >Flux[Dev]</OptionInput>
                <OptionInput value="fal-ai/flux-lora" >Flux[Dev] with Lora</OptionInput>
                <OptionInput value="fal-ai/flux-pro" >Flux[Pro]</OptionInput>
                <OptionInput value="fal-ai/flux/schnell" >Flux[Schnell]</OptionInput>
            </SelectInput>

            {#if appSettings.falModel === 'fal-ai/flux-lora'}
                <span class="text-textcolor mt-4">Lora Model URL <Help key="urllora" /></span>
                <TextInput size="sm" marginBottom bind:value={appSettings.falLora}/>

                <span class="text-textcolor mt-4">Lora Weight</span>
                <SliderInput fixed={2} min={0}  max={2} step={0.01} bind:value={appSettings.falLoraScale}/>
            {/if}


        {/if}

        {#if appSettings.sdProvider === 'Imagen'}
            <span class="text-textcolor mt-2">GoogleAI API Key</span>
            <TextInput marginBottom={true} size="sm" placeholder="..." hideText={appSettings.hideApiKey} bind:value={appSettings.google.accessToken}/>

            <span class="text-textcolor">Model</span>
            <SelectInput className="mb-4" bind:value={appSettings.ImagenModel}>
                <OptionInput value="imagen-4.0-generate-001" >Imagen 4</OptionInput>
                <OptionInput value="imagen-4.0-ultra-generate-001" >Imagen 4 Ultra</OptionInput>
                <OptionInput value="imagen-4.0-fast-generate-001" >Imagen 4 Fast</OptionInput>
                <OptionInput value="imagen-3.0-generate-002" >Imagen 3.0</OptionInput>
            </SelectInput>

            {#if appSettings.ImagenModel === 'imagen-4.0-generate-001' || appSettings.ImagenModel === 'imagen-4.0-ultra-generate-001'}
                <span class="text-textcolor">Image size</span>
                <SelectInput className="mb-4" bind:value={appSettings.ImagenImageSize}>
                    <OptionInput value="1K" >1K</OptionInput>
                    <OptionInput value="2K" >2K</OptionInput>
                </SelectInput>
            {/if}

            <span class="text-textcolor">Aspect ratio</span>
            <SelectInput className="mb-4" bind:value={appSettings.ImagenAspectRatio}>
                <OptionInput value="1:1" >1:1</OptionInput>
                <OptionInput value="3:4" >3:4</OptionInput>
                <OptionInput value="4:3" >4:3</OptionInput>
                <OptionInput value="9:16" >9:16</OptionInput>
                <OptionInput value="16:9" >16:9</OptionInput>
            </SelectInput>

            <span class="text-textcolor">Person generation</span>
            <SelectInput className="mb-4" bind:value={appSettings.ImagenPersonGeneration}>
                <OptionInput value="allow_all" >Allow all</OptionInput>
                <OptionInput value="allow_adult" >Allow adult</OptionInput>
                <OptionInput value="dont_allow" >Don't allow</OptionInput>
            </SelectInput>
        {/if}

        {#if appSettings.sdProvider === 'openai-compat'}
            <span class="text-textcolor mt-2">API URL</span>
            <TextInput size="sm" marginBottom placeholder="https://api.example.com/v1/images/generations" bind:value={appSettings.openaiCompatImage.url}/>

            <span class="text-textcolor">API Key</span>
            <TextInput size="sm" marginBottom placeholder="sk-..." hideText={appSettings.hideApiKey} bind:value={appSettings.openaiCompatImage.key}/>

            <span class="text-textcolor">Model</span>
            <TextInput size="sm" marginBottom placeholder="dall-e-3" bind:value={appSettings.openaiCompatImage.model}/>

            <span class="text-textcolor">Image Size</span>
            <SelectInput className="mb-4" bind:value={appSettings.openaiCompatImage.size}>
                <OptionInput value="1024x1024" >1024x1024</OptionInput>
                <OptionInput value="1536x1024" >1536x1024</OptionInput>
                <OptionInput value="1024x1536" >1024x1536</OptionInput>
                <OptionInput value="512x512" >512x512</OptionInput>
                <OptionInput value="256x256" >256x256</OptionInput>
            </SelectInput>

            <span class="text-textcolor">Quality</span>
            <SelectInput className="mb-4" bind:value={appSettings.openaiCompatImage.quality}>
                <OptionInput value="auto" >Auto</OptionInput>
                <OptionInput value="low" >Low</OptionInput>
                <OptionInput value="medium" >Medium</OptionInput>
                <OptionInput value="high" >High</OptionInput>
            </SelectInput>
        {/if}

        <OtherBotSettingsWaveSpeed {appSettings} />
    </Accordion>
{/if}

{#if submenu === 0 || submenu === -1}
<Accordion name="TTS" styled disabled={submenu !== -1}>
    <CheckInput bind:check={appSettings.ttsAutoSpeech} name="Auto Speech" className="mt-2"/>

    <span class="text-textcolor mt-2">ElevenLabs API key</span>
    <TextInput size="sm" marginBottom bind:value={appSettings.elevenLabKey}/>

    <span class="text-textcolor mt-2">VOICEVOX URL</span>
    <TextInput size="sm" marginBottom bind:value={appSettings.voicevoxUrl}/>

    <span class="text-textcolor">OpenAI Key</span>
    <TextInput size="sm" marginBottom bind:value={appSettings.openAIKey}/>

    <span class="text-textcolor mt-2">NovelAI API key</span>
    <TextInput size="sm" marginBottom placeholder="pst-..." bind:value={appSettings.NAIApiKey}/>

    <span class="text-textcolor">Huggingface Key</span>
    <TextInput size="sm" marginBottom bind:value={appSettings.huggingfaceKey} placeholder="hf_..."/>

    <span class="text-textcolor">fish-speech API Key</span>
    <TextInput size="sm" marginBottom bind:value={appSettings.fishSpeechKey}/>

</Accordion>
{/if}

{#if submenu === 1 || submenu === -1}
<Accordion name={m.emotionImage()} styled disabled={submenu !== -1}>
    <span class="text-textcolor mt-2">{m.emotionMethod()}</span>

    <SelectInput className="mt-2 mb-4" bind:value={appSettings.emotionProcesser}>
        <OptionInput value="submodel" >Ax. Model</OptionInput>
        <OptionInput value="embedding" >MiniLM-L6-v2</OptionInput>
    </SelectInput>
</Accordion>
{/if}

