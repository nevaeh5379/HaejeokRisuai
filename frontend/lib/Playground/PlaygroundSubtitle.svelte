<script lang="ts">
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import * as m from "src/paraglide/messages";
    import TextInput from "../UI/GUI/TextInput.svelte";
    import TextAreaInput from "../UI/GUI/TextAreaInput.svelte";
    import Button from "../UI/GUI/Button.svelte";
    import { getModelInfo } from "src/ts/model/modellist";
    import { requestChatData } from "src/ts/process/request/chatRequestOrchestrator";
    import { selectFileByDom, selectSingleFile } from "src/ts/util/util";
    import { alertError } from "src/ts/gui/alert";
    import { risuChatParser } from "src/ts/parser/parser.svelte";
    import { getLanguageCodes } from "src/ts/core/globalApi.svelte";
    import SelectInput from "../UI/GUI/SelectInput.svelte";
    import OptionInput from "../UI/GUI/OptionInput.svelte";
    import {
        LLM_MODE_PROMPT,
        MEDIA_FILE_EXTENSIONS,
        buildMediaDataUrl,
        buildMediaMultimodal,
        convertTransToObj,
        convertWebVTTtoObj,
        downloadSubtitle,
        encodeVideoToMp3File,
        ensureClosingFence,
        ensureVideoHasDuration,
        extractLatestCodeBlock,
        getPromptForMode,
        getVideoDuration,
        isVideoExtension,
        getFileExtension,
        loadActivePresetSummary,
        makeWebVtt,
        mergeSubtitleSettings,
        playSendSound,
        readStreamingText,
        supportsAudioAndVideo,
        supportsStreaming,
        toAudioWavDataUrl,
        toVttDataUrl,
        transcribeLocally,
        transcribeWithOpenAI,
        type SubtitleMode,
        type TranscribeObj,
    } from "./PlaygroundSubtitleHelpers";

    const settingsKeys = ["language", "openAIKey", "useStreaming"] as const;
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(settingsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(settingsKeys);
        },
    });
    const settings = $derived(mergeSubtitleSettings(settingsQuery.data));
    const presetQuery = createSqlQuery({
        domains: ["preset"],
        query: async () => {
            const sql = await getSqlStorage();
            return loadActivePresetSummary(sql);
        },
    });

    let selLang = $state("en");
    let langHydrated = false;
    $effect(() => {
        if (langHydrated || settingsQuery.data == null) return;
        langHydrated = true;
        if (settings.language) selLang = settings.language;
    });
    let prompt = $state(LLM_MODE_PROMPT);
    let modelInfo = $derived(getModelInfo(presetQuery.data?.settings.aiModel));
    let outputText = $state("");
    let fileB64 = $state("");
    let vttB64 = $state("");
    let vobj: TranscribeObj[] = $state([]);
    let mode: SubtitleMode = $state("llm");
    let sourceLang: string | null = $state(null);

    async function requestStreamingTranslation(
        content: string,
    ): Promise<string | null> {
        const response = await requestChatData(
            {
                formated: [
                    {
                        role: "user",
                        content,
                    },
                ],
                bias: {},
                useStreaming: true,
            },
            "model",
        );
        if (response.type === "multiline") {
            void alertError(response.result[0][1]);
            return null;
        }
        if (response.type !== "streaming") {
            void alertError(response.result);
            return null;
        }
        return readStreamingText(response.result.getReader(), outputText);
    }

    async function runLLMMode(): Promise<void> {
        outputText = "Loading...\n\n";
        const file = await selectSingleFile(MEDIA_FILE_EXTENSIONS);
        if (!file) {
            outputText = "";
            return;
        }
        fileB64 = buildMediaDataUrl(file);
        const media = buildMediaMultimodal(file);
        let time = "";
        if (prompt.includes("{{slot::time}}")) {
            time = await getVideoDuration(fileB64);
        }
        const content = risuChatParser(prompt)
            .replace(/{{slot}}/g, selLang)
            .replace(/{{slot::time}}/g, time);
        const response = await requestChatData(
            {
                formated: [
                    {
                        role: "user",
                        content,
                        multimodals: [media],
                    },
                ],
                bias: {},
                useStreaming: true,
            },
            "model",
        );
        if (response.type === "multiline") {
            void alertError(response.result[0][1]);
            return;
        }
        if (response.type !== "streaming") {
            void alertError(response.result);
            return;
        }
        outputText = await readStreamingText(
            response.result.getReader(),
            outputText,
        );
        const latest = extractLatestCodeBlock(outputText);
        vobj = convertTransToObj(latest);
        outputText = makeWebVtt(vobj);
        vttB64 = toVttDataUrl(outputText);
        playSendSound();
    }

    async function runWhisperMode(): Promise<void> {
        outputText = "Loading...\n\n";
        const files = await selectFileByDom(MEDIA_FILE_EXTENSIONS);
        const file = files?.[0];
        if (!file) {
            outputText = "";
            return;
        }
        let requestFile: File = file;
        if (isVideoExtension(getFileExtension(file.name))) {
            if (!(await ensureVideoHasDuration(file))) {
                void alertError("This video does not have a duration");
                return;
            }
            outputText = "Converting video to audio...\n\n";
            requestFile = await encodeVideoToMp3File(file, (text) => {
                outputText = text;
            });
            outputText = "Transcribing audio...\n\n";
        }
        if (mode === "whisperLocal") {
            try {
                outputText = await transcribeLocally(requestFile, sourceLang, (text) => {
                    outputText = text;
                });
                console.log(outputText);
            } catch (error) {
                void alertError(JSON.stringify(error));
                outputText = "";
                return;
            }
        } else {
            const sql = await getSqlStorage();
            const openAIKey = (await sql.setting.get("openAIKey")) ?? "";
            outputText = await transcribeWithOpenAI(requestFile, openAIKey);
        }
        const content = risuChatParser(prompt)
            .replace(/{{slot}}/g, selLang)
            .replace(/{{slot::data}}/g, outputText);
        const streamed = await requestStreamingTranslation(content);
        if (streamed === null) {
            return;
        }
        outputText = ensureClosingFence(streamed);
        const latest = extractLatestCodeBlock(outputText);
        const fileBuffer = await file.arrayBuffer();
        outputText = latest;
        vttB64 = toVttDataUrl(outputText);
        fileB64 = toAudioWavDataUrl(fileBuffer);
        vobj = convertWebVTTtoObj(outputText);
        playSendSound();
    }
