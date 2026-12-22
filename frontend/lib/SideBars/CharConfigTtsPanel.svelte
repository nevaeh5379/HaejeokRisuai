<script lang="ts">
  import * as m from "src/paraglide/messages";
  import { MobileGUI } from "../../ts/core/stores.svelte";
  import { selectSingleFile } from "../../ts/util/util";
  import { saveImage as saveAsset } from "../../ts/storage/files/assetPersistence";
  import {
    getElevenTTSVoices,
    getWebSpeechTTSVoices,
    getVOICEVOXVoices,
    oaiVoices,
    getNovelAIVoices,
  } from "src/ts/process/tts/tts";
  import {
    loadFishSpeechModels,
    type CharacterConfigData,
    type FishSpeechModel,
  } from "./charConfigHelpers";
  import Check from "../UI/GUI/CheckInput.svelte";
  import TextInput from "../UI/GUI/TextInput.svelte";
  import NumberInput from "../UI/GUI/NumberInput.svelte";
  import TextAreaInput from "../UI/GUI/TextAreaInput.svelte";
  import Button from "../UI/GUI/Button.svelte";
  import SelectInput from "../UI/GUI/SelectInput.svelte";
  import OptionInput from "../UI/GUI/OptionInput.svelte";
  import SliderInput from "../UI/GUI/SliderInput.svelte";

  interface Props {
    config: CharacterConfigData;
    fishSpeechKey: string;
    hideApiKey: boolean;
  }

  let { config, fishSpeechKey, hideApiKey }: Props = $props();
  let fishSpeechModels = $state<FishSpeechModel[]>([]);

  /**
   * Loads available Fish Speech models for the configured API key.
   * 설정된 API 키에 사용 가능한 Fish Speech 모델을 불러옵니다.
   */
  async function getFishSpeechModels(): Promise<void> {
    fishSpeechModels = await loadFishSpeechModels(fishSpeechKey);
  }
</script>

