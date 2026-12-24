<script lang="ts">
  import { untrack } from "svelte";

  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import type { PromptItem, PromptType } from "@risuai/protocol/domain/promptTypes.ts";
    import OptionInput from "./GUI/OptionInput.svelte";
    import TextAreaInput from "./GUI/TextAreaInput.svelte";
    import SelectInput from "./GUI/SelectInput.svelte";
    import * as m from "src/paraglide/messages";
    import NumberInput from "./GUI/NumberInput.svelte";
    import CheckInput from "./GUI/CheckInput.svelte";
    import { ArrowDown, ArrowUp, XIcon, GripVertical } from "@lucide/svelte";
    import TextInput from "./GUI/TextInput.svelte";
    import { SvelteSet } from "svelte/reactivity";
    
    import { RISU_PROMPT_DRAG_TYPE } from "src/ts/gui/dragTypes";
    import { textAreaSize } from "src/ts/gui/guisize";

    interface Props {
        promptItem: PromptItem;
        onRemove?: () => void;
        moveUp?: () => void;
        moveDown?: () => void;
        onDrop?: () => void;
        isDragging?: boolean;
        isOpened?: boolean;
        draggedIndex?: number;
        dragOverIndex?: number;
        openedItemIndices?: Set<number>;
        currentIndex?: number;
        displayIndex?: number;
    }

    let {
        promptItem = $bindable(),
        onRemove = () => {},
        moveUp = () => {},
        moveDown = () => {},
        onDrop = () => {},
        isDragging = false,
        isOpened = false,
        draggedIndex = $bindable(-1),
        dragOverIndex = $bindable(-1),
        openedItemIndices = $bindable(new SvelteSet<number>()),
        currentIndex = -1,
        displayIndex = -1
    }: Props = $props();

    // displayIndex is only consumed by the parent's reordered view; the drag
    // state here is keyed by currentIndex. Reference it so the declared prop
    // stays exercised without changing behavior.
    // displayIndex는 부모의 재정렬 뷰에서만 사용되며 여기의 드래그 상태는 currentIndex를 기준으로 함.
    // 동작을 변경하지 않으면서 선언된 prop이 계속 사용되도록 참조함.
    void untrack(() => displayIndex)

    let promptEditorSizeClass = $derived(
        $textAreaSize >= 5
            ? 'h-80 min-h-80 @2xl:h-auto'
            : $textAreaSize === 4
              ? 'h-72 min-h-72 @2xl:h-auto'
              : 'h-64 min-h-64 @2xl:h-auto'
    )

    const promptSettingsQuery = createSqlQuery({
        domains: ["preset"],
        query: async () => {
            const sql = await getSqlStorage();
            const active = await sql.preset.active.get();
            const targetId =
                active?.id ??
                (await sql.preset.list({ offset: 0, limit: 1 }))[0]?.id;
            if (!targetId) return null;
            const fields = await sql.preset.read(targetId, "promptSettings");
            return fields.promptSettings;
        },
    })
    const promptSettings = $derived(promptSettingsQuery.data)

    const chatPromptChange = () => {
        if (promptItem.type !== 'chat') return
        const currentprompt = promptItem
        if(currentprompt.rangeStart === -1000){
            currentprompt.rangeStart = 0
            currentprompt.rangeEnd = 'end'
        }else{
            currentprompt.rangeStart = -1000
            currentprompt.rangeEnd = 'end'
        }
        promptItem = currentprompt
    }

    /**
     * Ensures block-type prompts (persona/description/authornote/memory) carry a valid role2.
     * 블록 유형 프롬프트(persona/description/authornote/memory)가 유효한 role2를 가지도록 보장함.
     *
     * @param item - Prompt item to normalize. 정규화할 프롬프트 항목.
     */
    function ensureBlockRole2(item: PromptItem): void {
        if (item.type === 'persona' || item.type === 'description' || item.type === 'authornote' || item.type === 'memory') {
            if (item.role2 !== 'user' && item.role2 !== 'bot' && item.role2 !== 'system') {
                item.role2 = 'system'
            }
        }
    }

    const PROMPT_TYPE_LABELS: Record<PromptType, () => string> = {
        plain: () => m.formating_plain(),
        jailbreak: () => m.formating_jailbreak(),
        chat: () => m.Chat(),
        persona: () => m.formating_personaPrompt(),
        description: () => m.formating_description(),
        authornote: () => m.formating_authorNote(),
        lorebook: () => m.formating_lorebook(),
        memory: () => m.formating_memory(),
        postEverything: () => m.formating_postEverything(),
        cot: () => m.cot(),
        chatML: () => 'ChatML',
        cache: () => '',
    }

    function getName(promptItem:PromptItem){
        return promptItem.name || PROMPT_TYPE_LABELS[promptItem.type]()
    }

    const isPromptDrag = (e:DragEvent) => {
        return e.dataTransfer?.types.includes(RISU_PROMPT_DRAG_TYPE) ?? false
    }

    const markPromptDrag = (e:DragEvent) => {
        const dataTransfer = e.dataTransfer
        if(!dataTransfer) return
        dataTransfer.effectAllowed = 'move'
        dataTransfer.setData('text/plain', 'prompt')
        dataTransfer.setData(RISU_PROMPT_DRAG_TYPE, 'true')
        dataTransfer.setData('prompt', JSON.stringify(promptItem))
    }

    function getTypeBadge(item: PromptItem): string {
        if (item.type === 'plain' || item.type === 'jailbreak' || item.type === 'cot') {
            const role = item.role
            if (role === 'user') return m.user()
            if (role === 'bot') return m.character()
            return m.systemPrompt()
        }
        if (item.type === 'chatML') return 'ChatML'
        if (item.type === 'cache') return m.cachePoint()
        if (item.type === 'chat') return m.Chat()
        return ''
    }

    /**
     * Returns the raw preview text of a plain-style prompt item, if present.
     * 일반 스타일 프롬프트 항목의 원본 미리보기 텍스트를 반환함. 없으면 undefined.
     *
     * @param item - Prompt item to inspect. 조회할 프롬프트 항목.
     * @returns Raw text, or undefined. 원본 텍스트, 없으면 undefined.
     */
    function getPlainTextSource(item: PromptItem): string | undefined {
        if (item.type === 'plain' || item.type === 'jailbreak' || item.type === 'cot' || item.type === 'chatML') {
            return item.text || undefined
        }
        return undefined
    }

    /**
     * Returns the raw inner format of a block prompt item, if present.
     * 블록 프롬프트 항목의 원본 inner format을 반환함. 없으면 undefined.
     *
     * @param item - Prompt item to inspect. 조회할 프롬프트 항목.
     * @returns Raw inner format, or undefined. 원본 inner format, 없으면 undefined.
     */
    function getBlockFormatSource(item: PromptItem): string | undefined {
        if (item.type === 'persona' || item.type === 'description' || item.type === 'authornote' || item.type === 'memory') {
            return item.innerFormat || undefined
        }
        return undefined
    }

    /**
     * Returns the raw preview text source for a prompt item, if it has one.
     * 프롬프트 항목의 원본 미리보기 텍스트를 반환함. 없으면 undefined.
     *
     * @param item - Prompt item to inspect. 조회할 프롬프트 항목.
     * @returns Raw text source, or undefined. 원본 텍스트, 없으면 undefined.
     */
    function getPreviewSource(item: PromptItem): string | undefined {
        return getPlainTextSource(item) ?? getBlockFormatSource(item)
    }

    function getPreviewText(item: PromptItem): string {
        const source = getPreviewSource(item)
        return source ? source.replace(/\n/g, ' ').slice(0, 80) : ''
    }