</script>

<h2 class="text-4xl text-textcolor my-6 font-black relative">{m.subtitles()}</h2>

{#if mode === "whisperLocal"}
    <span class="text-textcolor text-lg mt-4">{m.sourceLanguage()}</span>
    <SelectInput value={sourceLang === null ? "auto" : sourceLang}>
        <OptionInput value="auto">Auto</OptionInput>
        {#each getLanguageCodes() as lang (lang.code)}
            <OptionInput value={lang.code}>{lang.name}</OptionInput>
        {/each}
    </SelectInput>
{/if}

<span class="text-textcolor text-lg mt-4">{m.destinationLanguage()}</span>
<TextInput bind:value={selLang} />

<span class="text-textcolor text-lg mt-4">{m.prompt()}</span>
<TextAreaInput bind:value={prompt} />

<span class="text-textcolor text-lg mt-4">{m.type()}</span>
<SelectInput bind:value={mode} onchange={() => { prompt = getPromptForMode(mode); }}>
    <OptionInput value="llm">LLM</OptionInput>
    <OptionInput value="whisper">Whisper</OptionInput>
    <OptionInput value="whisperLocal">Whisper Local</OptionInput>
</SelectInput>

{#if !supportsAudioAndVideo(modelInfo) && mode === "llm"}
    <span class="text-draculared text-lg mt-4">{m.subtitlesWarning1()}</span>
{/if}
{#if !supportsStreaming(modelInfo, settings)}
    <span class="text-draculared text-lg mt-4">{m.subtitlesWarning2()}</span>
{/if}
{#if !("gpu" in navigator) && mode === "whisperLocal"}
    <span class="text-draculared text-lg mt-4">{m.noWebGPU()}</span>
{/if}

{#if !outputText}
    <Button
        className="mt-4"
        onclick={async () => {
            if (mode === "llm") {
                await runLLMMode();
            }
            if (mode === "whisper" || mode === "whisperLocal") {
                await runWhisperMode();
            }
        }}
    >
        {m.run()}
    </Button>
{:else if vttB64 && fileB64}
    <details class="mt-4">
        <pre>{outputText}</pre>
    </details>
{:else}
    <pre>{outputText}</pre>
{/if}

{#if vttB64 && fileB64}
    <div class="mt-4">
        {#key vttB64}
            <video controls src={fileB64} class="w-full">
                <track default kind="captions" src={vttB64} srclang="en" />
            </video>
        {/key}
    </div>

    <span class="text-textcolor text-lg mt-4">{m.download()}</span>

    <Button
        className="mt-4"
        onclick={() => {
            outputText = "";
            fileB64 = "";
            vttB64 = "";
        }}
    >
        {m.reset()}
    </Button>

    <Button
        className="mt-4"
        onclick={async () => {
            await downloadSubtitle(outputText);
        }}
    >
        {m.download()}
    </Button>
{/if}
