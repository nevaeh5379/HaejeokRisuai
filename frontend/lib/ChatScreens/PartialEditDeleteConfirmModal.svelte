<script lang="ts">
    import { CheckIcon, XIcon } from '@lucide/svelte';
    import * as m from "src/paraglide/messages";
    import type { RangeResult } from 'src/ts/parser/partialEdit';

    interface Props {
        selectedRange: RangeResult | null;
        sourceData: string;
        onConfirm: () => void;
        onCancel: () => void;
    }

    let { selectedRange, sourceData, onConfirm, onCancel }: Props = $props();
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div class="partial-edit-overlay" onclick={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
    <div class="partial-delete-modal">
        <div class="partial-delete-header">
            <span class="partial-delete-title">{m.partialEdit_deleteModalTitle()}</span>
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
        <p class="partial-delete-message">{m.partialEdit_deleteConfirmMessage()}</p>
        <div class="partial-delete-preview">
            {selectedRange ? sourceData.slice(selectedRange.start, selectedRange.end).slice(0, 200) : ''}{selectedRange && sourceData.slice(selectedRange.start, selectedRange.end).length > 200 ? '...' : ''}
        </div>
        <div class="partial-edit-buttons">
            <button
                type="button"
                class="partial-delete-confirm-btn"
                onclick={onConfirm}
            >
                <CheckIcon size={14} />
                <span>{m.partialEdit_deleteYes()}</span>
            </button>
            <button
                type="button"
                class="partial-edit-cancel-btn"
                onclick={onCancel}
            >
                <XIcon size={14} />
                <span>{m.partialEdit_deleteNo()}</span>
            </button>
        </div>
    </div>
</div>

<style>
    .partial-delete-modal {
        background: var(--risu-theme-bgcolor, #fff);
        border-radius: 12px;
        padding: 20px;
        width: 50vw;
        max-width: 1600px;
        min-width: 400px;
        display: flex;
        flex-direction: column;
        gap: 12px;
        box-shadow: 0 8px 32px rgba(0, 0, 0, 0.2);
    }

    .partial-delete-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
    }

    .partial-delete-title {
        font-weight: 600;
        font-size: 16px;
        color: var(--risu-theme-textcolor, #000);
    }

    .partial-delete-message {
        font-size: 14px;
        color: var(--risu-theme-textcolor, #000);
        margin: 0;
    }

    .partial-delete-preview {
        padding: 12px;
        background: var(--risu-theme-darkbg, #f5f5f5);
        border-radius: 8px;
        font-size: 13px;
        color: var(--risu-theme-textcolor, #000);
        max-height: 100px;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .partial-delete-confirm-btn {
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
        background: #ef4444;
        color: white;
    }

    .partial-delete-confirm-btn:hover {
        background: #dc2626;
    }
</style>