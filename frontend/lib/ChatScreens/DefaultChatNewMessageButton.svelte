<script lang="ts">
  import { ArrowDown } from "@lucide/svelte";
  import * as m from "src/paraglide/messages";

  interface Props {
    styleName: string | undefined;
    onScroll: () => void | Promise<void>;
  }

  let { styleName, onScroll }: Props = $props();
</script>

{#if styleName === "bottom-center" || !styleName}
  <button
    class="absolute bottom-16 left-1/2 -translate-x-1/2 bg-blue-500 text-white px-4 py-2 rounded-full shadow-lg z-50 flex items-center gap-2 hover:bg-blue-600 transition-colors"
    onclick={onScroll}
  >
    <ArrowDown size={16} />
    <span>{m.newMessage()}</span>
  </button>
{/if}
{#if styleName === "bottom-right"}
  <button
    class="absolute bottom-20 right-4 bg-blue-500 text-white px-4 py-2 rounded-full shadow-lg z-50 flex items-center gap-2 hover:bg-blue-600 transition-colors"
    onclick={onScroll}
  >
    <ArrowDown size={16} />
    <span>{m.newMessage()}</span>
  </button>
{/if}
{#if styleName === "bottom-left"}
  <button
    class="absolute bottom-20 left-4 bg-blue-500 text-white px-4 py-2 rounded-full shadow-lg z-50 flex items-center gap-2 hover:bg-blue-600 transition-colors"
    onclick={onScroll}
  >
    <ArrowDown size={16} />
    <span>{m.newMessage()}</span>
  </button>
{/if}
{#if styleName === "floating-circle"}
  <button
    class="absolute bottom-36 right-4 bg-blue-500 text-white w-12 h-12 rounded-full shadow-lg z-50 flex items-center justify-center hover:bg-blue-600 transition-colors"
    onclick={onScroll}
    title="4. 원형 (우하단)"
  >
    <ArrowDown size={20} />
  </button>
{/if}
{#if styleName === "right-center"}
  <button
    class="absolute top-1/2 right-2 -translate-y-1/2 bg-blue-500 text-white px-2 py-3 rounded-l-lg shadow-lg z-50 flex flex-col items-center gap-1 hover:bg-blue-600 transition-colors"
    onclick={onScroll}
  >
    <ArrowDown size={14} />
    <span class="text-xs writing-mode-vertical">{m.newMessage()}</span>
  </button>
{/if}
{#if styleName === "top-bar"}
  <button
    class="absolute top-2 left-1/2 -translate-x-1/2 bg-blue-500 text-white px-6 py-1.5 rounded-full shadow-lg z-50 flex items-center gap-2 hover:bg-blue-600 transition-colors text-sm"
    onclick={onScroll}
  >
    <ArrowDown size={14} />
    <span>{m.newMessage()}</span>
  </button>
{/if}
