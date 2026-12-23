<script lang="ts">
    import type { triggerEffect } from "@risuai/protocol/domain/triggers.ts";
    import { findEndIndentIndex, getEffectIndent } from "./TriggerV2EffectHelpers.ts";

    interface Props {
        effects: triggerEffect[];
        effectElements: HTMLButtonElement[];
        menu0Container: HTMLDivElement | null;
        guideLineKey: number;
    }

    let { effects, effectElements, menu0Container, guideLineKey }: Props = $props();
</script>

{#key guideLineKey}
    {#each effects as effect, i (i)}
        {#if effect.type === 'v2If' || effect.type === 'v2IfAdvanced' || effect.type === 'v2Loop' || effect.type === 'v2LoopNTimes' || effect.type === 'v2Else'}
            {@const blockIndent = getEffectIndent(effect)}
            {@const endIndex = findEndIndentIndex(effects, i + 1, blockIndent)}
            {@const startElement = effectElements.at(i)}
            {@const endElement = effectElements.at(endIndex)}
            {#if endIndex !== -1 && startElement && endElement && menu0Container}
                {@const startRect = startElement.getBoundingClientRect()}
                {@const endRect = endElement.getBoundingClientRect()}
                {@const containerRect = menu0Container.getBoundingClientRect()}
                {#if startRect.width > 0 && endRect.width > 0 && startRect.height > 0 && endRect.height > 0}
                    {@const startTop = startRect.bottom - containerRect.top + menu0Container.scrollTop}
                    {@const endTop = endRect.top - containerRect.top + menu0Container.scrollTop + endRect.height * 0.5}
                    {#if endTop > startTop}
                        <div
                            class="absolute w-px bg-gray-600 opacity-40"
                            style="left: {0.5 + blockIndent * 1}rem; top: {startTop}px; height: {endTop - startTop}px;"
                        ></div>
                        <div
                            class="absolute h-px bg-gray-600 opacity-40"
                            style="left: {0.5 + blockIndent * 1}rem; top: {endTop}px; width: 0.5rem;"
                        ></div>
                    {/if}
                {/if}
            {/if}
        {/if}
    {/each}
{/key}
