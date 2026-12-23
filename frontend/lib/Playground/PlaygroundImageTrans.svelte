<script lang="ts">
    import * as m from "src/paraglide/messages";
    import TextInput from "../UI/GUI/TextInput.svelte";
    import TextAreaInput from "../UI/GUI/TextAreaInput.svelte";
    import Button from "../UI/GUI/Button.svelte";
    import { selectSingleFile } from "src/ts/util/util";
    import { requestChatData } from "src/ts/process/request/chatRequestOrchestrator";
    import { alertError } from "src/ts/gui/alert";
    import SelectInput from "../UI/GUI/SelectInput.svelte";
    import NumberInput from "../UI/GUI/NumberInput.svelte";
    import { onDestroy } from "svelte";
    import {
        AUTO_PROMPT,
        IMAGE_FILE_EXTENSIONS,
        MANUAL_PROMPT,
        appendManualEntry,
        buildImageTranslationRequest,
        captureImageData,
        createFileObjectUrl,
        drawImageToCanvas,
        formatAutoOutput,
        parseManualTranslation,
        parseStoredEntries,
        renderImageTrans,
        startSelection,
        updateSelection,
        type ImageTransMode,
    } from "./PlaygroundImageTransHelpers";

    let mode: ImageTransMode = $state("auto");
    let fontSize = $state(0);
    let selLang = $state("en");
    let prompt = $state(AUTO_PROMPT);
    let canvas: HTMLCanvasElement | undefined = $state();
    let inputImage: HTMLImageElement | undefined = $state();
    let inputImageObjectUrl: string | null = null;
    let output = $state("");
    let loading = $state(false);
    let fontFamily = $state("Arial");
    let selection: HTMLDivElement | undefined = $state();
    let mouseDown = false;

    async function selectFile(): Promise<void> {
        const file = await selectSingleFile(IMAGE_FILE_EXTENSIONS);
        if (!file) {
            loading = false;
            return;
        }
        if (!canvas || !canvas.getContext("2d")) {
            void alertError("Failed to create canvas context");
            return;
        }
        const img = new Image();
        inputImage = img;
        if (inputImageObjectUrl) {
            URL.revokeObjectURL(inputImageObjectUrl);
        }
        const objectUrl = createFileObjectUrl(file.data);
        inputImageObjectUrl = objectUrl;
        img.src = objectUrl;
        try {
            await img.decode();
        } catch (error) {
            if (inputImageObjectUrl === objectUrl) {
                URL.revokeObjectURL(objectUrl);
                inputImageObjectUrl = null;
            }
            throw error;
        }
        canvas.width = img.width;
        canvas.height = img.height;
        if (!drawImageToCanvas(canvas, img)) {
            void alertError("Failed to create canvas context");
            return;
        }
        output = "";
    }

    async function imageTranslate(): Promise<void> {
        if (loading) {
            return;
        }
        loading = true;
        try {
            if (mode === "auto") {
                await selectFile();
            }
            if (!canvas) {
                return;
            }
            const capture = captureImageData(mode, canvas, inputImage, selection);
            if (!capture.ok) {
                void alertError(capture.message);
                return;
            }
            const response = await requestChatData(
                buildImageTranslationRequest({
                    prompt,
                    selLang,
                    dataUrl: capture.dataUrl,
                    mode,
                }),
                "translate",
            );
            if (response.type === "streaming" || response.type === "multiline") {
                void alertError("This model is not supported in the playground");
                return;
            }
            if (response.type !== "success") {
                void alertError(response.result);
            }
            if (mode === "manual") {
                const parsed = parseManualTranslation(response.result);
                const entries = appendManualEntry(
                    parseStoredEntries(output),
                    parsed,
                    capture.bounds,
                    fontSize,
                );
                output = JSON.stringify(entries, null, 2);
                render();
                return;
            }
            output = formatAutoOutput(response.result);
            render();
        } catch (error) {
            void alertError(JSON.stringify(error));
        } finally {
            loading = false;
        }
    }

    function render(): void {
        renderImageTrans(canvas, inputImage, output, fontFamily);
    }

    $effect(() => {
        if (mode === "auto") {
            prompt = AUTO_PROMPT;
        } else {
            prompt = MANUAL_PROMPT;
        }
        render();
    });

    onDestroy(() => {
        if (inputImageObjectUrl) {
            URL.revokeObjectURL(inputImageObjectUrl);
            inputImageObjectUrl = null;
        }
    });
</script>

<SelectInput bind:value={mode} className="w-1/2">
    <option value="auto">auto</option>
    <option value="manual">manual</option>
</SelectInput>

<span class="text-textcolor text-lg mt-4">{m.destinationLanguage()}</span>
<TextInput bind:value={selLang} />

<span class="text-textcolor text-lg mt-4">{m.prompt()}</span>
<TextAreaInput bind:value={prompt} />

<span class="text-textcolor text-lg mt-4">{m.font()}</span>
<TextInput bind:value={fontFamily} />

<span class="text-textcolor text-lg mt-4">fontSize</span>
<NumberInput bind:value={fontSize} />

{#if mode === "manual"}
    <Button className="mt-4" onclick={selectFile}>
        {m.image()}
    </Button>
{/if}

<Button className="mt-4" onclick={() => void imageTranslate()}>
    {loading ? "loading" : m.imageTranslation()}
</Button>

{#if output}
    <span class="text-textcolor text-lg mt-4">JSON</span>
    <TextAreaInput bind:value={output} className="overflow-x-auto" onchange={render} />
{/if}

<div class="relative mt-2">
    <canvas
        bind:this={canvas}
        class:blur-effect={loading && mode === "auto"}
        onpointerdown={(e) => {
            if (mode === "manual" && canvas && selection) {
                mouseDown = true;
                startSelection(canvas, selection, e.clientX, e.clientY);
            }
        }}
        onpointermove={(e) => {
            if (mode === "manual" && mouseDown && canvas && selection) {
                updateSelection(canvas, selection, e.clientX, e.clientY);
            }
        }}
        onpointerup={() => {
            if (mode === "manual") {
                mouseDown = false;
            }
        }}
    ></canvas>
    <div
        bind:this={selection}
        class="absolute top-0 left-0 w-0 h-0 pointer-events-none z-10 opacity-50 bg-blue-500"
        class:backdrop-blur={loading && mode === "manual"}
    ></div>
</div>

<style>
    .blur-effect {
        filter: blur(5px);
        animation: blur-animation 1s infinite alternate;
    }
    .backdrop-blur {
        backdrop-filter: blur(5px);
        animation: backdrop-blur-animation 1s infinite alternate;
        transition: background-color 0.3s ease;
    }
    @keyframes blur-animation {
        0% {
            filter: blur(5px);
        }
        50% {
            filter: blur(10px);
        }
        100% {
            filter: blur(5px);
        }
    }
    @keyframes backdrop-blur-animation {
        0% {
            backdrop-filter: blur(5px);
            background-color: rgb(59 130 246 / 50%);
        }
        50% {
            backdrop-filter: blur(10px);
            background-color: rgb(59 130 246 / 70%);
        }
        100% {
            backdrop-filter: blur(5px);
            background-color: rgb(59 130 246 / 50%);
        }
    }
</style>
