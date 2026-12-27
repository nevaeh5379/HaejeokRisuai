<script lang="ts">

import { ArrowLeft, PlusIcon, TrashIcon, ChevronsUpDown, ChevronDown } from "@lucide/svelte";
    import * as m from "src/paraglide/messages";
    import PromptDataItem from "src/lib/UI/PromptDataItem.svelte";
import { tokenizePreset } from "src/ts/process/chat/prompt";
    import type { PromptItem } from "@risuai/protocol/domain/promptTypes.ts";
    import type { PresetFields, PresetUpdate } from "@risuai/protocol/domain/preset.ts";
    import { PRESET_SETTING_KEYS, createPresetSettings, type PresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
    import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { batchStorageNotifications, trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { templateCheck } from "src/ts/process/templates/templateCheck";

    import Check from "src/lib/UI/GUI/CheckInput.svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import NumberInput from "src/lib/UI/GUI/NumberInput.svelte";
    import Help from "src/lib/Others/Help.svelte";
    import TextAreaInput from "src/lib/UI/GUI/TextAreaInput.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import Accordion from "src/lib/UI/Accordion.svelte";
    import ModelList from "src/lib/UI/ModelList.svelte";
    import { onDestroy, onMount } from "svelte";
import { defaultAutoSuggestPrompt } from "@risuai/protocol/domain/defaultPrompts.ts";
    import AuxModelSelectors from './Model/AuxModelSelectors.svelte'
    import { SvelteSet } from "svelte/reactivity";

    let sorted = 0
    let tokens = $state(0)
    let extokens = $state(0)
    let draggedIndex = $state(-1)
    let dragOverIndex = $state(-1)
    let openedItemIndices = $state.raw(new SvelteSet<number>())

    type EditablePreset = PresetSettings & {
        promptTemplate: PromptItem[];
    };
    const defaultActivePreset: EditablePreset = {
        ...createPresetSettings(),
        promptTemplate: [],
    };
    let activePreset = $state<EditablePreset>(structuredClone(defaultActivePreset));
    let lastPresetSnapshot = "";
    let previousPresetSnapshot: EditablePreset | null = null;

    const promptSettingKeys = [
        "showUnrecommended",
        "OAIPrediction",
        "auxModelUnderModelSettings",
        "doNotChangeFallbackModels",
    ] as const;
    type PromptSettingKey = (typeof promptSettingKeys)[number];
    const defaultPromptSettings: Pick<SettingFields, PromptSettingKey> = {
        showUnrecommended: false,
        OAIPrediction: "",
        auxModelUnderModelSettings: false,
        doNotChangeFallbackModels: false,
    };
    const ALL_PRESET_READ_KEYS: [keyof PresetFields, ...(keyof PresetFields)[]] = [
        "id",
        "position",
        "name",
        "image",
        ...PRESET_SETTING_KEYS,
    ];

    async function updateActivePreset(patch: PresetUpdate, targetPresetId?: string | null) {
        if (Object.keys(patch).length === 0) return;
        const sql = await getSqlStorage();
        if (targetPresetId) {
            await sql.preset.update(targetPresetId, patch);
            return;
        }
        let active = await sql.preset.active.get();
        if (!active) {
            const first = await sql.preset.list({ offset: 0, limit: 1 });
            if (first.length === 0) return;
            active = sql.preset.ref(first[0].id);
        }
        await active.update(patch);
    }

    /**
     * Assigns one changed editable preset field into a partial update map.
     * 변경된 편집 가능 프리셋 필드 하나를 부분 업데이트 맵에 기록함.
     *
     * @param patch - Partial preset update being assembled. 조립 중인 부분 프리셋 업데이트.
     * @param key - Field key to update. 갱신할 필드 키.
     * @param value - New field value. 새 필드 값.
     */
    function setPresetPatchField<K extends keyof EditablePreset>(
        patch: Partial<EditablePreset>,
        key: K,
        value: EditablePreset[K],
    ): void {
        patch[key] = value;
    }

    /**
     * Builds a partial preset update containing only fields that changed.
     * 변경된 필드만 포함하는 부분 프리셋 업데이트를 생성함.
     *
     * @param previous - Previous preset snapshot. 이전 프리셋 스냅샷.
     * @param current - Current preset snapshot. 현재 프리셋 스냅샷.
     * @returns Partial preset update for changed fields. 변경된 필드의 부분 프리셋 업데이트.
     */
    function buildPresetPatch(
        previous: EditablePreset,
        current: EditablePreset,
    ): Partial<EditablePreset> {
        const patch: Partial<EditablePreset> = {};
        for (const key of PRESET_SETTING_KEYS) {
            if (JSON.stringify(previous[key]) === JSON.stringify(current[key])) continue;
            setPresetPatchField(patch, key, current[key]);
        }
        return patch;
    }

    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(promptSettingKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(promptSettingKeys);
        },
    });
    let appSettings = $state<Pick<SettingFields, PromptSettingKey>>(
        structuredClone(defaultPromptSettings),
    );
    let lastSettingsSnapshot = "";
    let previousSettingsSnapshot: Pick<SettingFields, PromptSettingKey> | null = null;
    const presetQuery = createSqlQuery({
        domains: ["preset"],
        query: async () => {
            const sql = await getSqlStorage();
            const active = await sql.preset.active.get();
            let targetId: string | null = active?.id ?? null;
            if (!targetId) {
                const first = await sql.preset.list({ offset: 0, limit: 1 });
                targetId = first.at(0)?.id ?? null;
            }
            if (!targetId) {
                return {
                    id: null,
                    name: "",
                    image: "",
                    settings: createPresetSettings(),
                };
            }
            const raw = await sql.preset.read(targetId, ...ALL_PRESET_READ_KEYS);
            return {
                id: targetId,
                name: raw.name,
                image: raw.image ?? "",
                settings: createPresetSettings(raw),
            };
        },
    });

    let loadedPresetId: string | null = null;
    let pendingPresetWrites = 0;
    let pendingSettingsWrites = 0;
    let presetWriteQueue: Promise<void> = Promise.resolve();
    let settingsWriteQueue: Promise<void> = Promise.resolve();

    $effect(() => {
        const data = presetQuery.data;
        if (!data) return;
        const presetChanged = data.id !== loadedPresetId;
        if (pendingPresetWrites > 0 && !presetChanged) return;
        const settingsSnapshot = $state.snapshot(data.settings);
        const next: EditablePreset = {
            ...settingsSnapshot,
            promptTemplate: settingsSnapshot.promptTemplate ?? [],
        };
        const serialized = JSON.stringify(next);
        loadedPresetId = data.id;
        if (!presetChanged && serialized === lastPresetSnapshot) return;
        activePreset = next;
        lastPresetSnapshot = serialized;
        previousPresetSnapshot = structuredClone(next);
    });

    $effect(() => {
        if (!presetQuery.data) return;
        const snapshot: EditablePreset = $state.snapshot(activePreset);
        const serialized = JSON.stringify(snapshot);
        if (serialized === lastPresetSnapshot) return;
        const previous = previousPresetSnapshot;
        lastPresetSnapshot = serialized;
        previousPresetSnapshot = snapshot;
        if (!previous) return;
        const patch = buildPresetPatch(previous, snapshot);
        if (Object.keys(patch).length > 0) {
            const targetPresetId = loadedPresetId;
            pendingPresetWrites += 1;
            const runWrite = (): Promise<void> => updateActivePreset(patch, targetPresetId);
            presetWriteQueue = presetWriteQueue
                .then(runWrite, runWrite)
                .finally(() => {
                    pendingPresetWrites -= 1;
                });
        }
    });

    $effect(() => {
        if (settingsQuery.data == null || pendingSettingsWrites > 0) return;
        const incoming = $state.snapshot({ ...defaultPromptSettings, ...settingsQuery.data });
        const serialized = JSON.stringify(incoming);
        if (serialized === lastSettingsSnapshot) return;
        appSettings = incoming;
        lastSettingsSnapshot = serialized;
        previousSettingsSnapshot = structuredClone(incoming);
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
        const changedKeys = promptSettingKeys.filter(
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

  interface Props {
    onGoBack?: () => void;
    mode?: 'independent'|'inline';
    subMenu?: number;
  }

  let { onGoBack = () => {}, mode = 'independent', subMenu = $bindable(0) }: Props = $props();

    async function executeTokenize(prest: PromptItem[]){
        tokens = await tokenizePreset(prest, true)
        extokens = await tokenizePreset(prest, false)
    }

    const warns = $derived(templateCheck(activePreset.promptTemplate));
  $effect.pre(() => {
    void executeTokenize(activePreset.promptTemplate)
  });

  function getDisplayTemplate() {
    return activePreset.promptTemplate.map((item, i) => ({
      item,
      originalIndex: i,
      displayIndex: i
    }))
  }

  function getReorderedTemplate() {
    if (draggedIndex === -1 || dragOverIndex === -1 || draggedIndex === dragOverIndex) {
      return getDisplayTemplate()
    }

    const items = getDisplayTemplate()
    const [movedItem] = items.splice(draggedIndex, 1)

    const adjustedDropIndex = draggedIndex < dragOverIndex ? dragOverIndex - 1 : dragOverIndex
    items.splice(adjustedDropIndex, 0, movedItem)

    return items.map((item, displayIndex) => ({
      ...item,
      displayIndex
    }))
  }

  function handlePromptDrop() {
    if (draggedIndex === -1 || dragOverIndex === -1 || draggedIndex === dragOverIndex) {
      return
    }

    const templates = [...activePreset.promptTemplate]
    const [movedItem] = templates.splice(draggedIndex, 1)

    const adjustedDropIndex = draggedIndex < dragOverIndex ? dragOverIndex - 1 : dragOverIndex
    templates.splice(adjustedDropIndex, 0, movedItem)

    const newOpenedIndices = new SvelteSet<number>()
    openedItemIndices.forEach((index) => {
      if (index === draggedIndex) {
        newOpenedIndices.add(adjustedDropIndex)
      } else if (draggedIndex < adjustedDropIndex) {
        if (index > draggedIndex && index <= adjustedDropIndex) {
          newOpenedIndices.add(index - 1)
        } else {
          newOpenedIndices.add(index)
        }
      } else {
        if (index >= adjustedDropIndex && index < draggedIndex) {
          newOpenedIndices.add(index + 1)
        } else {
          newOpenedIndices.add(index)
        }
      }
    })
    openedItemIndices = newOpenedIndices

    activePreset.promptTemplate = templates
    draggedIndex = -1
    dragOverIndex = -1
  }

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey && e.altKey && e.key === 'o') {
      if (openedItemIndices.size === activePreset.promptTemplate.length) {
        openedItemIndices = new SvelteSet<number>()
      } else {
        openedItemIndices = new SvelteSet(activePreset.promptTemplate.keys())
      }
    }
  }

  onMount(() => {
    document.addEventListener('keydown', handleKeyDown)
  })

  onDestroy(() => {
    document.removeEventListener('keydown', handleKeyDown)
  })

  let addNewPromptOpen = $state(false)

  const promptTypeOptions: { type: string; label: string; defaults: PromptItem }[] = [
    { type: 'plain', label: m.formating_plain(), defaults: { type: 'plain', text: '', role: 'system', type2: 'normal' } },
    { type: 'jailbreak', label: m.formating_jailbreak(), defaults: { type: 'jailbreak', text: '', role: 'system', type2: 'normal' } },
    { type: 'chat', label: m.Chat(), defaults: { type: 'chat', rangeStart: -1000, rangeEnd: 'end' } },
    { type: 'persona', label: m.formating_personaPrompt(), defaults: { type: 'persona' } },
    { type: 'description', label: m.formating_description(), defaults: { type: 'description' } },
    { type: 'authornote', label: m.formating_authorNote(), defaults: { type: 'authornote' } },
    { type: 'lorebook', label: m.formating_lorebook(), defaults: { type: 'lorebook' } },
    { type: 'memory', label: m.formating_memory(), defaults: { type: 'memory' } },
    { type: 'postEverything', label: m.formating_postEverything(), defaults: { type: 'postEverything' } },
    { type: 'chatML', label: 'ChatML', defaults: { type: 'chatML', text: '' } },
    { type: 'cache', label: m.cachePoint(), defaults: { type: 'cache', name: '', depth: 1, role: 'all' } },
  ]

  function addPromptWithType(defaults: PromptItem) {
    const value = activePreset.promptTemplate
    value.push(defaults)
    activePreset.promptTemplate = value
    addNewPromptOpen = false
  }

</script>
{#if mode === 'independent'}
    <h2 class="mb-2 text-2xl font-bold mt-2 items-center flex">
        <button class="mr-2 text-textcolor2 hover:text-textcolor" onclick={onGoBack}>
            <ArrowLeft />
        </button>
        {m.promptTemplate()}
    </h2>

    <div class="flex w-full rounded-md border border-selected">
        <button onclick={() => {
            subMenu = 0
        }} class="p-2 flex-1" class:bg-selected={subMenu === 0}>
            <span>{m.template()}</span>
        </button>
        <button onclick={() => {
            subMenu = 1
        }} class="p-2 flex-1" class:bg-selected={subMenu === 1}>
            <span>{m.settings()}</span>
        </button>
    </div>
{/if}
{#if warns.length > 0 && subMenu === 0}
    <div class="text-red-500 flex flex-col items-start p-2 rounded-md border-red-500 border mt-4">
        <h2 class="text-xl font-bold">Warning</h2>
        <div class="border-b border-b-red-500 mt-1 mb-2 w-full"></div>
        {#each warns as warn, i (i)}
            <span class="ml-4">{warn}</span>
        {/each}
    </div>
{/if}

{#if subMenu === 0}
    <!-- Toolbar -->
    <div class="flex items-center justify-between mt-4 mb-1 px-1">
        <span class="text-xs text-textcolor2">{activePreset.promptTemplate.length} items</span>
        <button
            class="text-xs px-2 py-1 rounded border border-darkborderc text-textcolor2 hover:text-textcolor hover:bg-selected transition-colors flex items-center gap-1 cursor-pointer"
            onclick={() => {
                if (openedItemIndices.size === activePreset.promptTemplate.length) {
                    openedItemIndices = new SvelteSet<number>()
                } else {
                    openedItemIndices = new SvelteSet(activePreset.promptTemplate.keys())
                }
            }}
        >
            <ChevronsUpDown size={13} />
            {openedItemIndices.size === activePreset.promptTemplate.length ? 'Collapse All' : 'Expand All'}
        </button>
    </div>
    <div class="contain w-full max-w-full flex flex-col p-3 rounded-md">
        {#if activePreset.promptTemplate.length === 0}
                <div class="text-textcolor2">No Format</div>
        {/if}
        {#key sorted}
            {#each getReorderedTemplate() as { originalIndex, displayIndex } (originalIndex)}
                <PromptDataItem
                    bind:promptItem={activePreset.promptTemplate[originalIndex]}
                    isDragging={draggedIndex === originalIndex}
                    isOpened={openedItemIndices.has(originalIndex)}
                    bind:draggedIndex
                    bind:dragOverIndex
                    bind:openedItemIndices
                    currentIndex={originalIndex}
                    displayIndex={displayIndex}
                    onDrop={handlePromptDrop}
                    onRemove={() => {
                        let templates = activePreset.promptTemplate
                        templates.splice(originalIndex, 1)
                        activePreset.promptTemplate = templates

                        const newOpenedIndices = new SvelteSet<number>()
                        openedItemIndices.forEach((index) => {
                            if (index === originalIndex) {
                                return
                            } else if (index > originalIndex) {
                                newOpenedIndices.add(index - 1)
                            } else {
                                newOpenedIndices.add(index)
                            }
                        })
                        openedItemIndices = newOpenedIndices

                        draggedIndex = -1
                        dragOverIndex = -1
                    }}
                    moveDown={() => {
                        if(originalIndex === activePreset.promptTemplate.length - 1){
                            return
                        }
                        let templates = activePreset.promptTemplate
                        let temp = templates[originalIndex]
                        templates[originalIndex] = templates[originalIndex + 1]
                        templates[originalIndex + 1] = temp
                        activePreset.promptTemplate = templates

                        const newOpenedIndices = new SvelteSet<number>()
                        openedItemIndices.forEach((index) => {
                            if (index === originalIndex) {
                                newOpenedIndices.add(originalIndex + 1)
                            } else if (index === originalIndex + 1) {
                                newOpenedIndices.add(originalIndex)
                            } else {
                                newOpenedIndices.add(index)
                            }
                        })
                        openedItemIndices = newOpenedIndices
                    }}
                    moveUp={() => {
                        if(originalIndex === 0){
                            return
                        }
                        let templates = activePreset.promptTemplate
                        let temp = templates[originalIndex]
                        templates[originalIndex] = templates[originalIndex - 1]
                        templates[originalIndex - 1] = temp
                        activePreset.promptTemplate = templates

                        const newOpenedIndices = new SvelteSet<number>()
                        openedItemIndices.forEach((index) => {
                            if (index === originalIndex) {
                                newOpenedIndices.add(originalIndex - 1)
                            } else if (index === originalIndex - 1) {
                                newOpenedIndices.add(originalIndex)
                            } else {
                                newOpenedIndices.add(index)
                            }
                        })
                        openedItemIndices = newOpenedIndices
                    }} />
            {/each}
        {/key}
    </div>

    <!-- Add prompt dropdown -->
    <div class="relative mt-2">
        <button class="font-medium cursor-pointer hover:text-green-500 flex items-center gap-1 text-sm" onclick={() => {
            addNewPromptOpen = !addNewPromptOpen
        }}>
            <PlusIcon size={18} />
            <ChevronDown size={14} />
        </button>
        {#if addNewPromptOpen}
            <button
                type="button"
                aria-label="Close prompt menu"
                class="fixed inset-0 z-40"
                onclick={() => { addNewPromptOpen = false }}
            ></button>
            <div class="absolute left-0 bottom-full mb-1 z-50 bg-darkbg border border-darkborderc rounded-lg shadow-lg py-1 min-w-48 max-h-64 overflow-y-auto">
                {#each promptTypeOptions as opt (opt.type)}
                    <button
                        class="w-full text-left px-3 py-1.5 text-sm text-textcolor hover:bg-selected transition-colors cursor-pointer"
                        onclick={() => addPromptWithType(opt.defaults)}
                    >
                        {opt.label}
                    </button>
                {/each}
            </div>
        {/if}
    </div>

    <span class="text-textcolor2 text-sm mt-2">{tokens} {m.fixedTokens()}</span>
    <span class="text-textcolor2 mb-6 text-sm mt-2">{extokens} {m.exactTokens()}</span>
{:else}
    <span class="text-textcolor mt-4">{m.postEndInnerFormat()}</span>
    <TextInput bind:value={activePreset.promptSettings.postEndInnerFormat}/>

    <Check bind:check={activePreset.promptSettings.sendChatAsSystem} name={m.sendChatAsSystem()} className="mt-4"/>
    <Check bind:check={activePreset.promptSettings.sendName} name={m.formatGroupInSingle()} className="mt-4"/>
    <Check bind:check={activePreset.promptSettings.trimStartNewChat} name={m.trimStartNewChat()} className="mt-4"/>
    <Check bind:check={activePreset.promptSettings.utilOverride} name={m.utilOverride()} className="mt-4"/>
    <Check bind:check={activePreset.jsonSchemaEnabled} name={m.enableJsonSchema()} className="mt-4"/>
    <Check bind:check={activePreset.outputImageModal} name={m.outputImageModal()} className="mt-4"/>

    <Check bind:check={activePreset.strictJsonSchema} name={m.strictJsonSchema()} className="mt-4"/>

    {#if appSettings.showUnrecommended}
        <Check bind:check={activePreset.promptSettings.customChainOfThought} name={m.customChainOfThought()} className="mt-4">
            <Help unrecommended key='customChainOfThought' />
        </Check>
    {/if}
    <span class="text-textcolor mt-4">{m.maxThoughtTagDepth()}</span>
    <NumberInput bind:value={activePreset.promptSettings.maxThoughtTagDepth}/>
    <span class="text-textcolor mt-4">{m.groupOtherBotRole()} <Help key="groupOtherBotRole"/></span>
    <SelectInput bind:value={activePreset.groupOtherBotRole}>
        <OptionInput value="user">User</OptionInput>
        <OptionInput value="system">System</OptionInput>
        <OptionInput value="assistant">assistant</OptionInput>
    </SelectInput>
    <span class="text-textcolor mt-4">{m.customPromptTemplateToggle()} <Help key='customPromptTemplateToggle' /></span>
    <TextAreaInput bind:value={activePreset.customPromptTemplateToggle}/>
    <span class="text-textcolor mt-4">{m.defaultVariables()} <Help key='defaultVariables' /></span>
    <TextAreaInput bind:value={activePreset.templateDefaultVariables}/>
    <span class="text-textcolor mt-4">{m.predictedOutput()}</span>
    <TextAreaInput bind:value={appSettings.OAIPrediction}/>
    <span class="text-textcolor mt-4">{m.autoSuggest()} <Help key='autoSuggest' /></span>
    <TextAreaInput bind:value={activePreset.autoSuggestPrompt} placeholder={defaultAutoSuggestPrompt}/>
    <span class="text-textcolor mt-4">{m.groupInnerFormat()} <Help key='groupInnerFormat' /></span>
    <TextAreaInput placeholder={`<{{char}}\'s Message>\n{{slot}}\n</{{char}}\'s Message>`} bind:value={activePreset.groupTemplate}/>
    <span class="text-textcolor mt-4">{m.systemContentReplacement()} <Help key="systemContentReplacement"/></span>
    <TextAreaInput bind:value={activePreset.systemContentReplacement}/>
    <span class="text-textcolor mt-4">{m.systemRoleReplacement()} <Help key="systemRoleReplacement"/></span>
    <SelectInput bind:value={activePreset.systemRoleReplacement}>
        <OptionInput value="user">User</OptionInput>
        <OptionInput value="assistant">assistant</OptionInput>
    </SelectInput>
    {#if activePreset.jsonSchemaEnabled}
        <span class="text-textcolor mt-4">{m.jsonSchema()} <Help key='jsonSchema' /></span>
        <TextAreaInput bind:value={activePreset.jsonSchema}/>
        <span class="text-textcolor mt-4">{m.extractJson()} <Help key='extractJson' /></span>
        <TextInput bind:value={activePreset.extractJson}/>
    {/if}

    {#if !appSettings.auxModelUnderModelSettings}
        <AuxModelSelectors />
    {/if}

    {#snippet fallbackModelList(arg:'model'|'memory'|'translate'|'emotion'|'otherAx')}
        {#each Array.from(activePreset.fallbackModels[arg].keys()) as i (i)}
            <span class="text-textcolor mt-4">
                {m.model()} {i + 1}
            </span>
            <ModelList bind:value={activePreset.fallbackModels[arg][i]} blankable />
        {/each}
        <div class="flex gap-2">
            <button class="bg-selected text-textcolor p-2 rounded-md" onclick={() => {
                const value = activePreset.fallbackModels[arg]
                value.push('')
                activePreset.fallbackModels[arg] = value
            }}><PlusIcon /></button>
            <button class="bg-red-500 text-white p-2 rounded-md" onclick={() => {
                const value = activePreset.fallbackModels[arg]
                value.pop()
                activePreset.fallbackModels[arg] = value
            }}><TrashIcon /></button>
        </div>
    {/snippet}

    <Accordion name={m.fallbackModel()} styled>
        <Check bind:check={activePreset.fallbackWhenBlankResponse} name={m.fallbackWhenBlankResponse()} className="mt-4"/>
        <Check bind:check={appSettings.doNotChangeFallbackModels} name={m.doNotChangeFallbackModels()} className="mt-4"/>

        <Accordion name={m.model()} styled>
            {@render fallbackModelList('model')}
        </Accordion>
        <Accordion name="Memory" styled>
            {@render fallbackModelList('memory')}
        </Accordion>
        <Accordion name="Translations" styled>
            {@render fallbackModelList('translate')}
        </Accordion>
        <Accordion name="Emotion" styled>
            {@render fallbackModelList('emotion')}
        </Accordion>
        <Accordion name="OtherAx" styled>
            {@render fallbackModelList('otherAx')}
        </Accordion>
    </Accordion>

{/if}
