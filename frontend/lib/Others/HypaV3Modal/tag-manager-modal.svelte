<script lang="ts">
  import {
    XIcon,
    SquarePenIcon,
    Trash2Icon,
    CheckIcon,
  } from "@lucide/svelte";
  import * as m from "src/paraglide/messages";
  import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import type { SerializableHypaV3Data } from "@risuai/protocol/domain/hypaV3Data.ts";
  import type { TagManagerState } from "./types";

  interface Props {
    tagManagerState: TagManagerState;
  }

  let {
    tagManagerState = $bindable(),
  }: Props = $props();

  const chatQuery = createSqlQuery({
    domains: ["chat"],
    query: async () => {
      const chatId = activeSelection.chatId;
      if (!chatId) return null;
      const sql = await getSqlStorage();
      return sql.chat.read(chatId, "hypaV3Data");
    },
  });
  const hypaV3Data = $derived(chatQuery.data?.hypaV3Data ?? null);
  const currentSummary = $derived(
    hypaV3Data?.summaries[tagManagerState.currentSummaryIndex] ?? null,
  );

  async function persistData(next: SerializableHypaV3Data) {
    const chatId = activeSelection.chatId;
    if (!chatId) return;
    const sql = await getSqlStorage();
    await sql.chat.update(chatId, { hypaV3Data: next });
  }

  function closeTagManager() {
    tagManagerState.isOpen = false;
    tagManagerState.currentSummaryIndex = -1;
    tagManagerState.editingTag = "";
    tagManagerState.editingTagIndex = -1;
  }

  async function updateSummaryTags(
    summaryIndex: number,
    update: (tags: string[]) => string[],
  ) {
    if (!hypaV3Data) return;
    const summary = hypaV3Data.summaries.at(summaryIndex);
    if (!summary) return;
    const tags = update([...(summary.tags ?? [])]);
    const next: SerializableHypaV3Data = {
      ...hypaV3Data,
      summaries: hypaV3Data.summaries.map((item, index) =>
        index === summaryIndex ? { ...item, tags } : item,
      ),
    };
    await persistData(next);
  }

  async function addTag(summaryIndex: number, tagName: string) {
    const trimmed = tagName.trim();
    if (!trimmed) return;
    await updateSummaryTags(summaryIndex, (tags) =>
      tags.includes(trimmed) ? tags : [...tags, trimmed],
    );
  }

  async function removeTag(summaryIndex: number, tagIndex: number) {
    await updateSummaryTags(summaryIndex, (tags) =>
      tags.filter((_, index) => index !== tagIndex),
    );
  }

  function startEditTag(tagIndex: number, tagName: string) {
    tagManagerState.editingTagIndex = tagIndex;
    tagManagerState.editingTag = tagName;
  }

  async function saveEditingTag() {
    if (tagManagerState.editingTagIndex === -1 || !tagManagerState.editingTag.trim()) return;

    const tagIndex = tagManagerState.editingTagIndex;
    const trimmed = tagManagerState.editingTag.trim();
    await updateSummaryTags(tagManagerState.currentSummaryIndex, (tags) =>
      tags.map((tag, index) => (index === tagIndex ? trimmed : tag)),
    );

    tagManagerState.editingTag = "";
    tagManagerState.editingTagIndex = -1;
  }

  function cancelEditingTag() {
    tagManagerState.editingTag = "";
    tagManagerState.editingTagIndex = -1;
  }

  async function handleAddTagEnter() {
    await addTag(tagManagerState.currentSummaryIndex, tagManagerState.editingTag);
    tagManagerState.editingTag = "";
  }

  function handleEditTagKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      void saveEditingTag();
    } else if (e.key === 'Escape') {
      cancelEditingTag();
    }
  }

  function handleAddTagKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      void handleAddTagEnter();
    }
  }
</script>

<!-- Tag Manager Modal -->
{#if tagManagerState.isOpen && tagManagerState.currentSummaryIndex >= 0 && currentSummary}
  <div class="fixed inset-0 z-[930] p-4 bg-black/70 flex items-center justify-center">
    <div class="bg-zinc-900 rounded-lg p-6 w-full max-w-md">
      <div class="flex justify-between items-center mb-6">
        <h2 class="text-lg font-semibold text-zinc-300">
          {m.hypaV3Modal_tagManagerTitle().replace("{0}", (tagManagerState.currentSummaryIndex + 1).toString())}
        </h2>
        <button
          class="p-2 text-zinc-400 hover:text-zinc-200 transition-colors"
          onclick={closeTagManager}
        >
          <XIcon class="w-5 h-5" />
        </button>
      </div>

      <!-- Add New Tag -->
      <div class="mb-4">
        <div class="flex gap-2">
          <input
            type="text"
            class="flex-1 px-3 py-2 text-sm rounded-sm border border-zinc-600 bg-zinc-900 text-zinc-200 focus:outline-hidden focus:ring-2 focus:ring-blue-500"
            placeholder={m.hypaV3Modal_newTagName()}
            bind:value={tagManagerState.editingTag}
            onkeydown={handleAddTagKeydown}
          />
          <button
            class="px-4 py-2 rounded-sm bg-blue-600 hover:bg-blue-700 text-white text-sm transition-colors"
            onclick={handleAddTagEnter}
          >
            {m.add()}
          </button>
        </div>
      </div>

      <!-- Tag List -->
      <div class="space-y-2 max-h-60 overflow-y-auto">
        {#if currentSummary.tags && currentSummary.tags.length > 0}
          {#each currentSummary.tags as tag, tagIndex (`${tagIndex}:${tag}`)}
            <div class="flex items-center gap-2 px-3 py-2 rounded-sm bg-zinc-800">
              {#if tagManagerState.editingTagIndex === tagIndex}
                <input
                  type="text"
                  class="flex-1 px-2 py-1 text-sm rounded-sm border border-zinc-600 bg-zinc-900 text-zinc-200 focus:outline-hidden focus:ring-2 focus:ring-blue-500"
                  bind:value={tagManagerState.editingTag}
                  onkeydown={handleEditTagKeydown}
                />
                <button
                  class="p-1.5 text-green-400 hover:text-green-300 transition-colors"
                  onclick={saveEditingTag}
                >
                  <CheckIcon class="w-4 h-4" />
                </button>
                <button
                  class="p-1.5 text-zinc-400 hover:text-zinc-200 transition-colors"
                  onclick={cancelEditingTag}
                >
                  <XIcon class="w-4 h-4" />
                </button>
              {:else}
                <span class="flex-1 text-sm text-zinc-200">#{tag}</span>
                <button
                  class="p-1.5 text-zinc-400 hover:text-zinc-200 transition-colors"
                  onclick={() => startEditTag(tagIndex, tag)}
                >
                  <SquarePenIcon class="w-4 h-4" />
                </button>
                <button
                  class="p-1.5 text-red-400 hover:text-red-300 transition-colors"
                  onclick={() => removeTag(tagManagerState.currentSummaryIndex, tagIndex)}
                >
                  <Trash2Icon class="w-4 h-4" />
                </button>
              {/if}
            </div>
          {/each}
        {:else}
          <div class="text-center py-8 text-zinc-500 text-sm">
            {m.hypaV3Modal_noTagsYet()}<br>
            <span class="text-xs">{m.hypaV3Modal_addNewTagHint()}</span>
          </div>
        {/if}
      </div>
    </div>
  </div>
{/if}