{#if config.type === "character"}
  {#if !$MobileGUI}
    <h2 class="mb-2 text-2xl font-bold mt-2">TTS</h2>
  {/if}
  <span class="text-textcolor">{m.provider()}</span>
  <SelectInput
    className="mb-4 mt-2"
    bind:value={config.ttsMode}
    onchange={() => {
      if (config.type === "character") {
        config.ttsSpeech = "";
      }
    }}
  >
    <OptionInput value="">{m.disabled()}</OptionInput>
    <OptionInput value="elevenlab">ElevenLabs</OptionInput>
    <OptionInput value="webspeech">Web Speech</OptionInput>
    <OptionInput value="VOICEVOX">VOICEVOX</OptionInput>
    <OptionInput value="openai">OpenAI</OptionInput>
    <OptionInput value="novelai">NovelAI</OptionInput>
    <OptionInput value="huggingface">Huggingface</OptionInput>
    <OptionInput value="vits">VITS</OptionInput>
    <OptionInput value="gptsovits">GPT-SoVITS</OptionInput>
    <OptionInput value="fishspeech">fish-speech</OptionInput>
  </SelectInput>

  {#if config.ttsMode === "webspeech"}
    {#if !speechSynthesis}
      <span class="text-textcolor">
        Web Speech isn't supported in your browser or OS
      </span>
    {:else}
      <span class="text-textcolor">{m.Speech()}</span>
      <SelectInput className="mb-4 mt-2" bind:value={config.ttsSpeech}>
        <OptionInput value="">Auto</OptionInput>
        {#each getWebSpeechTTSVoices() as voice (voice)}
          <OptionInput value={voice}>{voice}</OptionInput>
        {/each}
      </SelectInput>
      {#if config.ttsSpeech !== ""}
        <span class="text-red-400 text-sm">
          If you do not set it to Auto, it may not work properly when
          importing from another OS or browser.
        </span>
      {/if}
    {/if}
  {:else if config.ttsMode === "elevenlab"}
    <span class="text-sm mb-2 text-textcolor2">
      Please set the ElevenLabs API key in "global Settings → Bot Settings →
      Others → ElevenLabs API key"
    </span>
    {#await getElevenTTSVoices() then voices}
      <span class="text-textcolor">{m.Speech()}</span>
      <SelectInput className="mb-4 mt-2" bind:value={config.ttsSpeech}>
        <OptionInput value="">Unset</OptionInput>
        {#each voices as voice (voice.voice_id)}
          <OptionInput value={voice.voice_id}>{voice.name}</OptionInput>
        {/each}
      </SelectInput>
    {/await}
  {:else if config.ttsMode === "VOICEVOX"}
    <span class="text-textcolor">Speaker</span>
    <SelectInput
      className="mb-4 mt-2"
      bind:value={config.voicevoxConfig.speaker}
    >
      {#await getVOICEVOXVoices() then voices}
        {#each voices as voice (voice.list ?? voice.name)}
          <OptionInput
            value={voice.list ?? ""}
            selected={config.voicevoxConfig.speaker === voice.list}
          >
            {voice.name}
          </OptionInput>
        {/each}
      {/await}
    </SelectInput>
    {#if config.voicevoxConfig.speaker}
      <span class="text=neutral-200">Style</span>
      <SelectInput className="mb-4 mt-2" bind:value={config.ttsSpeech}>
        {#each JSON.parse(config.voicevoxConfig.speaker) as styles (styles.id)}
          <OptionInput
            value={styles.id}
            selected={config.ttsSpeech === styles.id}
          >
            {styles.name}
          </OptionInput>
        {/each}
      </SelectInput>
    {/if}
    <span class="text-textcolor">Speed scale</span>
    <NumberInput
      size="sm"
      marginBottom
      bind:value={config.voicevoxConfig.SPEED_SCALE}
    />

    <span class="text-textcolor">Pitch scale</span>
    <NumberInput
      size="sm"
      marginBottom
      bind:value={config.voicevoxConfig.PITCH_SCALE}
    />

    <span class="text-textcolor">Volume scale</span>
    <NumberInput
      size="sm"
      marginBottom
      bind:value={config.voicevoxConfig.VOLUME_SCALE}
    />

    <span class="text-textcolor">Intonation scale</span>
    <NumberInput
      size="sm"
      marginBottom
      bind:value={config.voicevoxConfig.INTONATION_SCALE}
    />
    <span class="text-sm mb-2 text-textcolor2">
      To use VOICEVOX, you need to run a colab and put the localtunnel URL
      in "Settings → Other Bots".
      https://colab.research.google.com/drive/1tyeXJSklNfjW-aZJAib1JfgOMFarAwze
    </span>
  {:else if config.ttsMode === "novelai"}
    {#if config.naittsConfig}
      {@const naittsConfig = config.naittsConfig}
      <span class="text-textcolor">Custom Voice Seed</span>
      <Check bind:check={naittsConfig.customvoice} />
      {#if !naittsConfig.customvoice}
        <span class="text-textcolor">Voice</span>
        <SelectInput className="mb-4 mt-2" bind:value={naittsConfig.voice}>
          {#await getNovelAIVoices() then voices}
            {#each voices as voiceGroup (voiceGroup.gender)}
              <optgroup
                label={voiceGroup.gender}
                class="bg-darkbg appearance-none"
              >
                {#each voiceGroup.voices as voice (voice)}
                  <OptionInput
                    value={voice}
                    selected={naittsConfig.voice === voice}
                  >
                    {voice}
                  </OptionInput>
                {/each}
              </optgroup>
            {/each}
          {/await}
        </SelectInput>
      {:else}
        <span class="text-textcolor">Voice</span>
        <TextInput size="sm" bind:value={naittsConfig.voice} />
      {/if}
      <span class="text-textcolor">Version</span>
      <SelectInput className="mb-4 mt-2" bind:value={naittsConfig.version}>
        <OptionInput value="v1">v1</OptionInput>
        <OptionInput value="v2">v2</OptionInput>
      </SelectInput>
    {/if}
  {:else if config.ttsMode === "openai"}
    {#if config.oaiTTSConfig}
      {@const oaiTTSConfig = config.oaiTTSConfig}
      <span class="text-textcolor">Voice</span>
      {#if !oaiTTSConfig.enabled}
        <SelectInput className="mb-4 mt-2" bind:value={config.oaiVoice}>
          <OptionInput value="">Unset</OptionInput>
          {#each oaiVoices as voice (voice)}
            <OptionInput value={voice}>{voice}</OptionInput>
          {/each}
        </SelectInput>
      {:else}
        <TextInput
          className="mb-4 mt-2"
          bind:value={oaiTTSConfig.voice}
          placeholder={config.oaiVoice || "alloy"}
        />
      {/if}

      <span class="text-textcolor">
        Advanced (OpenAI-compatible endpoint)
      </span>
      <Check bind:check={oaiTTSConfig.enabled} />

      {#if oaiTTSConfig.enabled}
        <span class="text-textcolor">Base URL</span>
        <TextInput
          className="mb-4 mt-2"
          bind:value={oaiTTSConfig.baseURL}
          placeholder="https://api.openai.com/v1"
        />

        <span class="text-textcolor">API Key (overrides global)</span>
        <TextInput
          className="mb-4 mt-2"
          hideText={hideApiKey}
          bind:value={oaiTTSConfig.apiKey}
          placeholder="Leave empty to use global OpenAI API key"
        />

        <span class="text-textcolor">Model</span>
        <TextInput
          className="mb-4 mt-2"
          bind:value={oaiTTSConfig.model}
          placeholder="tts-1"
        />

        <span class="text-textcolor">Response Format</span>
        <SelectInput className="mb-4 mt-2" bind:value={oaiTTSConfig.format}>
          <OptionInput value="mp3">mp3</OptionInput>
          <OptionInput value="opus">opus</OptionInput>
          <OptionInput value="aac">aac</OptionInput>
          <OptionInput value="flac">flac</OptionInput>
          <OptionInput value="wav">wav</OptionInput>
          <OptionInput value="pcm">pcm</OptionInput>
        </SelectInput>
      {/if}
    {/if}
  {:else if config.ttsMode === "huggingface"}
    <span class="text-textcolor">Model</span>
    <TextInput className="mb-4 mt-2" bind:value={config.hfTTS.model} />

    <span class="text-textcolor">Language</span>
    <TextInput
      className="mb-4 mt-2"
      bind:value={config.hfTTS.language}
      placeholder="en"
    />
  {:else if config.ttsMode === "vits"}
    {#if config.vits}
      <span class="text-textcolor">
        {config.vits.name ?? "Unnamed VitsModel"}
      </span>
    {:else}
      <span class="text-textcolor">No Model</span>
    {/if}
    <Button
      onclick={async () => {
        const { registerOnnxModel } =
          await import("src/ts/process/models/transformers");
        const model = await registerOnnxModel();
        if (model && config.type === "character") {
          config.vits = model;
        }
      }}
    >
      {m.selectModel()}
    </Button>
  {:else if config.ttsMode === "gptsovits"}
    {#if config.gptSoVitsConfig}
      {@const gptSoVitsConfig = config.gptSoVitsConfig}
      <span class="text-textcolor">Volume</span>
      <SliderInput
        min={0.0}
        max={1.0}
        step={0.01}
        fixed={2}
        bind:value={gptSoVitsConfig.volume}
      />
      <span class="text-textcolor">URL</span>
      <TextInput className="mb-4 mt-2" bind:value={gptSoVitsConfig.url} />

      <span class="text-textcolor">Use Auto Path</span>
      <Check bind:check={gptSoVitsConfig.use_auto_path} />

      {#if !gptSoVitsConfig.use_auto_path}
        <span class="text-textcolor">
          Reference Audio Path (e.g.
          C:/Users/user/Downloads/GPT-SoVITS-v2-240821)
        </span>
        <TextInput
          className="mb-4 mt-2"
          bind:value={gptSoVitsConfig.ref_audio_path}
        />
      {/if}

      <span class="text-textcolor">Use Long Audio</span>
      <Check bind:check={gptSoVitsConfig.use_long_audio} />

      <span class="text-textcolor">
        Reference Audio Data (3~10s audio file)
      </span>
      <Button
        onclick={async () => {
          const audio = await selectSingleFile([
            "wav",
            "ogg",
            "aac",
            "mp3",
          ]);
          if (!audio) {
            return null;
          }
          const saveId = await saveAsset(audio.data);
          gptSoVitsConfig.ref_audio_data = {
            fileName: audio.name,
            assetId: saveId,
          };
        }}
        className="h-10"
      >
        {#if gptSoVitsConfig.ref_audio_data.assetId === ""}
          {m.selectFile()}
        {:else}
          {gptSoVitsConfig.ref_audio_data.fileName}
        {/if}
      </Button>
      <span class="text-textcolor">Text Language</span>
      <SelectInput
        className="mb-4 mt-2"
        bind:value={gptSoVitsConfig.text_lang}
      >
        <OptionInput value="auto">Multi-language Mixed</OptionInput>
        <OptionInput value="auto_yue">
          Multi-language Mixed (Cantonese)
        </OptionInput>
        <OptionInput value="en">English</OptionInput>
        <OptionInput value="zh">Chinese-English Mixed</OptionInput>
        <OptionInput value="ja">Japanese-English Mixed</OptionInput>
        <OptionInput value="yue">Cantonese-English Mixed</OptionInput>
        <OptionInput value="ko">Korean-English Mixed</OptionInput>
        <OptionInput value="all_zh">Chinese</OptionInput>
        <OptionInput value="all_ja">Japanese</OptionInput>
        <OptionInput value="all_yue">Cantonese</OptionInput>
        <OptionInput value="all_ko">Korean</OptionInput>
      </SelectInput>

      {#if !gptSoVitsConfig.use_long_audio}
        <span class="text-textcolor">Use Reference Audio Script</span>
        <Check bind:check={gptSoVitsConfig.use_prompt} />
      {/if}

      {#if gptSoVitsConfig.use_prompt && !gptSoVitsConfig.use_long_audio}
        <span class="text-textcolor">Reference Audio Script</span>
        <TextAreaInput
          className="mb-4 mt-2"
          bind:value={gptSoVitsConfig.prompt}
        />
      {/if}

      <span class="text-textcolor">Reference Audio Language</span>
      <SelectInput
        className="mb-4 mt-2"
        bind:value={gptSoVitsConfig.prompt_lang}
      >
        <OptionInput value="auto">Multi-language Mixed</OptionInput>
        <OptionInput value="auto_yue">
          Multi-language Mixed (Cantonese)
        </OptionInput>
        <OptionInput value="en">English</OptionInput>
        <OptionInput value="zh">Chinese-English Mixed</OptionInput>
        <OptionInput value="ja">Japanese-English Mixed</OptionInput>
        <OptionInput value="yue">Cantonese-English Mixed</OptionInput>
        <OptionInput value="ko">Korean-English Mixed</OptionInput>
        <OptionInput value="all_zh">Chinese</OptionInput>
        <OptionInput value="all_ja">Japanese</OptionInput>
        <OptionInput value="all_yue">Cantonese</OptionInput>
        <OptionInput value="all_ko">Korean</OptionInput>
      </SelectInput>
      <span class="text-textcolor">Top P</span>
      <SliderInput
        min={0.0}
        max={1.0}
        step={0.05}
        fixed={2}
        bind:value={gptSoVitsConfig.top_p}
      />

      <span class="text-textcolor">Temperature</span>
      <SliderInput
        min={0.0}
        max={1.0}
        step={0.05}
        fixed={2}
        bind:value={gptSoVitsConfig.temperature}
      />

      <span class="text-textcolor">Speed</span>
      <SliderInput
        min={0.6}
        max={1.65}
        step={0.05}
        fixed={2}
        bind:value={gptSoVitsConfig.speed}
      />

      <span class="text-textcolor">Top K</span>
      <SliderInput
        min={1}
        max={100}
        step={1}
        bind:value={gptSoVitsConfig.top_k}
      />

      <span class="text-textcolor">Text Split Method</span>
      <SelectInput
        className="mb-4 mt-2"
        bind:value={gptSoVitsConfig.text_split_method}
      >
        <OptionInput value="cut0">Cut 0 (No splitting)</OptionInput>
        <OptionInput value="cut1">
          Cut 1 (Split every 4 sentences)
        </OptionInput>
        <OptionInput value="cut2">
          Cut 2 (Split every 50 characters)
        </OptionInput>
        <OptionInput value="cut3">
          Cut 3 (Split by Chinese periods)
        </OptionInput>
        <OptionInput value="cut4">
          Cut 4 (Split by English periods)
        </OptionInput>
        <OptionInput value="cut5">
          Cut 5 (Split by various punctuation marks)
        </OptionInput>
      </SelectInput>
    {/if}
  {:else if config.ttsMode === "fishspeech"}
    {#if config.fishSpeechConfig}
      {@const fishSpeechConfig = config.fishSpeechConfig}
      {#await getFishSpeechModels()}
        <span class="text-textcolor">Loading...</span>
      {:then}
        <span class="text-textcolor">Model</span>
        <SelectInput
          className="mb-4 mt-2"
          bind:value={fishSpeechConfig.model._id}
        >
          <OptionInput value="">Not selected</OptionInput>
          {#each fishSpeechModels as model (model._id)}
            <OptionInput value={model._id}>
              <div class="flex items-center">
                <span>{model.title}</span>
                <span class="text-sm text-textcolor2">
                  {model.description}
                </span>
              </div>
            </OptionInput>
          {/each}
        </SelectInput>
      {:catch}
        <span class="text-textcolor">
          An error occurred while fetching the models.
        </span>
      {/await}

      <span class="text-textcolor">Chunk Length</span>
      <NumberInput
        className="mb-4 mt-2"
        bind:value={fishSpeechConfig.chunk_length}
      />

      <span class="mt-2 text-textcolor">Normalize</span>
      <Check
        className="mb-4 mt-2"
        bind:check={fishSpeechConfig.normalize}
      />
    {/if}
  {/if}
  {#if config.ttsMode}
    <div class="flex items-center mt-2">
      <Check
        bind:check={config.ttsReadOnlyQuoted}
        name={m.ttsReadOnlyQuoted()}
      />
    </div>
  {/if}
{/if}
