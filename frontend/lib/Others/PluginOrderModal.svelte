<script lang="ts">
  import {
    ArrowDown,
    ArrowUp,
    ArrowUpDownIcon,
    GripVerticalIcon,
    XIcon,
  } from "@lucide/svelte";
  import Sortable from "sortablejs";
  import { onDestroy } from "svelte";
  import * as m from "src/paraglide/messages";
  import type { PluginMetadata } from "@risuai/protocol/domain/pluginTypes.ts";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import { loadPlugins } from "src/ts/plugins/plugins.svelte";
  import { sortableOptions } from "src/ts/util/util";
  import Button from "src/lib/UI/GUI/Button.svelte";

  interface Props {
    plugins: PluginMetadata[];
    onclose: () => void;
  }

  let { plugins: initialPlugins, onclose }: Props = $props();

  let pinned = $state<PluginMetadata[]>(
    initialPlugins.filter((plugin) => plugin.version !== "3.0"),
  );
  let movable = $state<PluginMetadata[]>(
    initialPlugins.filter((plugin) => plugin.version === "3.0"),
  );
  const initialOrderIds = initialPlugins
    .filter((plugin) => plugin.version === "3.0")
    .map((plugin) => plugin.id);

  let changed = $derived(
    movable.length === initialOrderIds.length &&
      movable.some((plugin, index) => plugin.id !== initialOrderIds[index]),
  );

  let listElement: HTMLDivElement | undefined = $state();
  let sortableInstance: Sortable | null = null;
  let pressedBackdrop = false;

  /**
   * Moves a movable V3 plugin item from one index to another.
   * 이동 가능한 V3 플러그인 항목을 한 인덱스에서 다른 인덱스로 옮깁니다.
   *
   * @param from - Source index. 원본 인덱스.
   * @param to - Target index. 대상 인덱스.
   */
  function move(from: number, to: number): void {
    if (to < 0 || to >= movable.length || from === to) return;
    const next = [...movable];
    const [item] = next.splice(from, 1);
    if (!item) return;
    next.splice(to, 0, item);
    movable = next;
  }

  /**
   * Persists the staged plugin load order into SQL storage and reloads plugins.
   * 스테이징된 플러그인 로드 순서를 SQL 저장소에 저장하고 플러그인을 다시 로드합니다.
   */
  async function apply(): Promise<void> {
    const storage = await getSqlStorage();
    const current = await storage.plugin.loadAll();
    const currentById = new Map(current.map((plugin) => [plugin.id, plugin]));
    const orderedIds = [
      ...pinned.map((plugin) => plugin.id),
      ...movable.map((plugin) => plugin.id),
    ];

    const reordered: PluginMetadata[] = [];
    const seen = new Set<string>();
    for (const id of orderedIds) {
      const existing = currentById.get(id);
      if (existing) {
        reordered.push(existing);
        seen.add(id);
      }
    }
    for (const plugin of current) {
      if (!seen.has(plugin.id)) {
        reordered.push(plugin);
      }
    }

    const withPositions = reordered.map((plugin, position) => ({
      ...plugin,
      position,
    }));
    await storage.plugin.upsertMany(withPositions);
    await loadPlugins();
    onclose();
  }

  $effect(() => {
    const el = listElement;
    if (!el) return;
    sortableInstance?.destroy();
    sortableInstance = Sortable.create(el, {
      ...sortableOptions,
      delay: 70,
      delayOnTouchOnly: true,
      forceFallback: true,
      fallbackClass: "plugin-order-fallback",
      ghostClass: "plugin-order-ghost",
      chosenClass: "plugin-order-chosen",
      filter: ".plugin-order-up, .plugin-order-down",
      preventOnFilter: false,
      onEnd: (evt) => {
        if (
          typeof evt.oldIndex === "number" &&
          typeof evt.newIndex === "number" &&
          evt.oldIndex !== evt.newIndex
        ) {
          move(evt.oldIndex, evt.newIndex);
        }
      },
    });
    return () => {
      sortableInstance?.destroy();
      sortableInstance = null;
    };
  });

  onDestroy(() => {
    sortableInstance?.destroy();
    sortableInstance = null;
  });
</script>

