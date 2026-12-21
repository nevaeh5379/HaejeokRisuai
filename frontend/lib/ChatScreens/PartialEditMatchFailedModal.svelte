<script lang="ts">
    import { CheckIcon } from '@lucide/svelte';
    import * as m from "src/paraglide/messages";

    interface Props {
        onConfirm: () => void;
    }

    let { onConfirm }: Props = $props();
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div class="partial-edit-overlay" onclick={(e) => { if (e.target === e.currentTarget) onConfirm(); }}>
    <div class="partial-match-failed-modal">
        <div class="partial-match-failed-header">
            <span class="partial-match-failed-title">{m.partialEdit_matchFailedTitle()}</span>
        </div>
        <p class="partial-match-failed-message">{m.partialEdit_matchFailedMessage()}</p>
        <div class="partial-edit-buttons">
            <button
                type="button"
                class="partial-edit-save-btn"
                onclick={onConfirm}
            >
                <CheckIcon size={14} />
                <span>{m.confirm()}</span>
            </button>
        </div>
    </div>
</div>

<style>
    .partial-match-failed-modal {
        background: var(--risu-theme-bgcolor, #fff);
        border-radius: 12px;
        padding: 20px;
        width: 50vw;
        max-width: 500px;
        min-width: 320px;
        display: flex;
        flex-direction: column;
        gap: 16px;
        box-shadow: 0 8px 32px rgba(0, 0, 0, 0.2);
    }

    .partial-match-failed-header {
        display: flex;
        align-items: center;
        gap: 8px;
    }

    .partial-match-failed-title {
        font-weight: 600;
        font-size: 16px;
        color: var(--risu-theme-textcolor, #000);
    }

    .partial-match-failed-message {
        font-size: 14px;
        color: var(--risu-theme-textcolor, #000);
        margin: 0;
        line-height: 1.5;
    }
</style>