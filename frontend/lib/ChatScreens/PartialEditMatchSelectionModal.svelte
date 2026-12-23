<script lang="ts">
    import { XIcon } from '@lucide/svelte';
    import * as m from "src/paraglide/messages";
    import type { RangeResultWithContext } from 'src/ts/parser/partialEdit';

    interface Props {
        matches: RangeResultWithContext[];
        title: string;
        sourceData: string;
        onSelect: (index: number) => void;
        onCancel: () => void;
    }

    let { matches, title, sourceData, onSelect, onCancel }: Props = $props();
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div class="partial-edit-overlay" onclick={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
    <div class="partial-match-selection-modal">
        <div class="match-selection-header">
            <span class="match-selection-title">{title}</span>
            <span class="match-count">{matches.length} {m.partialEdit_matchesFound()}</span>
        </div>
        <div class="match-list">
            {#each matches as match, i (i)}
                <!-- svelte-ignore a11y_no_static_element_interactions -->
                <!-- svelte-ignore a11y_click_events_have_key_events -->
                <div class="match-item" onclick={() => onSelect(i)}>
                    <div class="match-meta">
                        <span class="match-line">{m.partialEdit_lineNumber({ line: match.lineNumber })}</span>
                        <span class="match-confidence" class:high-confidence={match.confidence >= 0.95} class:medium-confidence={match.confidence >= 0.7 && match.confidence < 0.95} class:low-confidence={match.confidence < 0.7}>
                            {(match.confidence * 100).toFixed(0)}%
                        </span>
                        <span class="match-method">{match.method}</span>
                    </div>
                    {#if match.contextBefore}
                        <div class="match-context-before">{match.contextBefore}</div>
                    {/if}
                    <div class="match-text">
                        {sourceData.slice(match.start, match.end).slice(0, 150)}{sourceData.slice(match.start, match.end).length > 150 ? '...' : ''}
                    </div>
                    {#if match.contextAfter}
                        <div class="match-context-after">{match.contextAfter}</div>
                    {/if}
                </div>
            {/each}
        </div>
        <div class="partial-edit-buttons">
            <button
                type="button"
                class="partial-edit-cancel-btn"
                onclick={onCancel}
            >
                <XIcon size={14} />
                <span>{m.cancel()}</span>
            </button>
        </div>
    </div>
</div>

<style>
    /* Match Selection Modal */
    .partial-match-selection-modal {
        background: var(--risu-theme-bgcolor, #fff);
        border-radius: 12px;
        padding: 20px;
        width: 50vw;
        max-width: 1200px;
        min-width: 400px;
        max-height: 80vh;
        display: flex;
        flex-direction: column;
        gap: 16px;
        box-shadow: 0 8px 32px rgba(0, 0, 0, 0.2);
    }

    .match-selection-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding-bottom: 12px;
        border-bottom: 1px solid var(--risu-theme-darkborderc, #ddd);
    }

    .match-selection-title {
        font-weight: 600;
        font-size: 16px;
        color: var(--risu-theme-textcolor, #000);
    }

    .match-count {
        font-size: 13px;
        font-weight: 500;
        padding: 4px 10px;
        border-radius: 12px;
        background: var(--risu-theme-darkbg, #f5f5f5);
        color: var(--risu-theme-textcolor, #000);
    }

    .match-list {
        display: flex;
        flex-direction: column;
        gap: 12px;
        overflow-y: auto;
        max-height: calc(80vh - 160px);
        padding: 4px;
    }

    .match-item {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 16px;
        border: 1px solid var(--risu-theme-darkborderc, #ddd);
        border-radius: 8px;
        background: var(--risu-theme-darkbg, #f9f9f9);
        cursor: pointer;
        transition: all 0.15s ease;
    }

    .match-item:hover {
        background: var(--risu-theme-bgcolor, #fff);
        border-color: #3b82f6;
        box-shadow: 0 2px 8px rgba(59, 130, 246, 0.2);
        transform: translateY(-1px);
    }

    .match-meta {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
    }

    .match-line {
        font-size: 12px;
        font-weight: 500;
        color: var(--risu-theme-textcolor, #000);
        background: var(--risu-theme-bgcolor, #fff);
        padding: 2px 8px;
        border-radius: 4px;
    }

    .match-confidence {
        font-size: 11px;
        font-weight: 600;
        padding: 3px 8px;
        border-radius: 4px;
        color: white;
    }

    .match-confidence.high-confidence {
        background: #10b981;
    }

    .match-confidence.medium-confidence {
        background: #3b82f6;
    }

    .match-confidence.low-confidence {
        background: #f59e0b;
    }

    .match-method {
        font-size: 11px;
        font-weight: 500;
        padding: 2px 6px;
        border-radius: 4px;
        background: var(--risu-theme-bgcolor, #fff);
        color: var(--risu-theme-textcolor, #000);
        font-family: monospace;
    }

    .match-context-before,
    .match-context-after {
        font-size: 12px;
        color: var(--risu-theme-textcolor, #000);
        padding: 8px 12px;
        background: var(--risu-theme-bgcolor, #fff);
        border-radius: 6px;
        border-left: 3px solid var(--risu-theme-darkborderc, #ddd);
        line-height: 1.5;
        font-style: italic;
        white-space: pre-line;
    }

    .match-text {
        font-size: 13px;
        color: var(--risu-theme-textcolor, #000);
        padding: 10px 12px;
        background: var(--risu-theme-bgcolor, #fff);
        border-radius: 6px;
        border-left: 3px solid #3b82f6;
        line-height: 1.5;
        font-weight: 500;
        white-space: pre-line;
    }
</style>