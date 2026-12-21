<script lang="ts">
    import { CheckIcon, XIcon } from '@lucide/svelte';
    import * as m from "src/paraglide/messages";
    import type { RangeResult } from 'src/ts/parser/partialEdit';

    interface Props {
        editText: string;
        selectedRange: RangeResult | null;
        lineHeight: number;
        zoomsize: number;
        onSave: () => void;
        onCancel: () => void;
    }

    let {
        editText = $bindable(''),
        selectedRange,
        lineHeight,
        zoomsize,
        onSave,
        onCancel,
    }: Props = $props();
    let textareaRef: HTMLTextAreaElement | null = $state(null);

    function handleKeydown(e: KeyboardEvent) {
        if (e.key === 'Escape') {
            onCancel();
        } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            onSave();
        }
    }

    // Auto-adjust textarea height
    function adjustHeight() {
        if (textareaRef) {
            textareaRef.style.height = 'auto';
            textareaRef.style.height = Math.max(60, textareaRef.scrollHeight) + 'px';
        }
    }

    /**
     * Focuses the textarea, adjusts its height and scrolls the button row
     * into view once the modal has settled.
     *
     * 모달이 안정화되면 텍스트 에어리어에 포커스를 주고 높이를 조정한 뒤
     * 버튼 행을 뷰 안으로 스크롤합니다.
     */
    export function focusTextarea() {
        const textarea = textareaRef;
        if (!textarea) return;
        textarea.focus();
        adjustHeight();
        setTimeout(() => {
            const buttonsEl = textarea.closest('.partial-edit-modal')?.querySelector('.partial-edit-buttons');
            if (buttonsEl) {
                buttonsEl.scrollIntoView({ behavior: 'instant', block: 'nearest' });
            }
        }, 200);
    }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div class="partial-edit-overlay" onclick={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
    <div class="partial-edit-modal">
        <div class="partial-edit-header">
            <span class="partial-edit-title">{m.partialEdit_editModalTitle()}</span>
            {#if selectedRange}
                <div class="partial-match-meta">
                    <span class="partial-match-hint">
                        {m.partialEdit_matchFound({ method: selectedRange.method })}
                    </span>
                    <span class="partial-match-confidence" class:low-confidence={selectedRange.confidence < 0.7}>
                        {(selectedRange.confidence * 100).toFixed(0)}%
                    </span>
                </div>
            {/if}
        </div>
        <textarea
            bind:this={textareaRef}
            bind:value={editText}
            class="partial-edit-textarea"
            onkeydown={handleKeydown}
            oninput={adjustHeight}
            style:font-size="{0.875 * (zoomsize / 100)}rem"
            style:line-height="{lineHeight * (zoomsize / 100)}rem"
        ></textarea>
        <div class="partial-edit-buttons">
            <button
                type="button"
                class="partial-edit-save-btn"
                onclick={onSave}
                title="{m.partialEdit_saveShortcut()}"
            >
                <CheckIcon size={14} />
                <span>{m.partialEdit_save()}</span>
            </button>
            <button
                type="button"
                class="partial-edit-cancel-btn"
                onclick={onCancel}
                title="{m.partialEdit_cancelShortcut()}"
            >
                <XIcon size={14} />
                <span>{m.partialEdit_cancel()}</span>
            </button>
        </div>
    </div>
</div>

<style>
    .partial-edit-modal {
        background: var(--risu-theme-bgcolor, #fff);
        border-radius: 12px;
        padding: 20px;
        width: 50vw;
        max-width: 1600px;
        min-width: 400px;
        max-height: 80vh;
        display: flex;
        flex-direction: column;
        gap: 12px;
        box-shadow: 0 8px 32px rgba(0, 0, 0, 0.2);
    }

    .partial-edit-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
    }

    .partial-edit-title {
        font-weight: 600;
        font-size: 16px;
        color: var(--risu-theme-textcolor, #000);
    }

    .partial-edit-textarea {
        width: 100%;
        min-height: 120px;
        max-height: 50vh;
        padding: 12px;
        border: 1px solid var(--risu-theme-darkborderc, #ddd);
        border-radius: 8px;
        background: var(--risu-theme-darkbg, #f5f5f5);
        color: var(--risu-theme-textcolor, #000);
        font-family: inherit;
        resize: vertical;
        box-sizing: border-box;
    }

    .partial-edit-textarea:focus {
        outline: none;
        border-color: #3b82f6;
        box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.15);
    }
</style>