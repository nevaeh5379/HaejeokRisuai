<div 
bind:this={textareaInput}
    class={"rs-textareainput border border-darkborderc relative n-scroll focus-within:border-borderc rounded-md shadow-xs text-textcolor bg-transparent focus-within:ring-borderc focus-within:ring-2 focus-within:outline-hidden transition-colors duration-200 z-20 focus-within:z-40" + ((className) ? (' ' + className) : '')} 
    class:text-sm={size === 'sm' || (size === 'default' && $textAreaTextSize === 1)}
    class:text-md={size === 'md' || (size === 'default' && $textAreaTextSize === 2)}
    class:text-lg={size === 'lg' || (size === 'default' && $textAreaTextSize === 3)}
    class:text-xl={size === 'xl'}
    class:text-xs={size === 'xs' || (size === 'default' && $textAreaTextSize === 0)}
    class:w-full={fullwidth}
    class:h-20={height === '20' || (height === 'default' && $textAreaSize === -5)}
    class:h-24={height === '24' || (height === 'default' && $textAreaSize === -4)}
    class:h-28={height === '28' || (height === 'default' && $textAreaSize === -3)}
    class:h-32={height === '32' || (height === 'default' && $textAreaSize === -2)}
    class:h-36={height === '36' || (height === 'default' && $textAreaSize === -1)}
    class:h-40={height === 'default' && $textAreaSize === 0}
    class:h-44={height === 'default' && $textAreaSize === 1}
    class:h-48={height === 'default' && $textAreaSize === 2}
    class:h-52={height === 'default' && $textAreaSize === 3}
    class:h-56={height === 'default' && $textAreaSize === 4}
    class:h-60={height === 'default' && $textAreaSize === 5}
    class:h-full={height === 'full'}
    class:min-h-20={height === '20' || (height === 'default' && $textAreaSize === -5)}
    class:min-h-24={height === '24' || (height === 'default' && $textAreaSize === -4)}
    class:min-h-28={height === '28' || (height === 'default' && $textAreaSize === -3)}
    class:min-h-32={height === '32' || (height === 'default' && $textAreaSize === -2)}
    class:min-h-36={height === '36' || (height === 'default' && $textAreaSize === -1)}
    class:min-h-40={height === 'default' && $textAreaSize === 0}
    class:min-h-48={height === 'default' && $textAreaSize === 1}
    class:min-h-56={height === 'default' && $textAreaSize === 2}
    class:min-h-64={height === 'default' && $textAreaSize === 3}
    class:min-h-72={height === 'default' && $textAreaSize === 4}
    class:min-h-80={height === 'default' && $textAreaSize === 5}
    class:mb-4={margin === 'bottom'}
    class:mb-2={margin === 'both'}
    class:mt-4={margin === 'top'}
    class:mt-2={margin === 'both'}
    class:shrink-0={settings.resizeTextarea}
    class:overflow-visible={settings.resizeTextarea}
    bind:this={highlightDom}
    onfocusout={() => {
        hideAutoComplete()
    }}
