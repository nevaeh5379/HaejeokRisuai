<script lang="ts">
    import { createEventDispatcher, onDestroy } from 'svelte';
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import * as m from "src/paraglide/messages";
    import { 
        findAllOriginalRangesFromHtml,
        findAllOriginalRangesFromText,
        replaceRange,
        EDITABLE_BLOCK_SELECTORS,
        type RangeResultWithContext
    } from 'src/ts/parser/partialEdit';
    import {
        createButton,
        createMatchingState,
        hasTextContent,
        isMouseInButtonZone,
        matchingOptionsFor,
        type MatchingMode,
        type MatchingState,
    } from './partialEditHelpers';
    import PartialEditMatchSelectionModal from './PartialEditMatchSelectionModal.svelte';
    import PartialEditMatchFailedModal from './PartialEditMatchFailedModal.svelte';
    import PartialEditDeleteConfirmModal from './PartialEditDeleteConfirmModal.svelte';
    import PartialEditEditModal from './PartialEditEditModal.svelte';

    interface Props {
        messageData: string;
        bodyRoot: HTMLElement | null;
        blockEditEnabled?: boolean;
        dragEditEnabled?: boolean;
        translatedView?: boolean;
        getTranslationEditContext?: () => Promise<{ key: string; data: string } | null>;
    }

    let {
        messageData = $bindable(''),
        bodyRoot,
        blockEditEnabled = false,
        dragEditEnabled = false,
        translatedView = false,
        getTranslationEditContext,
    }: Props = $props();

    const settingsKeys = ["zoomsize", "lineHeight"] as const;
    const settingsDefaults = { zoomsize: 100, lineHeight: 1.25 };
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(settingsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(settingsKeys);
        },
    });
    const appSettings = $derived({
        ...settingsDefaults,
        ...(settingsQuery.data ?? {}),
    });

    const dispatch = createEventDispatcher<{
        save: { newData: string; target: 'original' | 'translation'; translationKey?: string };
    }>();

    // Min drag selection length
    const MIN_DRAG_SELECTION_LENGTH = 5;

    let isEditing = $state(false);
    let editText = $state('');
    let editModal: { focusTextarea: () => void } | null = $state(null);

    let isConfirmingDelete = $state(false);

    let matchingState = $state<MatchingState>(createMatchingState(messageData));
    let matchingRequestId = 0;

    function resetMatchingState() {
        matchingRequestId += 1;
        matchingState = createMatchingState(messageData);
    }

    let showMatchFailedModal = $state(false);

    const SELECTOR = EDITABLE_BLOCK_SELECTORS.join(', ');

    // Block edit state
    let blockButtonWrapper: HTMLDivElement | null = null;
    let currentHoveredBlock: HTMLElement | null = null;

    // Drag edit state
    let dragButtonWrapper: HTMLDivElement | null = null;
    let currentDragSelectedText: string = '';

    let isInViewport = $state(false);
    let isBlockActive = $derived(blockEditEnabled && isInViewport);
    let isDragActive = $derived(dragEditEnabled && isInViewport);

    // Show/hide block edit button
    function showBlockButton(block: HTMLElement) {
        if (currentHoveredBlock === block && blockButtonWrapper?.style.display === 'block') return;

        currentHoveredBlock = block;

        if (!blockButtonWrapper) {
            blockButtonWrapper = createButton(
                'partial-edit-btn-wrapper',
                startBlockEdit,
                startBlockDelete,
                (e: MouseEvent) => {
                    const relatedTarget = e.relatedTarget;
                    if (!(relatedTarget instanceof HTMLElement) || !currentHoveredBlock?.contains(relatedTarget)) {
                        hideBlockButton();
                    }
                },
            );
            document.body.appendChild(blockButtonWrapper);
        }

        // Calculate button position (fixed to viewport)
        // Place button at top-left of block
        const rect = block.getBoundingClientRect();
        const buttonHeight = 32;
        blockButtonWrapper.style.position = 'fixed';
        blockButtonWrapper.style.top = `${rect.top - buttonHeight - 4}px`;
        blockButtonWrapper.style.left = `${rect.left}px`;
        blockButtonWrapper.style.display = 'flex';
        blockButtonWrapper.style.gap = '4px';
        blockButtonWrapper.style.zIndex = '1000';
    }

    function hideBlockButton() {
        if (blockButtonWrapper) {
            blockButtonWrapper.style.display = 'none';
        }
        currentHoveredBlock = null;
    }

    // Show/hide drag edit button
    function showDragButton(rect: DOMRect) {
        if (!dragButtonWrapper) {
            dragButtonWrapper = createButton(
                'partial-edit-btn-wrapper partial-edit-drag-btn-wrapper',
                startDragEdit,
                startDragDelete,
            );
            document.body.appendChild(dragButtonWrapper);
        }

        // 72px: 2 buttons (32px*2) + gap(4px) + margin
        const buttonTotalWidth = 72;
        const centerX = (rect.left + rect.right) / 2;

        dragButtonWrapper.style.position = 'fixed';
        dragButtonWrapper.style.top = `${rect.bottom + 4}px`;
        dragButtonWrapper.style.left = `${centerX - buttonTotalWidth / 2}px`;
        dragButtonWrapper.style.display = 'flex';
        dragButtonWrapper.style.gap = '4px';
        dragButtonWrapper.style.zIndex = '1000';
    }

    function hideDragButton() {
        if (dragButtonWrapper) {
            dragButtonWrapper.style.display = 'none';
        }
        currentDragSelectedText = '';
    }

    async function getTranslationContextIfNeeded() {
        if (!translatedView || !getTranslationEditContext) {
            return null;
        }

        return await getTranslationEditContext();
    }

    /**
     * Builds the matching state for the resolved translation source, falling
     * back to the original message data.
     *
     * 해석된 번역 소스의 매칭 상태를 만들며, 원문 메시지 데이터를
     * 대체값으로 사용함.
     *
     * @param translationContext - Resolved translation context, if any. 해석된 번역 컨텍스트(있는 경우).
     * @returns Matching state bound to the source. 소스에 바인딩된 매칭 상태.
     */
    function createSourceMatchingState(translationContext: { key: string; data: string } | null): MatchingState {
        const nextState = createMatchingState(messageData);
        nextState.sourceType = translationContext ? 'translation' : 'original';
        nextState.sourceData = translationContext?.data ?? messageData;
        nextState.translationKey = translationContext?.key ?? null;
        return nextState;
    }

    async function findAndProcessMatches(
        mode: MatchingMode,
        elementOrText: HTMLElement | string,
        proceedCallback: (match: RangeResultWithContext) => void
    ) {
        if (!elementOrText || !messageData) return;

        const requestId = ++matchingRequestId;

        // Set matching options based on mode
        const options = matchingOptionsFor(mode);

        const translationContext = await getTranslationContextIfNeeded();
        if (requestId !== matchingRequestId) return;

        const nextState = createSourceMatchingState(translationContext);

        // Determine if matching from HTML element or text
        if (typeof elementOrText === 'string') {
            nextState.foundMatches = findAllOriginalRangesFromText(nextState.sourceData, elementOrText, options);
        } else {
            nextState.targetElement = elementOrText;
            nextState.originalHTML = elementOrText.innerHTML;
            nextState.foundMatches = findAllOriginalRangesFromHtml(nextState.sourceData, elementOrText, options);
        }

        matchingState = nextState;

        if (nextState.foundMatches.length === 0) {
            showMatchFailedModal = true;
            return;
        }

        resolveSingleMatch(mode, nextState, proceedCallback);

        hideBlockButton();
        hideDragButton();
    }

    /**
     * Proceeds automatically when a single unambiguous match exists and
     * otherwise opens the selection list for the current mode.
     *
     * 명확한 단일 매치가 있으면 자동으로 진행하고, 그 외에는 현재 모드의
     * 선택 목록을 엶.
     *
     * @param mode - Edit or delete mode. 편집 또는 삭제 모드.
     * @param nextState - Matching state with found matches. 찾은 매치가 있는 매칭 상태.
     * @param proceedCallback - Callback for the chosen match. 선택된 매치의 콜백.
     */
    function resolveSingleMatch(mode: MatchingMode, nextState: MatchingState, proceedCallback: (match: RangeResultWithContext) => void) {
        // Filter high-confidence matches
        const highConfidenceMatches = nextState.foundMatches.filter(m => m.confidence >= 0.95);

        if (highConfidenceMatches.length === 1) {
            proceedCallback(highConfidenceMatches[0]);
        } else if (nextState.foundMatches.length === 1) {
            proceedCallback(nextState.foundMatches[0]);
        } else {
            matchingState.mode = mode;
        }
    }

    // Start block edit/delete
    function startBlockEdit() {
        if (!currentHoveredBlock) return;
        void findAndProcessMatches('edit', currentHoveredBlock, proceedWithEdit);
    }

    function startBlockDelete() {
        if (!currentHoveredBlock) return;
        void findAndProcessMatches('delete', currentHoveredBlock, proceedWithDelete);
    }

    // Start drag edit/delete
    function startDragEdit() {
        if (!currentDragSelectedText) return;
        void findAndProcessMatches('edit', currentDragSelectedText, proceedWithEdit);
    }

    function startDragDelete() {
        if (!currentDragSelectedText) return;
        void findAndProcessMatches('delete', currentDragSelectedText, proceedWithDelete);
    }

    // Proceed with edit/delete after match found
    function proceedWithEdit(match: RangeResultWithContext) {
        matchingState.selectedRange = match;
        matchingState.mode = null;
        editText = matchingState.sourceData.slice(match.start, match.end);
        isEditing = true;

        // Focus textarea on next tick
        setTimeout(() => {
            editModal?.focusTextarea();
        }, 10);
    }

    // Select match from list
    function selectMatchAtIndex(index: number) {
        const match = matchingState.foundMatches.at(index);
        if (!match) return;

        if (matchingState.mode === 'edit') {
            proceedWithEdit(match);
        } else if (matchingState.mode === 'delete') {
            proceedWithDelete(match);
        }
    }

    // Cancel match selection (restore HTML if in edit mode)
    function cancelMatchSelection() {
        if (matchingState.mode === 'edit' && matchingState.targetElement && matchingState.originalHTML) {
            matchingState.targetElement.innerHTML = matchingState.originalHTML;
        }

        resetMatchingState();
    }

    // Save edited text
    function handleSave() {
        if (!matchingState.selectedRange) return;

        const newData = replaceRange(matchingState.sourceData, matchingState.selectedRange, editText);
        dispatch('save', {
            newData,
            target: matchingState.sourceType,
            translationKey: matchingState.translationKey ?? undefined,
        });

        closeEdit();
    }

    // Cancel editing
    function handleCancel() {
        if (matchingState.targetElement && matchingState.originalHTML) {
            matchingState.targetElement.innerHTML = matchingState.originalHTML;
        }
        closeEdit();
    }

    // Close edit mode
    function closeEdit() {
        isEditing = false;
        editText = '';
        resetMatchingState();
    }

    // Proceed with delete after match selected
    function proceedWithDelete(match: RangeResultWithContext) {
        matchingState.selectedRange = match;
        matchingState.mode = null;
        isConfirmingDelete = true;
    }

    // Confirm deletion
    function handleConfirmDelete() {
        if (!matchingState.selectedRange) return;

        let newData = replaceRange(matchingState.sourceData, matchingState.selectedRange, '');
        newData = newData.replace(/\n{3,}/g, '\n\n').trim();

        dispatch('save', {
            newData,
            target: matchingState.sourceType,
            translationKey: matchingState.translationKey ?? undefined,
        });
        closeDeleteConfirm();
    }

    // Cancel deletion
    function handleCancelDelete() {
        closeDeleteConfirm();
    }

    // Close delete confirmation
    function closeDeleteConfirm() {
        isConfirmingDelete = false;
        resetMatchingState();
    }

    // Check if mouse is over block button
    function isMouseOnBlockButton(mouseX: number, mouseY: number): boolean {
        if (!blockButtonWrapper || blockButtonWrapper.style.display === 'none') return false;
        const rect = blockButtonWrapper.getBoundingClientRect();
        return mouseX >= rect.left && mouseX <= rect.right &&
               mouseY >= rect.top && mouseY <= rect.bottom;
    }

    // Viewport detection (enable block/drag edit when in view)
    $effect(() => {
        if (!bodyRoot || (!blockEditEnabled && !dragEditEnabled)) return;

        const observer = new IntersectionObserver(
            ([entry]) => {
                isInViewport = entry.isIntersecting;
                if (!entry.isIntersecting) {
                    hideBlockButton();
                    hideDragButton();
                }
            },
            {
                threshold: [0, 0.1, 0.5, 1.0],
                rootMargin: '300px',
            }
        );

        observer.observe(bodyRoot);

        return () => {
            observer.disconnect();
            isInViewport = false;
        };
    });

    // Block hover detection (using elementFromPoint for precise detection)
    $effect(() => {
        if (!bodyRoot || !isBlockActive) return;

        let lastMouseX = 0;
        let lastMouseY = 0;
        let rafId: number | null = null;

        const handleMove = (e: MouseEvent) => {
            if (isEditing) return;
            
            const sel = window.getSelection();
            if (sel && !sel.isCollapsed) {
                hideBlockButton();
                return;
            }
            
            lastMouseX = e.clientX;
            lastMouseY = e.clientY;

            if (rafId !== null) return;
            rafId = requestAnimationFrame(() => {
                rafId = null;
                
                if (isMouseOnBlockButton(lastMouseX, lastMouseY)) {
                    return;
                }

                if (currentHoveredBlock) {
                    if (isMouseInButtonZone(lastMouseX, lastMouseY, currentHoveredBlock)) {
                        return;
                    }
                }

                const elementAtPoint = document.elementFromPoint(lastMouseX, lastMouseY);
                if (elementAtPoint) {
                    const block = elementAtPoint.closest<HTMLElement>(SELECTOR);
                    if (block && block !== bodyRoot && bodyRoot.contains(block) && hasTextContent(block)) {
                        showBlockButton(block);
                        return;
                    }
                }

                hideBlockButton();
            });
        };

        // mouseleave handler
        const handleLeave = (e: MouseEvent) => {
            if (isEditing) return;
            
            const relatedTarget = e.relatedTarget;
            
            if (relatedTarget instanceof HTMLElement && blockButtonWrapper?.contains(relatedTarget)) {
                return;
            }
            
            hideBlockButton();
        };

        const handleScroll = () => {
            if (isEditing) return;
            hideBlockButton();
        };

        // Listen at document level to include button area
        document.addEventListener('mousemove', handleMove);
        bodyRoot.addEventListener('mouseleave', handleLeave);
        document.addEventListener('scroll', handleScroll, true);

        return () => {
            document.removeEventListener('mousemove', handleMove);
            bodyRoot.removeEventListener('mouseleave', handleLeave);
            document.removeEventListener('scroll', handleScroll, true);
            if (rafId !== null) {
                cancelAnimationFrame(rafId);
            }
        };
    });

    // Drag selection detection
    $effect(() => {
        if (!bodyRoot || !isDragActive) return;

        let debounceTimer: ReturnType<typeof setTimeout> | null = null;

        const handleSelectionChange = () => {
            if (isEditing || isConfirmingDelete || matchingState.mode) return;

            // Debounce: wait for selection to stabilize
            if (debounceTimer) clearTimeout(debounceTimer);
            debounceTimer = setTimeout(() => {
                const sel = window.getSelection();
                if (!sel || sel.isCollapsed || !sel.toString().trim()) {
                    hideDragButton();
                    return;
                }

                // Check if selection is within bodyRoot
                const range = sel.getRangeAt(0);
                const ancestor = range.commonAncestorContainer;
                const ancestorEl = ancestor instanceof Element
                    ? ancestor
                    : ancestor.parentElement;

                if (!ancestorEl || !bodyRoot.contains(ancestorEl)) {
                    hideDragButton();
                    return;
                }

                // Position button based on selection bounds
                const rect = range.getBoundingClientRect();
                if (rect.width === 0 && rect.height === 0) {
                    hideDragButton();
                    return;
                }

                // Check selection text length
                const selectedText = sel.toString();
                if (selectedText.length < MIN_DRAG_SELECTION_LENGTH) {
                    hideDragButton();
                    return;
                }

                // Save selected text and show button
                currentDragSelectedText = selectedText;
                showDragButton(rect);
            }, 150);
        };

        const handleDragScroll = () => {
            if (isEditing) return;
            hideDragButton();
        };

        const handleMouseDown = (e: MouseEvent) => {
            if (isEditing || isConfirmingDelete || matchingState.mode) return;
            const target = e.target;
            if (dragButtonWrapper && target instanceof Node && dragButtonWrapper.contains(target)) return;
            hideDragButton();
        };

        document.addEventListener('selectionchange', handleSelectionChange);
        document.addEventListener('scroll', handleDragScroll, true);
        document.addEventListener('mousedown', handleMouseDown);

        return () => {
            document.removeEventListener('selectionchange', handleSelectionChange);
            document.removeEventListener('scroll', handleDragScroll, true);
            document.removeEventListener('mousedown', handleMouseDown);
            if (debounceTimer) clearTimeout(debounceTimer);
        };
    });

    // Cleanup on component unmount
    onDestroy(() => {
        matchingRequestId += 1;
        if (blockButtonWrapper) {
            blockButtonWrapper.remove();
            blockButtonWrapper = null;
        }
        if (dragButtonWrapper) {
            dragButtonWrapper.remove();
            dragButtonWrapper = null;
        }
    });