</script>

<!-- Drop indicator line - visible when dragging over the top half -->
{#if draggedIndex !== -1 && draggedIndex !== currentIndex && dragOverIndex === currentIndex}
    <div class="w-full h-0.5 bg-blue-500 rounded-full my-0.5 transition-all"></div>
{:else}
    <div class="first:mt-0 w-full h-1.5" role="doc-pagebreak"
        ondrop={(e) => {
            if(!isPromptDrag(e)){
                return
            }
            e.preventDefault()
            e.stopPropagation()
            onDrop()
        }}
        ondragover={(e) => {
            if(!isPromptDrag(e)){
                return
            }
            e.preventDefault()
            e.stopPropagation()
            if(e.dataTransfer){
                e.dataTransfer.dropEffect = 'move'
            }
        }}
        draggable="true"
        ondragstart={(e) => {
            markPromptDrag(e)
        }}>
    </div>
{/if}
<div
    role="group"
    class="@container flex flex-col border border-selected rounded-md bg-darkbg transition-all duration-200 {isOpened ? 'p-3 sm:p-4' : 'py-1.5 px-2'}"
    class:opacity-50={isDragging}
    class:scale-95={isDragging}

    ondragover={(e) => {
        if(!isPromptDrag(e)){
            return
        }
        e.preventDefault()
        e.stopPropagation()
        if(e.dataTransfer){
            e.dataTransfer.dropEffect = 'move'
        }
        if(draggedIndex === -1 || draggedIndex === currentIndex) {
            return
        }

        const rect = e.currentTarget.getBoundingClientRect()
        const mouseY = e.clientY
        const elementCenter = rect.top + rect.height / 2

        if (mouseY < elementCenter) {
            dragOverIndex = currentIndex
        } else {
            dragOverIndex = currentIndex + 1
        }
    }}
    ondrop={(e) => {
        if(!isPromptDrag(e)){
            return
        }
        e.preventDefault()
        e.stopPropagation()
        onDrop()
    }}
>
    <div
        class="flex items-center w-full gap-1"
    >
        <!-- Drag handle -->
        <div
            role="button"
            tabindex="0"
            class="shrink-0 text-textcolor2/40 hover:text-textcolor2 transition-colors cursor-grab active:cursor-grabbing"
            draggable="true"
            ondragstart={(e) => {
                draggedIndex = currentIndex
                markPromptDrag(e)

                const dragElement = document.createElement('div')
                dragElement.textContent = getName(promptItem)
                dragElement.className = 'absolute -top-96 -left-96 px-4 py-2 bg-darkbg text-textcolor2 rounded-sm text-sm whitespace-nowrap shadow-lg pointer-events-none z-50'
                document.body.appendChild(dragElement)
                e.dataTransfer?.setDragImage(dragElement, 10, 10)

                setTimeout(() => {
                    document.body.removeChild(dragElement)
                }, 0)
            }}
            ondragend={() => {
                draggedIndex = -1
                dragOverIndex = -1
            }}
        >
            <GripVertical size={16} />
        </div>
        <!-- Clickable title area -->
        <button
            class="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
            onclick={() => {
                const newIndices = new SvelteSet(openedItemIndices)
                if (isOpened) {
                    newIndices.delete(currentIndex)
                } else {
                    newIndices.add(currentIndex)
                }
                openedItemIndices = newIndices
            }}
        >
            <span class="font-medium truncate {isOpened || !(getTypeBadge(promptItem) || getPreviewText(promptItem)) ? 'min-w-0' : 'shrink-0 max-w-[65%] sm:max-w-none'}">{getName(promptItem)}</span>
            {#if !isOpened}
                {#if getTypeBadge(promptItem)}
                    <span class="text-[10px] px-1.5 py-0.5 rounded bg-selected text-textcolor2 font-medium shrink-0">{getTypeBadge(promptItem)}</span>
                {/if}
                {#if getPreviewText(promptItem)}
                    <span class="text-xs text-textcolor2/50 truncate min-w-0">{getPreviewText(promptItem)}</span>
                {/if}
            {/if}
        </button>
        <!-- Action buttons -->
        <div class="flex shrink-0 items-center gap-0.5">
            <button class="p-1 text-textcolor2 hover:text-red-400 transition-colors" onclick={(e) => {
                e.stopPropagation()
                onRemove()
            }}><XIcon size={15} /></button>
            <button class="p-1 text-textcolor2 hover:text-textcolor transition-colors" onclick={(e) => {
                e.stopPropagation()
                moveDown()
            }}><ArrowDown size={15} /></button>
            <button class="p-1 text-textcolor2 hover:text-textcolor transition-colors" onclick={(e) => {
                e.stopPropagation()
                moveUp()
            }}><ArrowUp size={15} /></button>
        </div>
    </div>
    {#if isOpened}
        <!-- Responsive 2-column layout based on card width: wide card = side-by-side, compact/mobile/tablet = stacked -->
        <div class="flex flex-col @2xl:flex-row @2xl:items-stretch gap-3 @2xl:gap-4 mt-3">
            <!-- LEFT: Main content area (textarea / detail settings) - takes priority space -->
            <div class="flex flex-col w-full @2xl:w-auto @2xl:flex-1 min-w-0 order-2 @2xl:order-1">
                {#if promptItem.type === 'plain' || promptItem.type === 'jailbreak' || promptItem.type === 'cot'}
                    <span class="text-xs text-textcolor2 mb-1">{m.prompt()}</span>
                    <TextAreaInput highlight bind:value={promptItem.text} fullwidth height="auto" className="w-full @2xl:grow {promptEditorSizeClass}" />
                {/if}
                {#if promptItem.type === 'chatML'}
                    <span class="text-xs text-textcolor2 mb-1">{m.prompt()}</span>
                    <TextAreaInput highlight bind:value={promptItem.text} fullwidth height="auto" className="w-full @2xl:grow {promptEditorSizeClass}" />
                {/if}
                {#if promptItem.type === 'authornote'}
                    <div class="flex flex-col gap-3 w-full @2xl:grow">
                        <div class="flex flex-col w-full @2xl:grow">
                            <span class="text-xs text-textcolor2 mb-1">{m.defaultPrompt()}</span>
                            <TextAreaInput
                                highlight
                                bind:value={() => promptItem.type === 'authornote' ? (promptItem.defaultText ?? "") : "", (value: string) => {
                                    if(promptItem.type === 'authornote'){
                                        promptItem.defaultText = value
                                    }
                                }}
                                fullwidth
                                height="auto"
                                className="w-full @2xl:grow h-48 min-h-48 @2xl:h-auto"
                            />
                        </div>
                        {#if promptItem.innerFormat}
                            <div class="flex flex-col w-full @2xl:grow">
                                <span class="text-xs text-textcolor2 mb-1">{m.innerFormat()}</span>
                                <TextAreaInput highlight bind:value={promptItem.innerFormat} fullwidth height="auto" className="w-full @2xl:grow h-40 min-h-40 @2xl:h-auto" />
                            </div>
                        {/if}
                    </div>
                {/if}
                {#if promptItem.type === 'persona' || promptItem.type === 'description' || promptItem.type === 'memory'}
                    {#if !promptItem.innerFormat}
                        <div class="flex flex-col items-center justify-center p-6 border border-dashed border-darkborderc/80 rounded-lg bg-darkbg/40 text-center gap-1.5 min-h-36 flex-1">
                            <span class="text-sm text-textcolor font-medium">{getName(promptItem)}</span>
                            <span class="text-xs text-textcolor2">기본 포맷 <code>{`{{slot}}`}</code>이(가) 사용됩니다.</span>
                            <button
                                class="mt-2 text-xs px-3 py-1.5 rounded-md bg-darkbutton hover:bg-selected text-textcolor transition-colors cursor-pointer border border-darkborderc"
                                onclick={() => {
                                    if(promptItem.type === 'persona' || promptItem.type === 'description' || promptItem.type === 'memory'){
                                        promptItem.innerFormat = "{{slot}}"
                                    }
                                }}
                            >
                                + {m.customInnerFormat()}
                            </button>
                        </div>
                    {:else}
                        <span class="text-xs text-textcolor2 mb-1">{m.innerFormat()}</span>
                        <TextAreaInput highlight bind:value={promptItem.innerFormat} fullwidth height="auto" className="w-full @2xl:grow {promptEditorSizeClass}" />
                    {/if}
                {/if}
                {#if promptItem.type === 'lorebook' || promptItem.type === 'postEverything'}
                    <div class="flex flex-col items-center justify-center p-6 border border-dashed border-darkborderc/80 rounded-lg bg-darkbg/40 text-center gap-1 min-h-36">
                        <span class="text-sm text-textcolor font-medium">{getName(promptItem)}</span>
                        <span class="text-xs text-textcolor2">
                            {#if promptItem.type === 'lorebook'}
                                {m.formating_lorebook()}
                            {:else}
                                {m.formating_postEverything()}
                            {/if}
                        </span>
                    </div>
                {/if}
                {#if promptItem.type === 'chat'}
                    <div class="flex flex-col gap-2 p-3.5 border border-darkborderc rounded-md bg-darkbg/30">
                        {#if promptItem.rangeStart !== -1000}
                            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <div class="flex flex-col gap-1">
                                    <span class="text-xs text-textcolor2">{m.rangeStart()}</span>
                                    <NumberInput bind:value={promptItem.rangeStart} />
                                </div>
                                <div class="flex flex-col gap-1">
                                    <span class="text-xs text-textcolor2">{m.rangeEnd()}</span>
                                    {#if promptItem.rangeEnd === 'end'}
                                        <NumberInput value={0} marginBottom disabled/>
                                    {:else}
                                        <NumberInput bind:value={promptItem.rangeEnd} marginBottom />
                                    {/if}
                                </div>
                            </div>
                            <div class="flex flex-col gap-2 mt-1">
                                <CheckInput name={m.untilChatEnd()} check={promptItem.rangeEnd === 'end'} onChange={() => {
                                    if(promptItem.type === 'chat'){
                                        promptItem.rangeEnd = promptItem.rangeEnd === 'end' ? 0 : 'end'
                                    }
                                }} />
                                {#if promptSettings?.sendChatAsSystem}
                                    <CheckInput name={m.chatAsOriginalOnSystem()} bind:check={promptItem.chatAsOriginalOnSystem}/>
                                {/if}
                            </div>
                        {:else}
                            <span class="text-xs text-textcolor2">전체 채팅 내역이 삽입됩니다. (-1000 ~ 끝)</span>
                        {/if}
                        <div class="pt-1 border-t border-darkborderc/40 mt-1">
                            <CheckInput name={m.advanced()} check={promptItem.rangeStart !== -1000} onChange={chatPromptChange} />
                        </div>
                    </div>
                {/if}
                {#if promptItem.type === 'cache'}
                    <div class="flex flex-col gap-2 p-3.5 border border-darkborderc rounded-md bg-darkbg/30">
                        <span class="text-xs text-textcolor2">{m.depth()}</span>
                        <NumberInput bind:value={promptItem.depth} />
                    </div>
                {/if}
            </div>

            <!-- RIGHT: Metadata sidebar - compact controls -->
            <!-- Mobile: 2-col grid to save vertical space / Desktop: single-col sidebar -->
            <div class="grid grid-cols-1 @xs:grid-cols-2 gap-x-3 gap-y-2 order-1 @2xl:order-2 @2xl:flex @2xl:flex-col @2xl:gap-2.5 @2xl:w-60 @2xl:shrink-0">
                <!-- Name -->
                <div class="flex flex-col gap-0.5 min-w-0">
                    <span class="text-xs text-textcolor2">{m.name()}</span>
                    <TextInput fullwidth className="min-w-0" bind:value={() => promptItem.name ?? "", (value: string) => {
                        promptItem.name = value
                    }} />
                </div>
                <!-- Type -->
                <div class="flex flex-col gap-0.5 min-w-0">
                    <span class="text-xs text-textcolor2">{m.type()}</span>
                    <SelectInput className="w-full min-w-0" bind:value={promptItem.type} onchange={() => {
                        if(promptItem.type === 'plain' || promptItem.type === 'jailbreak' || promptItem.type === 'cot'){
                            promptItem.text = ""
                            promptItem.role = "system"
                        }
                        if(promptItem.type === 'cache'){
                            promptItem.depth = 1
                            promptItem.role = 'all'
                        }
                        if(promptItem.type === 'chat'){
                            promptItem.rangeStart = -1000
                            promptItem.rangeEnd = 'end'
                        }
                        ensureBlockRole2(promptItem)
                    }} >
                        <OptionInput value="plain">{m.formating_plain()}</OptionInput>
                        <OptionInput value="jailbreak">{m.formating_jailbreak()}</OptionInput>
                        <OptionInput value="chat">{m.Chat()}</OptionInput>
                        <OptionInput value="persona">{m.formating_personaPrompt()}</OptionInput>
                        <OptionInput value="description">{m.formating_description()}</OptionInput>
                        <OptionInput value="authornote">{m.formating_authorNote()}</OptionInput>
                        <OptionInput value="lorebook">{m.formating_lorebook()}</OptionInput>
                        <OptionInput value="memory">{m.formating_memory()}</OptionInput>
                        <OptionInput value="postEverything">{m.formating_postEverything()}</OptionInput>
                        <OptionInput value="chatML">chatML</OptionInput>
                        <OptionInput value="cache">{m.cachePoint()}</OptionInput>
                        {#if promptSettings?.customChainOfThought}
                            <OptionInput value="cot">{m.cot()}</OptionInput>
                        {/if}
                    </SelectInput>
                </div>
                <!-- Special Type (plain/jailbreak/cot only) -->
                {#if promptItem.type === 'plain' || promptItem.type === 'jailbreak' || promptItem.type === 'cot'}
                    <div class="flex flex-col gap-0.5 min-w-0">
                        <span class="text-xs text-textcolor2">{m.specialType()}</span>
                        <SelectInput className="w-full min-w-0" bind:value={promptItem.type2}>
                            <OptionInput value="normal">{m.noSpecialType()}</OptionInput>
                            <OptionInput value="main">{m.mainPrompt()}</OptionInput>
                            <OptionInput value="globalNote">{m.globalNote()}</OptionInput>
                        </SelectInput>
                    </div>
                    <div class="flex flex-col gap-0.5 min-w-0">
                        <span class="text-xs text-textcolor2">{m.role()}</span>
                        <SelectInput className="w-full min-w-0" bind:value={promptItem.role}>
                            <OptionInput value="user">{m.user()}</OptionInput>
                            <OptionInput value="bot">{m.character()}</OptionInput>
                            <OptionInput value="system">{m.systemPrompt()}</OptionInput>
                        </SelectInput>
                    </div>
                {/if}
                <!-- Role for block types (persona/description/authornote/memory) -->
                {#if promptItem.type === 'persona' || promptItem.type === 'description' || promptItem.type === 'authornote' || promptItem.type === 'memory'}
                    <div class="flex flex-col gap-0.5 min-w-0">
                        <span class="text-xs text-textcolor2">{m.role()}</span>
                        <SelectInput className="w-full min-w-0" value={promptItem.role2 ?? 'system'} onchange={(event: Event & { currentTarget: EventTarget & HTMLSelectElement }) => {
                            if(promptItem.type === 'persona' || promptItem.type === 'description' || promptItem.type === 'authornote' || promptItem.type === 'memory'){
                                const role = event.currentTarget.value
                                if(role === 'user' || role === 'bot' || role === 'system'){
                                    promptItem.role2 = role
                                }
                            }
                        }}>
                            <OptionInput value="user">{m.user()}</OptionInput>
                            <OptionInput value="bot">{m.character()}</OptionInput>
                            <OptionInput value="system">{m.systemPrompt()}</OptionInput>
                        </SelectInput>
                    </div>
                {/if}
                <!-- Custom inner format toggle for block types & authornote -->
                {#if promptItem.type === 'persona' || promptItem.type === 'description' || promptItem.type === 'authornote' || promptItem.type === 'memory'}
                    <div class="@xs:col-span-2 @2xl:col-span-1 pt-1">
                        <CheckInput
                            name={m.customInnerFormat()}
                            check={!!promptItem.innerFormat}
                            onChange={() => {
                                if(promptItem.type === 'persona' || promptItem.type === 'description' || promptItem.type === 'authornote' || promptItem.type === 'memory'){
                                    promptItem.innerFormat = promptItem.innerFormat ? undefined : "{{slot}}"
                                }
                            }}
                        />
                    </div>
                {/if}
                <!-- Cache role -->
                {#if promptItem.type === 'cache'}
                    <div class="flex flex-col gap-0.5 min-w-0">
                        <span class="text-xs text-textcolor2">{m.role()}</span>
                        <SelectInput className="w-full min-w-0" bind:value={promptItem.role}>
                            <OptionInput value="all">{m.all()}</OptionInput>
                            <OptionInput value="user">{m.user()}</OptionInput>
                            <OptionInput value="assistant">{m.character()}</OptionInput>
                            <OptionInput value="system">{m.systemPrompt()}</OptionInput>
                        </SelectInput>
                    </div>
                {/if}
            </div>
        </div>
    {/if}
</div>