>
    {#if !highlight || $disableHighlight}
        <textarea
            class="w-full h-full bg-transparent focus-within:outline-hidden resize-none absolute top-0 left-0 z-50 overflow-y-auto"
            class:px-4={padding}
            class:py-2={padding}
            {autocomplete}
            {placeholder}
            id={id}
            bind:value={value}
            oninput={(e) => {
                if(optimaizedInput){
                    if(inpa++ > 10){
                        value = e.currentTarget.value
                        inpa = 0
                        onInput()
                    }
                }
                else{
                    value = e.currentTarget.value
                    onInput()
                }
            }}
            onchange={(e) => {
                if(optimaizedInput){
                    value = e.currentTarget.value
                    onInput()
                }
                onchange(e)
            }}
            onkeydown={(e) => {
                handlePopupEditorHotkey(e)
            }}
            oncontextmenu={(e) => {
                handlePopupEditorContextMenu(e)
            }}
            ontouchstart={(e) => {
                handleTouchStart(e)
            }}
            ontouchmove={(e) => {
                handleTouchMove(e)
            }}
            ontouchend={() => {
                clearLongPressTimer()
            }}
            ontouchcancel={() => {
                clearLongPressTimer()
            }}
></textarea>
{:else}
    <div
        class="w-full h-full bg-transparent focus-within:outline-hidden resize-none absolute top-0 left-0 z-50 overflow-y-auto px-4 py-2 wrap-break-word whitespace-pre-wrap"
        contenteditable="true"
        bind:textContent={value}
        onkeydown={(e) => {
            if(handlePopupEditorHotkey(e)){
                return
            }
            handleKeyDown(e)
            onInput()
        }}
        oncontextmenu={(e) => {
            handlePopupEditorContextMenu(e)
        }}
        ontouchstart={(e) => {
            handleTouchStart(e)
        }}
        ontouchmove={(e) => {
            handleTouchMove(e)
        }}
        ontouchend={() => {
            clearLongPressTimer()
        }}
        ontouchcancel={() => {
            clearLongPressTimer()
        }}
        role="textbox"
        tabindex="0"
        oninput={() => {
            autoComplete()
        }}
        onchange={(e) => {
            onchange(e)
        }}
        bind:this={inputDom}
        translate="no"
    >{value}</div>
{/if}
    {#if showPopupEditorButton}
        <button
            type="button"
            class="absolute top-1.5 right-1.5 z-60 p-1.5 rounded bg-darkbg/80 border border-darkborderc text-textcolor2 hover:text-textcolor active:scale-95 transition touch-manipulation"
            title={m.hotkeyDesc_popupEditor()}
            aria-label={m.hotkeyDesc_popupEditor()}
            onclick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                openPopupEditor()
            }}
        >
            <Maximize2 size={14} />
        </button>
    {/if}
    <div class="hidden absolute z-100 bg-bgcolor border border-darkborderc p-2 flex-col" bind:this={autoCompleteDom}>
        {#each autocompleteContents as content, i (content)}
            <button class="w-full text-left py-1 px-2 bg-bgcolor" class:text-blue-500={selectingAutoComplete === i} onclick={() => {
                insertContent(content)
            }}>{content}</button>
        {/each}
    </div>
    {#if settings.resizeTextarea}
    <div id="resize-handle" class="resize-handle  absolute -right-3 -bottom-3 w-10 h-10 pt-2 pl-2 pb-4 pr-4 z-1000 cursor-ns-resize touch-none [&>svg]:size-full" style:color="var(--risu-theme-darkborderc)" role="separator" bind:this={resizeHandle} onpointerdown={startResize} use:rawHtml={resizeIcon}></div>
    {/if}
</div>
<script lang="ts">
    import { Maximize2 } from '@lucide/svelte';
    import { textAreaSize, textAreaTextSize } from 'src/ts/gui/guisize'
    import { highlighter, getNewHighlightId, removeHighlight, AllCBS } from 'src/ts/gui/highlight'
    import { sleep } from 'src/ts/util/util';
    import { onDestroy, onMount } from 'svelte';
    import { disableHighlight, MobileGUI, popUpEditorStore } from 'src/ts/core/stores.svelte';
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import type { Hotkey } from "@risuai/protocol/domain/hotkeys.ts";
    import { isMobile, isMobileOrTablet } from 'src/ts/core/platform'
    import { hotkeyMatches } from 'src/ts/gui/hotkey';
    import * as m from "src/paraglide/messages";
  import resizeIcon from 'src/etc/resizeIcon.svg?raw'
    import { rawHtml } from './htmlAction';
    interface Props {
        size?: 'xs'|'sm'|'md'|'lg'|'xl'|'default';
        autocomplete?: 'on'|'off';
        placeholder?: string;
        value: string;
        id?: string;
        padding?: boolean;
        margin?: "none"|"top"|"bottom"|"both";
        onInput?: () => void;
        fullwidth?: boolean;
        height?: '20'|'24'|'28'|'32'|'36'|'full'|'default';
        className?: string;
        optimaizedInput?: boolean;
        highlight?: boolean;
        onchange?: (e: { currentTarget: HTMLTextAreaElement|HTMLDivElement }) => void;
        popupLanguage?: string;
    }

    let {
        size = 'default',
        autocomplete = 'off',
        placeholder = '',
        value = $bindable(),
        id = undefined,
        padding = true,
        margin = "none",
        onInput = () => {},
        fullwidth = false,
        height = 'default',
        className = '',
        optimaizedInput = true,
        highlight = false,
        onchange = () => {},
        popupLanguage = 'markdown'
    }: Props = $props();
    const settingsKeys = ["resizeTextarea", "hotkeys", "longPressToPopupEditor"] as const;
    const settingsDefaults: {
        resizeTextarea: boolean;
        hotkeys: Hotkey[];
        longPressToPopupEditor: boolean;
    } = { resizeTextarea: false, hotkeys: [], longPressToPopupEditor: false };
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(settingsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(settingsKeys);
        },
    });
    const settings = $derived({ ...settingsDefaults, ...(settingsQuery.data ?? {}) });
    let selectingAutoComplete = $state(0)
    // TODO: Review if highlight prop can change dynamically - if so, this needs to be reactive
    // svelte-ignore state_referenced_locally
    let highlightId = highlight ? getNewHighlightId() : 0
    let inpa = $state(0)
    let highlightDom = $state<HTMLDivElement>()
    let autoCompleteDom = $state<HTMLDivElement>()
    let autocompleteContents:string[] = $state([])
    let inputDom = $state<HTMLDivElement>()
    let textareaInput = $state<HTMLDivElement>()
    let resizeHandle = $state<HTMLDivElement>()
    let isPopupEditing = $state(false)
    let longPressTimer: ReturnType<typeof setTimeout> | null = null
    let touchStartX = 0
    let touchStartY = 0
    const showPopupEditorButton = $derived(isMobileOrTablet() || $MobileGUI)

    function openPopupEditor() {
        if (isPopupEditing) return
        clearLongPressTimer()
        if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur()
        }
        isPopupEditing = true
        popUpEditorStore.value = value ?? ''
        popUpEditorStore.mode = 'default'
        popUpEditorStore.language = popupLanguage
        popUpEditorStore.open = true
    }

    function handlePopupEditorHotkey(e: KeyboardEvent): boolean {
        const popupHotkey = settings.hotkeys.find(hk => hk.action === 'popupEditor')
        if (
            (e.ctrlKey || e.shiftKey || e.altKey)
            && popupHotkey
            && hotkeyMatches(popupHotkey, e)
        ) {
            e.preventDefault()
            openPopupEditor()
            return true
        }
        return false
    }

    function handlePopupEditorContextMenu(e: MouseEvent) {
        if (settings.longPressToPopupEditor) {
            e.preventDefault()
            openPopupEditor()
        }
    }

    function clearLongPressTimer() {
        if (longPressTimer !== null) {
            clearTimeout(longPressTimer)
            longPressTimer = null
        }
    }

    function handleTouchStart(e: TouchEvent) {
        if (!settings.longPressToPopupEditor || e.touches.length !== 1) {
            clearLongPressTimer()
            return
        }
        const touch = e.touches[0]
        touchStartX = touch.clientX
        touchStartY = touch.clientY
        clearLongPressTimer()
        longPressTimer = setTimeout(() => {
            longPressTimer = null
            openPopupEditor()
        }, 550)
    }

    function handleTouchMove(e: TouchEvent) {
        if (longPressTimer === null || e.touches.length !== 1) {
            clearLongPressTimer()
            return
        }
        const touch = e.touches[0]
        if (Math.abs(touch.clientX - touchStartX) > 10 || Math.abs(touch.clientY - touchStartY) > 10) {
            clearLongPressTimer()
        }
    }

    $effect(() => {
        if (isPopupEditing && !popUpEditorStore.open) {
            isPopupEditing = false
            value = popUpEditorStore.value
            onInput()
        }
    })

    /**
     * Finds autocomplete candidates from the current selection prefix.
     * 현재 선택 영역 접두사에서 자동완성 후보를 찾음.
     *
     * @param range - Current DOM selection range. 현재 DOM 선택 범위.
     * @returns Matching candidates, or null when no query is active. 일치 후보, 활성 쿼리가 없으면 null.
     */
    function findAutoCompleteCandidates(range: Range): string[] | null {
        const qValue = (range.startContainer).textContent ?? ''
        const splited = qValue.substring(0, range.startOffset).split('{{')
        if(splited.length === 1){
            return null
        }
        const qText = splited.pop() ?? ''
        const filtered = AllCBS.filter((cb) => cb.startsWith(qText))
        if(filtered.length === 0){
            return null
        }
        return filtered.slice(0, 10)
    }

    const autoComplete = () => {
        if(isMobile){
            return
        }
        //autocomplete
        selectingAutoComplete = 0
        const sel = window.getSelection()
        if(!sel){
            return
        }

        const range = sel.getRangeAt(0)
        const candidates = findAutoCompleteCandidates(range)
        if(candidates === null){
            hideAutoComplete()
            return
        }
        autocompleteContents = candidates

        if(!highlightDom || !autoCompleteDom){
            return
        }
        const hlRect = highlightDom.getBoundingClientRect()
        const rect = range.getBoundingClientRect()
        if(rect.top === 0 && rect.left === 0){
            hideAutoComplete()
            return
        }
        const top = rect.top - hlRect.top + 15
        const left = rect.left - hlRect.left
        autoCompleteDom.style.top = top + 'px'
        autoCompleteDom.style.left = left + 'px'
        autoCompleteDom.style.display = 'flex'
    }

    /**
     * Formats an autocomplete token for insertion into the editor.
     * 편집기에 삽입할 자동완성 토큰의 형식을 지정함.
     *
     * @param content - Selected autocomplete token. 선택된 자동완성 토큰.
     * @returns Token wrapped for CBS insertion. CBS 삽입용으로 감싼 토큰.
     */
    function formatAutoCompleteInsertion(content: string): string {
        if(content.endsWith(':')){
            return `{{${content}:`
        }
        if(content.startsWith('#')){
            return `{{${content} `
        }
        return `{{${content}}}`
    }

    const insertContent = (contentToInsert:string, type:'autoComplete'|'paste' = 'autoComplete') => {
        console.log(contentToInsert)
        const sel = window.getSelection()
        if(sel){
            const range = sel.getRangeAt(0)
            const content = (range.startContainer).textContent ?? ''
            let contentStart = content.substring(0, range.startOffset)
            const contentEnd = content.substring(range.startOffset)
            let insertedContent = contentToInsert
            if(type === 'autoComplete'){
                contentStart = contentStart.substring(0, contentStart.lastIndexOf('{{'))
                insertedContent = formatAutoCompleteInsertion(contentToInsert)
            }

            const cons = contentStart + insertedContent + contentEnd
            range.startContainer.textContent = cons
            hideAutoComplete()

            try {
                sel.collapse(range.startContainer, contentStart.length + insertedContent.length)
            } catch {
                // Selection collapse is best-effort after replacing content.
                // 내용 교체 후 선택 영역 접기는 최선 노력 방식.
            }
            //invoke onInput
            
            try {
                inputDom?.dispatchEvent(new Event('input'))
                inputDom?.dispatchEvent(new Event('change'))
            } catch {
                // Synthetic input/change dispatch is best-effort.
                // 합성 input/change 이벤트 전달은 최선 노력 방식.
            }
        }
    }

    const hideAutoComplete = () => {
        if(autoCompleteDom){
            autoCompleteDom.style.display = 'none'
        }
        selectingAutoComplete = 0
        autocompleteContents = []
    }

    onMount(() => {
        if(highlightDom){
            highlighter(highlightDom, highlightId)
        }
    })

    onDestroy(() => {
        clearLongPressTimer()
        removeHighlight(highlightId)
    })

    const highlightChange = async (value:string, highlightId:number) => {
        await sleep(1)
        if(highlightDom){
            highlighter(highlightDom, highlightId)
        }
    }

    const handleKeyDown = (e:KeyboardEvent) => {
        if(autocompleteContents.length >= 1){
            switch(e.key){
                case 'ArrowDown':
                    selectingAutoComplete = Math.min(selectingAutoComplete + 1, autocompleteContents.length - 1)
                    e.preventDefault()
                    return
                case 'ArrowUp':
                    selectingAutoComplete = Math.max(selectingAutoComplete - 1, 0)
                    e.preventDefault()
                    return
                case 'Enter':
                case 'Tab':
                    e.preventDefault()
                    insertContent(autocompleteContents[selectingAutoComplete])
                    return
                case 'Escape':
                    hideAutoComplete()
                    return
            }
        }
        if(e.key === 'Enter'){
            e.stopPropagation()
            e.preventDefault()
            insertTextAtSelection('\n')
        }
    }

    function insertTextAtSelection(txt:string) {
        const textToInsert = txt.replace(/\r/g, '')

        const div = inputDom;
        if (!div) return;
        const sel = window.getSelection();
        if (!sel) return;
        const text = div.textContent;
        const before = Math.min(sel.focusOffset, sel.anchorOffset);
        const after = Math.max(sel.focusOffset, sel.anchorOffset);
        let afterStr = text.substring(after);
        if (afterStr == "") afterStr = "\n";
        div.textContent = text.substring(0, before) + textToInsert + afterStr;
        sel.removeAllRanges();
        const range = document.createRange();
        const textNode = div.firstChild;
        if (textNode) {
            range.setStart(textNode, before + textToInsert.length);
            range.setEnd(textNode, before + textToInsert.length);
            sel.addRange(range);
        }
        try {
            div.dispatchEvent(new Event('input'))
            div.dispatchEvent(new Event('change'))
        } catch {
            // Synthetic input/change dispatch is best-effort.
            // 합성 input/change 이벤트 전달은 최선 노력 방식.
        }
    }
        
    $effect.pre(() => {
        void highlightChange(value, highlightId)
    });

    function startResize(event: PointerEvent) {
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        event.preventDefault();
        const textarea = textareaInput;
        const handle = resizeHandle;
        if (!textarea || !handle) return;
        const activeTextarea: HTMLDivElement = textarea;
        const activeHandle: HTMLDivElement = handle;
        const startY = event.clientY;
        const startHeight = activeTextarea.offsetHeight;

        activeHandle.setPointerCapture(event.pointerId);

        function resize(event: PointerEvent) {
            const deltaY = event.clientY - startY;
            activeTextarea.style.height = `${startHeight + deltaY}px`;
        }

         function stopResize() {
      activeHandle.removeEventListener('pointermove', resize);
      activeHandle.removeEventListener('pointerup', stopResize);
      activeHandle.removeEventListener('pointercancel', stopResize);
    }

    activeHandle.addEventListener('pointermove', resize);
    activeHandle.addEventListener('pointerup', stopResize);
    activeHandle.addEventListener('pointercancel', stopResize);
    }

</script>
