<script lang="ts">
    import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { language } from "src/lang";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import TextAreaInput from "src/lib/UI/GUI/TextAreaInput.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import Accordion from "src/lib/UI/Accordion.svelte";
    import { PlusIcon, TrashIcon, ArrowUp, ArrowDown } from "@lucide/svelte";
    import type { LLMFlags, LLMFormat, LLMTokenizer } from "src/ts/model/types";
    import { v4 } from "uuid";

    let openedModels = $state(new Set<string>());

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

    /**
     * Persists the custom model list to SQL storage.
     * 사용자 정의 모델 목록을 SQL 저장소에 저장합니다.
     *
     * @param next - Custom models to persist; defaults to the current local list. 저장할 모델 목록이며 기본값은 현재 로컬 목록입니다.
     */
    async function saveModels(next: CustomModel[] = models): Promise<void> {
        const snapshot = $state.snapshot(next);
        const sql = await getSqlStorage();
        await sql.setting.set("customModels", snapshot);
    }

    /**
     * Moves a custom model one position up or down.
     * 사용자 정의 모델을 한 칸 위 또는 아래로 이동합니다.
     *
     * @param index - Current model index. 현재 모델 인덱스입니다.
     * @param delta - Offset to move by (-1 or 1). 이동할 오프셋(-1 또는 1)입니다.
     */
    function moveModel(index: number, delta: -1 | 1): void {
        const target = index + delta;
        if (target < 0 || target >= models.length) return;
        const next = [...models];
        [next[index], next[target]] = [next[target], next[index]];
        models = next;
        void saveModels(next);
    }

    /**
     * Removes a custom model at the given index.
     * 지정한 인덱스의 사용자 정의 모델을 제거합니다.
     *
     * @param index - Index to remove. 제거할 인덱스입니다.
     */
    function removeModel(index: number): void {
        const removed = models[index];
        const next = models.filter((_, i) => i !== index);
        models = next;
        if (removed) {
            openedModels.delete(removed.id);
            openedModels = new Set(openedModels);
        }
        void saveModels(next);
    }

    /**
     * Appends a new blank custom model and persists it.
     * 새 빈 사용자 정의 모델을 추가하고 저장합니다.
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
        void saveModels(next);
    }

    /**
     * Toggles a flag on the model at the given index and persists the list.
     * 지정한 인덱스 모델의 플래그를 토글하고 목록을 저장합니다.
     *
     * @param index - Model index. 모델 인덱스입니다.
     * @param flag - Flag to toggle. 토글할 플래그입니다.
     */
    function toggleFlag(index: number, flag: LLMFlags): void {
        const target = models[index];
        if (!target) return;
        const flags = target.flags ?? [];
        const nextFlags = flags.includes(flag)
            ? flags.filter((f) => f !== flag)
            : [...flags, flag];
        const next = models.map((model, i) =>
            i === index ? { ...model, flags: nextFlags } : model,
        );
        models = next;
        void saveModels(next);
    }

    let { noAccordion }:{
        noAccordion?: boolean,
    } = $props()
</script>

{#snippet CustomFlagButton(index:number,name:string,flag:LLMFlags)}
    {@const flags = models[index]?.flags ?? []}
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
                    openedModels = new Set(openedModels)
                }}
            >
                <span class="text-left">{model.name || "Unnamed"}</span>
                <div class="flex items-center gap-1">
                    <Button size="sm" styled="outlined" onclick={(e) => {
                        e.stopPropagation()
                        moveModel(index, -1)
                    }}>
                        <ArrowUp />
                    </Button>
                    <Button size="sm" styled="outlined" onclick={(e) => {
                        e.stopPropagation()
                        moveModel(index, 1)
                    }}>
                        <ArrowDown />
                    </Button>
                    <Button size="sm" styled="outlined" onclick={(e) => {
                        e.stopPropagation()
                        removeModel(index)
                    }}>
                        <TrashIcon />
                    </Button>
                </div>
            </button>
            {#if openedModels.has(model.id)}
            <div class="flex flex-col border border-selected p-2 rounded-b-md overflow-x-auto">
            <span class="text-textcolor mt-4">{language.name}</span>
            <TextInput size={"sm"} bind:value={models[index].name} oninput={() => void saveModels()}/>
            <span class="text-textcolor mt-4">{language.proxyRequestModel}</span>
            <TextInput size={"sm"} bind:value={models[index].internalId} oninput={() => void saveModels()}/>
            <span class="text-textcolor mt-4">URL</span>
            <TextInput size={"sm"} bind:value={models[index].url} oninput={() => void saveModels()}/>
            <span class="text-textcolor mt-4">{language.tokenizer}</span>
            <SelectInput size={"sm"} value={models[index].tokenizer.toString()} onchange={(e) => {
                models[index].tokenizer = parseInt(e.currentTarget.value) as LLMTokenizer
                void saveModels()
            }}>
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
            <span class="text-textcolor">{language.format}</span>
            <SelectInput size={"sm"} value={models[index].format.toString()} onchange={(e) => {
                models[index].format = parseInt(e.currentTarget.value) as LLMFormat
                void saveModels()
            }}>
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
            <span class="text-textcolor">{language.proxyAPIKey}</span>
            <TextInput size={"sm"} bind:value={models[index].key} oninput={() => void saveModels()}/>
            <span class="text-textcolor">{language.additionalParams}</span>
            <TextAreaInput bind:value={models[index].params} onInput={() => void saveModels()} placeholder={`temperature=0.7
    max_tokens=2000
    reasoning_effort="high"
    header::anthropic-dangerous-direct-browser-access=true
    stop=json::["</s>", "\\n\\n"]
    frequency_penalty={{none}}`}/>
            <Accordion styled name={language.flags}>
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
    <Accordion styled name={language.customModels} className="overflow-x-auto">
        {@render mainBody()}
    </Accordion>

{/if}
