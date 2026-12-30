<script lang="ts">
    import { useRootSettingsSave } from "src/ts/setting/settingsSave";
    import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import * as m from "src/paraglide/messages";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import TextAreaInput from "src/lib/UI/GUI/TextAreaInput.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import Accordion from "src/lib/UI/Accordion.svelte";
    import { PlusIcon, TrashIcon, ArrowUp, ArrowDown } from "@lucide/svelte";
    import type { LLMFlags, LLMFormat, LLMTokenizer } from "src/ts/model/types";
    import { v4 } from "uuid";
    import { SvelteSet } from "svelte/reactivity";
    import { z } from "zod";

    let openedModels = new SvelteSet<string>();

    const tokenizerSchema = z.union([
        z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4),
        z.literal(5), z.literal(6), z.literal(7), z.literal(8), z.literal(9),
        z.literal(10), z.literal(11), z.literal(12), z.literal(13), z.literal(14),
        z.literal(15), z.literal(16),
    ]);
    const formatSchema = z.union([
        z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4),
        z.literal(5), z.literal(6), z.literal(7), z.literal(8), z.literal(9),
        z.literal(10), z.literal(11), z.literal(12), z.literal(13), z.literal(14),
        z.literal(15), z.literal(16), z.literal(17), z.literal(18), z.literal(19),
        z.literal(20), z.literal(21), z.literal(22), z.literal(23),
    ]);

    type ButtonClickHandler = (event: MouseEvent & { currentTarget: EventTarget & HTMLButtonElement }) => void;
    type SelectChangeHandler = (event: Event & { currentTarget: EventTarget & HTMLSelectElement }) => void;

    /**
     * Parses a tokenizer select value into a known tokenizer, or `null`.
     * 토크나이저 선택 값을 알려진 토크나이저로 파싱하거나, 알 수 없으면 `null`을 반환함.
     *
     * @param value - Raw select value. 원시 선택 값.
     * @returns Parsed tokenizer, or `null` for an unknown value. 파싱한 토크나이저이며, 알 수 없는 값이면 `null`.
     */
    function parseTokenizerValue(value: string): LLMTokenizer | null {
        const parsed = tokenizerSchema.safeParse(Number(value));
        return parsed.success ? parsed.data : null;
    }

    /**
     * Parses a format select value into a known format, or `null`.
     * 포맷 선택 값을 알려진 포맷으로 파싱하거나, 알 수 없으면 `null`을 반환함.
     *
     * @param value - Raw select value. 원시 선택 값.
     * @returns Parsed format, or `null` for an unknown value. 파싱한 포맷이며, 알 수 없는 값이면 `null`.
     */
    function parseFormatValue(value: string): LLMFormat | null {
        const parsed = formatSchema.safeParse(Number(value));
        return parsed.success ? parsed.data : null;
    }

    /**
     * Builds a move-model button handler that stops event propagation.
     * 이벤트 전파를 막는 모델 이동 버튼 핸들러를 만듭니다.
     *
     * @param index - Model index to move. 이동할 모델 인덱스.
     * @param delta - Offset to move by (-1 or 1). 이동할 오프셋(-1 또는 1).
     * @returns Button handler for the move action. 이동 동작용 버튼 핸들러.
     */
    function moveModelButtonHandler(index: number, delta: -1 | 1): ButtonClickHandler {
        return (event) => {
            event.stopPropagation();
            moveModel(index, delta);
        };
    }

    /**
     * Builds a remove-model button handler that stops event propagation.
     * 이벤트 전파를 막는 모델 제거 버튼 핸들러를 만듭니다.
     *
     * @param index - Model index to remove. 제거할 모델 인덱스.
     * @returns Button handler for the remove action. 제거 동작용 버튼 핸들러.
     */
    function removeModelButtonHandler(index: number): ButtonClickHandler {
        return (event) => {
            event.stopPropagation();
            removeModel(index);
        };
    }

    /**
     * Builds a tokenizer select handler for one model row.
     * 하나의 모델 행에 대한 토크나이저 선택 핸들러를 만듭니다.
     *
     * @param index - Model index to update. 갱신할 모델 인덱스.
     * @returns Select handler persisting a valid tokenizer value. 유효한 토크나이저 값을 저장하는 선택 핸들러.
     */
    function tokenizerChangeHandler(index: number): SelectChangeHandler {
        return (event) => {
            const parsed = parseTokenizerValue(event.currentTarget.value);
            if (parsed !== null) {
                models[index].tokenizer = parsed;
                saveModels();
            }
        };
    }

    /**
     * Builds a format select handler for one model row.
     * 하나의 모델 행에 대한 포맷 선택 핸들러를 만듭니다.
     *
     * @param index - Model index to update. 갱신할 모델 인덱스.
     * @returns Select handler persisting a valid format value. 유효한 포맷 값을 저장하는 선택 핸들러.
     */
    function formatChangeHandler(index: number): SelectChangeHandler {
        return (event) => {
            const parsed = parseFormatValue(event.currentTarget.value);
            if (parsed !== null) {
                models[index].format = parsed;
                saveModels();
            }
        };
    }

    type CustomModel = SettingFields["customModels"][number];

    const settingsKeys = ["customModels"] as const;
    const settingsDefaults = { customModels: [] };
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(settingsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(settingsKeys);
        },
    });
    const settings = $derived({
        ...settingsDefaults,
        ...(settingsQuery.data ?? {}),
    });

    let models = $state<CustomModel[]>([]);
    let modelsInitialized = $state(false);

    $effect(() => {
        if (modelsInitialized || settingsQuery.data == null) return;
        models = structuredClone($state.snapshot(settings.customModels));
        modelsInitialized = true;
    });

    const settingsSave = useRootSettingsSave();

    /**
     * Persists the custom model list to SQL storage.
     * 사용자 정의 모델 목록을 SQL 저장소에 저장함.
     *
     * @param next - Custom models to persist; defaults to the current local list. 저장할 모델 목록이며 기본값은 현재 로컬 목록.
     */
    function saveModels(next: CustomModel[] = models): void {
        const snapshot = $state.snapshot(next);
        settingsSave.set("customModels", snapshot);
    }

    /**
     * Moves a custom model one position up or down.
     * 사용자 정의 모델을 한 칸 위 또는 아래로 이동함.
     *
     * @param index - Current model index. 현재 모델 인덱스.
     * @param delta - Offset to move by (-1 or 1). 이동할 오프셋(-1 또는 1).
     */
    function moveModel(index: number, delta: -1 | 1): void {
        const target = index + delta;
        if (target < 0 || target >= models.length) return;
        const next = [...models];
        [next[index], next[target]] = [next[target], next[index]];
        models = next;
        saveModels(next);
    }

    /**
     * Removes a custom model at the given index.
     * 지정한 인덱스의 사용자 정의 모델을 제거함.
     *
     * @param index - Index to remove. 제거할 인덱스.
     */
    function removeModel(index: number): void {
        const removed = index >= 0 && index < models.length ? models[index] : undefined;
        const next = models.filter((_, i) => i !== index);
        models = next;
        if (removed !== undefined) {
            openedModels.delete(removed.id);
        }
        saveModels(next);
    }

    /**
     * Appends a new blank custom model and persists it.
     * 새 빈 사용자 정의 모델을 추가하고 저장함.
     */
    function addModel(): void {
        const next: CustomModel[] = [
            ...models,
            {
                internalId: "",
                url: "",
                tokenizer: 0,
                format: 0,
                id: 'xcustom:::' + v4(),
                key: "",
                name: "",
                params: "",
                flags: [],
            },
        ];
        models = next;
        saveModels(next);
    }

    /**
     * Toggles a flag on the model at the given index and persists the list.
     * 지정한 인덱스 모델의 플래그를 토글하고 목록을 저장함.
     *
     * @param index - Model index. 모델 인덱스.
     * @param flag - Flag to toggle. 토글할 플래그.
     */
    function toggleFlag(index: number, flag: LLMFlags): void {
        if (index < 0 || index >= models.length) return;
        const target = models[index];
        const flags = target.flags;
        const nextFlags = flags.includes(flag)
            ? flags.filter((f) => f !== flag)
            : [...flags, flag];
        const next = models.map((model, i) =>
            i === index ? { ...model, flags: nextFlags } : model,
        );
        models = next;
        saveModels(next);
    }

    let { noAccordion }:{
        noAccordion?: boolean,
    } = $props()
