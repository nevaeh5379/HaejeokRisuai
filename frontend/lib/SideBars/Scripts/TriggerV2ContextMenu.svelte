<script lang="ts">
    import * as m from "src/paraglide/messages";
    import type { triggerEffect } from "@risuai/protocol/domain/triggers.ts";

    interface Props {
        style: string;
        selectedTriggerIndices: number[];
        selectMode: number;
        currentEffect: triggerEffect | undefined;
        onEditEffect: () => void;
        onCopyEffect: () => void;
        onDeleteEffect: () => void;
        onPasteEffect: () => void;
        onCopyTrigger: () => void;
        onPasteTrigger: () => void;
        onDeleteTrigger: () => void;
    }

    let {
        style,
        selectedTriggerIndices,
        selectMode,
        currentEffect,
        onEditEffect,
        onCopyEffect,
        onDeleteEffect,
        onPasteEffect,
        onCopyTrigger,
        onPasteTrigger,
        onDeleteTrigger,
    }: Props = $props();
</script>

<div class="absolute flex-col gap-2 w-28 p-2 flex bg-darkbg border border-darkborderc rounded-md z-50" {style}
     role="menu"
     tabindex="-1"
     onclick={(event) => {
         event.stopPropagation()
     }}
     onkeydown={(event) => event.stopPropagation()}
     oncontextmenu={(event) => {
         event.preventDefault()
         event.stopPropagation()
     }}
>
    {#if selectedTriggerIndices.length > 1 && selectMode === 0}
        <div class="text-textcolor2 text-xs border-b border-darkborderc pb-2 mb-2">
            {selectedTriggerIndices.length} selected
        </div>
    {/if}

    {#if selectMode === 1}
        {#if currentEffect && currentEffect.type !== 'v2EndIndent'}
            <button class="text-textcolor2 hover:text-textcolor" onclick={(event) => {
                event.stopPropagation()
                onEditEffect()
            }}>
                {m.edit()}
            </button>

            <button class="text-textcolor2 hover:text-textcolor" onclick={(event) => {
                event.stopPropagation()
                onCopyEffect()
            }}>
                {m.copy()}
            </button>

            <button class="text-textcolor2 hover:text-textcolor" onclick={(event) => {
                event.stopPropagation()
                onDeleteEffect()
            }}>
                {m.remove()}
            </button>
        {/if}

        <button class="text-textcolor2 hover:text-textcolor" onclick={(event) => {
            event.stopPropagation()
            onPasteEffect()
        }}>
            {m.paste()}
        </button>
    {:else if selectMode === 0}
        <button class="text-textcolor2 hover:text-textcolor" onclick={(event) => {
            event.stopPropagation()
            onCopyTrigger()
        }}>
            {m.copy()}
        </button>

        <button class="text-textcolor2 hover:text-textcolor" onclick={(event) => {
            event.stopPropagation()
            onPasteTrigger()
        }}>
            {m.paste()}
        </button>

        <button class="text-textcolor2 hover:text-textcolor" onclick={(event) => {
            event.stopPropagation()
            onDeleteTrigger()
        }}>
            {m.remove()}
        </button>
    {/if}
</div>