</script>

<!-- Match failed modal -->
{#if showMatchFailedModal}
    <PartialEditMatchFailedModal onConfirm={() => showMatchFailedModal = false} />
{/if}

<!-- Delete confirmation modal -->
{#if isConfirmingDelete}
    <PartialEditDeleteConfirmModal
        selectedRange={matchingState.selectedRange}
        sourceData={matchingState.sourceData}
        onConfirm={handleConfirmDelete}
        onCancel={handleCancelDelete}
    />
{/if}

<!-- Match selection modal (shared for edit/delete) -->
{#if matchingState.mode === 'edit'}
    <PartialEditMatchSelectionModal
        matches={matchingState.foundMatches}
        title={m.partialEdit_selectMatch()}
        sourceData={matchingState.sourceData}
        onSelect={selectMatchAtIndex}
        onCancel={cancelMatchSelection}
    />
{:else if matchingState.mode === 'delete'}
    <PartialEditMatchSelectionModal
        matches={matchingState.foundMatches}
        title={m.partialEdit_selectDeleteMatch()}
        sourceData={matchingState.sourceData}
        onSelect={selectMatchAtIndex}
        onCancel={cancelMatchSelection}
    />
{/if}

<!-- Edit modal (shown only during edit) -->
{#if isEditing}
    <PartialEditEditModal
        bind:this={editModal}
        bind:editText={editText}
        selectedRange={matchingState.selectedRange}
        lineHeight={appSettings.lineHeight}
        zoomsize={appSettings.zoomsize}
        onSave={handleSave}
        onCancel={handleCancel}
    />
{/if}

<style>
    :global(.partial-edit-btn-wrapper) {
        display: none;
    }

    :global(.partial-edit-btn) {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 32px;
        height: 32px;
        padding: 8px;
        background: var(--risu-theme-darkbutton, #374151);
        border: 1px solid var(--risu-theme-darkborderc, #4b5563);
        border-radius: 6px;
        cursor: pointer;
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.25);
        transition: all 0.15s ease;
        color: var(--risu-theme-textcolor, #f5f5f5);
    }

    :global(.partial-edit-btn-edit:hover) {
        background: var(--risu-theme-selected, #44475a);
        border-color: var(--risu-theme-borderc, #6272a4);
        color: var(--risu-theme-textcolor, #f5f5f5);
    }

    :global(.partial-edit-btn-delete:hover) {
        background: var(--risu-theme-selected, #44475a);
        border-color: var(--risu-theme-draculared, #ef4444);
        color: var(--risu-theme-draculared, #ef4444);
    }

    :global(.partial-edit-overlay) {
        position: fixed;
        top: 0;
        left: 0;
        right: 0;
        bottom: 0;
        background: rgba(0, 0, 0, 0.4);
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 10000;
    }

    :global(.partial-edit-buttons) {
        display: flex;
        gap: 8px;
        justify-content: flex-end;
    }

    :global(.partial-edit-save-btn),
    :global(.partial-edit-cancel-btn) {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 8px 16px;
        border: none;
        border-radius: 6px;
        font-size: 14px;
        font-weight: 500;
        cursor: pointer;
        transition: all 0.15s ease;
    }

    :global(.partial-edit-save-btn) {
        background: #3b82f6;
        color: white;
    }

    :global(.partial-edit-save-btn:hover) {
        background: #2563eb;
    }

    :global(.partial-edit-cancel-btn) {
        background: #6b7280;
        color: white;
    }

    :global(.partial-edit-cancel-btn:hover) {
        background: #4b5563;
    }

    :global(.partial-match-meta) {
        display: flex;
        align-items: center;
        gap: 8px;
    }

    :global(.partial-match-hint) {
        font-size: 12px;
        color: var(--risu-theme-textcolor, #000);
    }

    :global(.partial-match-confidence) {
        font-size: 11px;
        font-weight: 600;
        padding: 2px 6px;
        border-radius: 4px;
        background: #10b981;
        color: white;
    }

    :global(.partial-match-confidence.low-confidence) {
        background: #f59e0b;
    }
</style>