</script>

{#snippet CustomFlagButton(index:number,name:string,flag:LLMFlags)}
    {@const flags = index >= 0 && index < models.length ? models[index].flags : []}
    <Button className="mt-2" onclick={() => {
        toggleFlag(index, flag)
    }} styled={flags.includes(flag) ? 'primary' : 'outlined'}>
        {name}
    </Button>
{/snippet}

{#snippet mainBody()}
    {#each models as model, index (model.id)}
        <div class="flex flex-col mt-2">
            <button class="hover:bg-selected px-6 py-2 text-lg rounded-t-md border-selected border flex justify-between items-center"
                class:bg-selected={openedModels.has(model.id)}
                class:rounded-b-md={!openedModels.has(model.id)}
                onclick={() => {
                    if (openedModels.has(model.id)) {
                        openedModels.delete(model.id)
                    } else {
                        openedModels.add(model.id)
                    }
                }}
            >
                <span class="text-left">{model.name || "Unnamed"}</span>
                <div class="flex items-center gap-1">
                    <Button size="sm" styled="outlined" onclick={moveModelButtonHandler(index, -1)}>
                        <ArrowUp />
                    </Button>
                    <Button size="sm" styled="outlined" onclick={moveModelButtonHandler(index, 1)}>
                        <ArrowDown />
                    </Button>
                    <Button size="sm" styled="outlined" onclick={removeModelButtonHandler(index)}>
                        <TrashIcon />
                    </Button>
                </div>
            </button>
            {#if openedModels.has(model.id)}
            <div class="flex flex-col border border-selected p-2 rounded-b-md overflow-x-auto">
            <span class="text-textcolor mt-4">{m.name()}</span>
            <TextInput size="sm" bind:value={models[index].name} oninput={() => saveModels()}/>
            <span class="text-textcolor mt-4">{m.proxyRequestModel()}</span>
            <TextInput size="sm" bind:value={models[index].internalId} oninput={() => saveModels()}/>
            <span class="text-textcolor mt-4">URL</span>
            <TextInput size="sm" bind:value={models[index].url} oninput={() => saveModels()}/>
            <span class="text-textcolor mt-4">{m.tokenizer()}</span>
            <SelectInput size="sm" value={models[index].tokenizer.toString()} onchange={tokenizerChangeHandler(index)}>
                <OptionInput value="0">Unknown</OptionInput>
                <OptionInput value="1">tiktokenCl100kBase</OptionInput>
                <OptionInput value="2">tiktokenO200Base</OptionInput>
                <OptionInput value="3">Mistral</OptionInput>
                <OptionInput value="4">Llama</OptionInput>
                <OptionInput value="5">NovelAI</OptionInput>
                <OptionInput value="6">Claude</OptionInput>
                <OptionInput value="7">NovelList</OptionInput>
                <OptionInput value="8">Llama3</OptionInput>
                <OptionInput value="9">Gemma</OptionInput>
                <OptionInput value="10">GoogleCloud</OptionInput>
                <OptionInput value="11">Cohere</OptionInput>
                <OptionInput value="13">DeepSeek</OptionInput>
                <OptionInput value="14">DeepSeek V4</OptionInput>
                <OptionInput value="15">GLM4</OptionInput>
                <OptionInput value="16">GLM5</OptionInput>
            </SelectInput>
            <span class="text-textcolor">{m.format()}</span>
            <SelectInput size="sm" value={models[index].format.toString()} onchange={formatChangeHandler(index)}>
                <OptionInput value="0">OpenAICompatible</OptionInput>
                <OptionInput value="1">OpenAILegacyInstruct</OptionInput>
                <OptionInput value="2">Anthropic</OptionInput>
                <OptionInput value="3">AnthropicLegacy</OptionInput>
                <OptionInput value="4">Mistral</OptionInput>
                <OptionInput value="5">GoogleCloud</OptionInput>
                <OptionInput value="6">VertexAIGemini</OptionInput>
                <OptionInput value="7">NovelList</OptionInput>
                <OptionInput value="8">Cohere</OptionInput>
                <OptionInput value="9">NovelAI</OptionInput>
                <OptionInput value="11">OobaLegacy</OptionInput>
                <OptionInput value="13">Ooba</OptionInput>
                <OptionInput value="14">Kobold</OptionInput>
                <OptionInput value="17">AWSBedrockClaude</OptionInput>
                <OptionInput value="18">OpenAIResponseAPI</OptionInput>
            </SelectInput>
            <span class="text-textcolor">{m.proxyAPIKey()}</span>
            <TextInput size="sm" bind:value={models[index].key} oninput={() => saveModels()}/>
            <span class="text-textcolor">{m.additionalParams()}</span>
            <TextAreaInput bind:value={models[index].params} onInput={() => saveModels()} placeholder={`temperature=0.7
    max_tokens=2000
    reasoning_effort="high"
    header::anthropic-dangerous-direct-browser-access=true
    stop=json::["</s>", "\\n\\n"]
    frequency_penalty={{none}}`}/>
            <Accordion styled name={m.flags()}>
                {@render CustomFlagButton(index,'hasImageInput', 0)}
                {@render CustomFlagButton(index,'hasImageOutput', 1)}
                {@render CustomFlagButton(index,'hasAudioInput', 2)}
                {@render CustomFlagButton(index,'hasAudioOutput', 3)}
                {@render CustomFlagButton(index,'hasPrefill', 4)}
                {@render CustomFlagButton(index,'hasCache', 5)}
                {@render CustomFlagButton(index,'hasFullSystemPrompt', 6)}
                {@render CustomFlagButton(index,'hasFirstSystemPrompt', 7)}
                {@render CustomFlagButton(index,'hasStreaming', 8)}
                {@render CustomFlagButton(index,'requiresAlternateRole', 9)}
                {@render CustomFlagButton(index,'mustStartWithUserInput', 10)}
                {@render CustomFlagButton(index,'hasVideoInput', 12)}
                {@render CustomFlagButton(index,'OAICompletionTokens', 13)}
                {@render CustomFlagButton(index,'DeveloperRole', 14)}
                {@render CustomFlagButton(index,'geminiThinking', 15)}
                {@render CustomFlagButton(index,'geminiBlockOff', 16)}
                {@render CustomFlagButton(index,'deepSeekPrefix', 17)}
                {@render CustomFlagButton(index,'deepSeekThinkingInput', 18)}
                {@render CustomFlagButton(index,'deepSeekThinkingOutput', 19)}
                {@render CustomFlagButton(index,'noCivilIntegrity', 20)}
                {@render CustomFlagButton(index,'claudeThinking', 21)}
                {@render CustomFlagButton(index,'claudeAdaptiveThinking', 22)}
                {@render CustomFlagButton(index,'claudeXHighEffort', 23)}
                {@render CustomFlagButton(index,'deepSeekThinkingToggle', 24)}
                {@render CustomFlagButton(index,'geminiThinkingLevel', 28)}
                {@render CustomFlagButton(index,'kimiK3PreservedThinking', 29)}
            </Accordion>
                </div>
            {/if}
        </div>
    {/each}
    <div class="flex flex-col mt-2">
        <button class="hover:bg-selected px-6 py-2 text-lg rounded-md border-selected border flex justify-center items-center cursor-pointer" onclick={() => {
            addModel()
        }}>
            <PlusIcon />
        </button>
    </div>
    
{/snippet}


{#if noAccordion}
    {@render mainBody()}
{:else}
    <Accordion styled name={m.customModels()} className="overflow-x-auto">
        {@render mainBody()}
    </Accordion>

{/if}