{#snippet badge(label: string)}
  <span
    class="shrink-0 text-xs px-1.5 py-0.5 rounded bg-textcolor/10 text-textcolor2"
  >
    {label}
  </span>
{/snippet}

{#snippet row(plugin: PluginMetadata, index?: number)}
  {@const isPinnedRow = index === undefined}
  <div
    class="flex items-center gap-2 px-3 py-2 rounded-md border border-darkborderc bg-bgcolor select-none {isPinnedRow
      ? 'opacity-70'
      : 'cursor-grab hover:bg-textcolor/10'} transition-colors"
    class:opacity-50={!plugin.enabled}
  >
    {#if isPinnedRow}
      <span class="shrink-0 w-11"></span>
    {:else}
      <GripVerticalIcon size={16} class="shrink-0 text-textcolor2" />
      <span
        class="plugin-order-number shrink-0 w-5 text-center text-sm text-textcolor2"
      ></span>
    {/if}
    <span class="flex-1 min-w-0 truncate text-sm text-textcolor">
      {plugin.displayName ?? plugin.name}
    </span>
    {#if isPinnedRow}
      {@render badge(plugin.version === 2 ? "V2" : String(plugin.version))}
    {/if}
    {#if !plugin.enabled}
      {@render badge(m.disabled())}
    {/if}
    {#if !isPinnedRow}
      <button
        class="plugin-order-up shrink-0 p-1 text-textcolor2 hover:text-textcolor transition-colors"
        disabled={index === 0}
        aria-label="Move up"
        onclick={() => move(index, index - 1)}
      >
        <ArrowUp size={16} />
      </button>
      <button
        class="plugin-order-down shrink-0 p-1 text-textcolor2 hover:text-textcolor transition-colors"
        disabled={index === movable.length - 1}
        aria-label="Move down"
        onclick={() => move(index, index + 1)}
      >
        <ArrowDown size={16} />
      </button>
    {/if}
  </div>
{/snippet}

<!-- Close only when the press also started on the backdrop; a drag released outside the window would otherwise close it. -->
<div
  class="fixed inset-0 z-50 bg-black/60 flex justify-center items-center p-4"
  role="presentation"
  onpointerdown={(e) => {
    pressedBackdrop = e.target === e.currentTarget;
  }}
  onclick={(e) => {
    if (pressedBackdrop && e.target === e.currentTarget) onclose();
  }}
>
  <div
    class="bg-darkbg rounded-lg flex flex-col w-full max-w-lg max-h-[90vh] overflow-hidden shadow-xl"
  >
    <div
      class="flex items-center justify-between gap-2 px-5 py-3 border-b border-textcolor/10 shrink-0"
    >
      <span
        class="flex items-center gap-2 min-w-0 text-base font-semibold text-textcolor/90"
      >
        <ArrowUpDownIcon size={18} class="shrink-0" />
        <span class="truncate">{m.pluginLoadOrder()}</span>
      </span>
      <button
        class="text-textcolor/50 hover:text-textcolor/90 transition-colors"
        onclick={onclose}
        aria-label="Close"
      >
        <XIcon size={18} />
      </button>
    </div>

    <div class="overflow-y-auto flex-1 px-5 py-4 flex flex-col gap-3 break-any">
      <p class="text-sm text-textcolor/70">{m.pluginLoadOrderDesc()}</p>
      {#if pinned.length > 0}
        <div class="flex flex-col gap-1.5">
          <span class="text-xs text-textcolor2">
            {m.pluginLoadOrderPinned()}
          </span>
          {#each pinned as plugin (plugin.id)}
            {@render row(plugin)}
          {/each}
        </div>
      {/if}
      <div
        class="plugin-order-list flex flex-col gap-1.5"
        bind:this={listElement}
      >
        {#each movable as plugin, i (plugin.id)}
          {@render row(plugin, i)}
        {/each}
      </div>
    </div>

    <div
      class="flex items-center justify-end gap-2 px-5 py-3 border-t border-textcolor/10 shrink-0"
    >
      <Button styled="outlined" size="sm" onclick={onclose}>{m.cancel()}</Button>
      <Button size="sm" onclick={() => void apply()} disabled={!changed}>
        {m.apply()}
      </Button>
    </div>
  </div>
</div>

<style>
  :global(.plugin-order-fallback) {
    opacity: 0 !important;
  }

  :global(.plugin-order-ghost) {
    background-color: var(--risu-theme-selected);
    border-color: var(--risu-theme-borderc);
  }

  @media (pointer: coarse) {
    :global(.plugin-order-chosen) {
      background-color: var(--risu-theme-selected);
      border-color: var(--risu-theme-borderc);
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
    }
  }

  .plugin-order-list {
    counter-reset: plugin-order;
  }

  .plugin-order-list > :global(div) {
    counter-increment: plugin-order;
  }

  .plugin-order-number::before {
    content: counter(plugin-order);
  }

  .plugin-order-list > div:first-child .plugin-order-up,
  .plugin-order-list > div:last-child .plugin-order-down {
    opacity: 0.3;
  }
</style>
