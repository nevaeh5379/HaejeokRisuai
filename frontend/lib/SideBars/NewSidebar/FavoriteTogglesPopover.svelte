<script lang="ts">
  import { BookmarkIcon, SlidersHorizontalIcon } from "@lucide/svelte";
  import { SvelteMap } from "svelte/reactivity";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
  import { getModuleToggles } from "src/ts/process/modules/modules";
  import {
    parseToggleSyntax,
    type sidebarToggle,
  } from "src/ts/util/util";
  import {
    getGlobalChatVar,
    setGlobalChatVar,
  } from "src/ts/parser/chatVar.svelte";
  import { favoriteToggleKeys } from "./newSidebarState";

  interface Props {
    open?: boolean;
    offsetForRightPanel?: boolean;
    onManageToggles?: () => void;
  }

  let {
    open = false,
    offsetForRightPanel = false,
    onManageToggles = () => {},
  }: Props = $props();

  const presetQuery = createSqlQuery({
    domains: ["preset"],
    query: async () => {
      const sql = await getSqlStorage();
      const active = await sql.preset.active.get();
      if (active) {
        return active.get("customPromptTemplateToggle");
      }
      const first = await sql.preset.list({ offset: 0, limit: 1 });
      if (first.length === 0) return null;
      return sql.preset.read(first[0].id, "customPromptTemplateToggle");
    },
  });

  const charQuery = createSqlQuery({
    domains: ["character"],
    query: async () => {
      const chaId = activeSelection.chaId;
      if (!chaId) return null;
      const sql = await getSqlStorage();
      return sql.character.read(chaId, "customModuleToggle");
    },
  });

  const moduleTogglesQuery = createSqlQuery({
    domains: ["character", "chat", "module", "persona", "preset"],
    query: async () => {
      void activeSelection.chaId;
      void activeSelection.chatId;
      return getModuleToggles();
    },
  });

  const allParsedToggles = $derived.by(() => {
    const raw =
      (presetQuery.data?.customPromptTemplateToggle ?? "") +
      "\n" +
      (moduleTogglesQuery.data ?? "") +
      "\n" +
      (charQuery.data?.customModuleToggle ?? "");
    return parseToggleSyntax(raw);
  });

  const NON_CONTROL_TOGGLE_TYPES = new Set([
    "group",
    "groupEnd",
    "caption",
    "divider",
  ]);

  const favoriteToggles = $derived.by(() => {
    const favoriteKeys = $favoriteToggleKeys;
    if (favoriteKeys.length === 0) return [];
    const byKey = new SvelteMap<string, sidebarToggle>();
    for (const toggle of allParsedToggles) {
      if (toggle.type && NON_CONTROL_TOGGLE_TYPES.has(toggle.type)) {
        continue;
      }
      if (toggle.key && !byKey.has(toggle.key)) {
        byKey.set(toggle.key, toggle);
      }
    }
    const ordered: Array<{ key: string; toggle: sidebarToggle }> = [];
    for (const key of favoriteKeys) {
      const item = byKey.get(key);
      if (item) ordered.push({ key, toggle: item });
    }
    return ordered;
  });

  /**
   * Reads a global chat toggle variable, treating the string "null" as empty.
   * 전역 채팅 토글 변수를 읽으며 문자열 "null"을 빈 값으로 처리함.
   *
   * @param key - Toggle key without prefix. 접두사 없는 토글 키.
   * @returns Current toggle value. 현재 토글 값.
   */
  function readToggleValue(key: string): string {
    const value = getGlobalChatVar(`toggle_${key}`);
    return value === "null" ? "" : value;
  }
</script>

{#if open}
  <div
    data-testid="favorite-toggles-popover"
    class="fixed top-13 z-30 w-72 max-w-[calc(100vw-1.5rem)] max-h-[65vh] flex flex-col rounded-xl bg-darkbg/95 border border-darkborderc shadow-2xl backdrop-blur-md text-textcolor overflow-hidden transition-[right] duration-150"
    style:right={offsetForRightPanel ? "calc(24rem + 0.75rem)" : "0.75rem"}
  >
    {#if favoriteToggles.length === 0}
      <div class="p-4 flex flex-col items-center gap-2.5 text-center">
        <BookmarkIcon size={18} class="text-textcolor2/60" />
        <p class="text-xs text-textcolor2 leading-relaxed">
          즐겨찾기한 토글이 없습니다. 우측 토글 탭에서 북마크를 눌러 추가하세요.
        </p>
        <button
          type="button"
          onclick={onManageToggles}
          class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-selected/70 hover:bg-selected text-textcolor transition-colors cursor-pointer"
        >
          <SlidersHorizontalIcon size={13} />
          <span>토글 목록 열기</span>
        </button>
      </div>
    {:else}
      <div class="overflow-y-auto p-2 flex flex-col gap-1">
        {#each favoriteToggles as entry (entry.key)}
          {@const toggle = entry.toggle}
          {@const toggleKey = entry.key}
          {#if toggle.type === "select"}
            <div
              class="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg hover:bg-selected/40 transition-colors"
            >
              <span class="text-xs text-textcolor truncate">{toggle.value}</span>
              <select
                value={readToggleValue(toggleKey)}
                onchange={(event) => {
                  setGlobalChatVar(
                    `toggle_${toggleKey}`,
                    event.currentTarget.value,
                  );
                }}
                class="max-w-32 shrink-0 rounded-md bg-bgcolor border border-darkborderc px-2 py-1 text-xs text-textcolor outline-none focus:border-selected"
              >
                {#each toggle.options as option, idx (idx)}
                  <option value={idx.toString()}>{option}</option>
                {/each}
              </select>
            </div>
          {:else if toggle.type === "text" || toggle.type === "textarea"}
            <div
              class="flex flex-col gap-1.5 px-2.5 py-2 rounded-lg hover:bg-selected/40 transition-colors"
            >
              <span class="text-xs text-textcolor truncate">{toggle.value}</span>
              <input
                type="text"
                value={readToggleValue(toggleKey)}
                onchange={(event) => {
                  setGlobalChatVar(
                    `toggle_${toggleKey}`,
                    event.currentTarget.value,
                  );
                }}
                class="w-full rounded-md bg-bgcolor border border-darkborderc px-2 py-1 text-xs text-textcolor outline-none focus:border-selected"
              />
            </div>
          {:else}
            {@const checked = readToggleValue(toggleKey) === "1"}
            <button
              type="button"
              onclick={() => {
                setGlobalChatVar(`toggle_${toggleKey}`, checked ? "0" : "1");
              }}
              class="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg hover:bg-selected/40 transition-colors text-left cursor-pointer"
            >
              <span class="text-xs text-textcolor truncate">{toggle.value}</span>
              <span
                class="w-8 h-4.5 rounded-full p-0.5 transition-colors flex items-center shrink-0 {checked
                  ? 'bg-selected justify-end'
                  : 'bg-bgcolor border border-darkborderc justify-start'}"
              >
                <span
                  class="w-3.5 h-3.5 rounded-full transition-colors {checked
                    ? 'bg-textcolor'
                    : 'bg-textcolor2'}"
                ></span>
              </span>
            </button>
          {/if}
        {/each}
      </div>
    {/if}
  </div>
{/if}
