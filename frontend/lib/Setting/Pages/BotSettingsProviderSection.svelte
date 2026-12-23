<script lang="ts">
    import type { Snippet } from "svelte";
    import { ChevronDownIcon, ChevronUpIcon } from "@lucide/svelte";

    interface Props {
        title: string;
        open: boolean;
        inUse: boolean;
        onclick: () => void;
        children?: Snippet;
    }

    let { title, open, inUse, onclick, children }: Props = $props();
</script>

<div class="rounded-xl border border-darkborderc overflow-hidden bg-darkbg/25 transition-all">
    <button
        class="w-full px-3.5 py-2.5 flex items-center justify-between hover:bg-darkbutton/40 transition-colors text-left cursor-pointer"
        {onclick}
    >
        <div class="flex items-center gap-2">
            <span class="font-bold text-sm text-textcolor">{title}</span>
            {#if inUse}
                <span class="px-1.5 py-0.2 rounded text-[10px] font-bold bg-selected text-textcolor">In Use</span>
            {/if}
        </div>
        <span class="text-textcolor2">
            {#if open}<ChevronUpIcon size={16} />{:else}<ChevronDownIcon size={16} />{/if}
        </span>
    </button>
    {#if open}
        <div class="px-3.5 pb-3.5 pt-1 border-t border-darkborderc/40 flex flex-col gap-2">
            {@render children?.()}
        </div>
    {/if}
</div>
