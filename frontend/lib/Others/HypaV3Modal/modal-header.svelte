<script lang="ts">
  import { tick } from "svelte";
  import {
    SearchIcon,
    StarIcon,
    SettingsIcon,
    MoreVerticalIcon,
    BarChartIcon,
    Trash2Icon,
    XIcon,
    SquarePenIcon,
    TagIcon,
  } from "@lucide/svelte";
  import * as m from "src/paraglide/messages";
  import {
    hypaV3ModalOpen,
    settingsOpen,
    SettingsMenuIndex,
    MobileGUI,
    MobileSideBar,
    selectedCharID,
    openMobileSettingsPage,
  } from "src/ts/core/stores.svelte";
  import type { SearchState, BulkEditState, CategoryManagerState, FilterState, UIState } from "./types";
  import type { SerializableHypaV3Data } from "@risuai/protocol/domain/hypaV3Data.ts";

  /** Search state with a nullable input ref before the input mounts. 입력 요소가 마운트되기 전 null 참조를 허용하는 검색 상태. */
  type HeaderSearchState = Omit<SearchState, "ref"> & {
    ref: HTMLInputElement | null;
  };

  interface Props {
    searchState: HeaderSearchState | null;
    filterImportant: boolean;
    dropdownOpen: boolean;
    filterSelected: boolean;
    bulkEditState?: BulkEditState;
    categoryManagerState?: CategoryManagerState;
    filterState?: FilterState;
    uiState?: UIState;
    hypaV3Data: SerializableHypaV3Data;
    onResetData?: () => Promise<void>;
    onToggleBulkEditMode?: () => void;
    onOpenCategoryManager?: () => void;
  }

  let {
    searchState = $bindable(),
    filterImportant = $bindable(),
    dropdownOpen = $bindable(),
    filterSelected = $bindable(),
    bulkEditState,
    categoryManagerState,
    filterState,
    uiState,
    hypaV3Data,
    onResetData,
    onToggleBulkEditMode,
    onOpenCategoryManager,
  }: Props = $props();


  async function toggleSearch() {
    if (searchState === null) {
      searchState = {
        ref: null,
        query: "",
        results: [],
        currentResultIndex: -1,
        requestedSearchFromIndex: -1,
        isNavigating: false,
      };

      // Focus on search element after it's rendered
      await tick();

      if (searchState.ref) {
        searchState.ref.focus();
      }
    } else {
      searchState = null;
    }
  }

  function toggleFilterImportant() {
    filterImportant = !filterImportant;
  }

  function openGlobalSettings() {
    $hypaV3ModalOpen = false;
    if ($MobileGUI) {
      openMobileSettingsPage(19, $selectedCharID, $MobileSideBar);
    } else {
      $settingsOpen = true;
      $SettingsMenuIndex = 19; // Long-term memory settings
    }
  }

  function openDropdown(e: MouseEvent) {
    e.stopPropagation();
    dropdownOpen = !dropdownOpen;
  }

  function toggleFilterSelected() {
    filterSelected = !filterSelected;
  }

  async function resetData() {
    if (onResetData) {
      await onResetData();
    }
  }

  function closeModal() {
    $hypaV3ModalOpen = false;
  }

  function toggleBulkEditMode() {
    if (onToggleBulkEditMode) {
      onToggleBulkEditMode();
    }
  }

  function openCategoryManager() {
    if (onOpenCategoryManager) {
      onOpenCategoryManager();
    }
  }

  const actions = $derived([
    { icon: SearchIcon, onclick: () => void toggleSearch() },
    {
      icon: StarIcon,
      onclick: toggleFilterImportant,
      important: filterState?.showImportantOnly ?? filterImportant,
    },
    ...(bulkEditState
      ? [
          {
            icon: SquarePenIcon,
            onclick: toggleBulkEditMode,
            active: bulkEditState.isEnabled,
          },
        ]
      : []),
    ...(categoryManagerState
      ? [{ icon: TagIcon, onclick: openCategoryManager }]
      : []),
    { icon: SettingsIcon, onclick: openGlobalSettings },
  ]);

  let availableWidth = $state(0);
  let slotWidth = $state(0);
  const visibleCount = $derived(
    slotWidth ? Math.floor(availableWidth / slotWidth) : 0,
  );
</script>

{#snippet actionButton(action: (typeof actions)[number])}
  <button
    class="shrink-0 p-2 transition-colors {action.important
      ? 'text-yellow-400 hover:text-yellow-300'
      : action.active
        ? 'text-blue-400 hover:text-blue-300'
        : 'text-zinc-400 hover:text-zinc-200'}"
    tabindex="-1"
    onclick={action.onclick}
  >
    <action.icon class="w-6 h-6" />
  </button>
{/snippet}

<div
  class="relative flex items-center mb-2 sm:mb-4"
  data-summary-count={hypaV3Data.summaries.length}
  data-dropdown-open={uiState?.dropdownOpen ?? false}
>
  <!-- Modal Title -->
  <h1 class="truncate text-lg font-semibold sm:text-2xl text-zinc-300">
    {m.hypaV3Modal_titleLabel()}
  </h1>

  <!-- Buttons Container -->
  <div
    class="flex min-w-0 flex-1 justify-end gap-2"
    bind:clientWidth={availableWidth}
  >
    {#each actions.slice(0, visibleCount) as action (action.icon)}
      {@render actionButton(action)}
    {/each}
  </div>

  <!-- Open Dropdown Button -->
  <div class="flex shrink-0 pl-2" bind:clientWidth={slotWidth}>
    <button
      class="p-2 transition-colors text-zinc-400 hover:text-zinc-200"
      tabindex="-1"
      onclick={openDropdown}
    >
      <MoreVerticalIcon class="w-6 h-6" />
    </button>
  </div>

  {#if dropdownOpen}
    <div
      class="absolute top-full right-0 z-10 flex w-max max-w-full flex-wrap items-center gap-2 p-2 mt-1 border rounded-md shadow-lg border-zinc-700 bg-zinc-800"
    >
      {#each actions.slice(visibleCount) as action (action.icon)}
        {@render actionButton(action)}
      {/each}

      <!-- Filter Selected Summary Button -->
      <button
        class="p-2 transition-colors {filterSelected
          ? 'text-blue-400 hover:text-blue-300'
          : 'text-zinc-400 hover:text-zinc-200'}"
        tabindex="-1"
        onclick={toggleFilterSelected}
      >
        <BarChartIcon class="w-6 h-6" />
      </button>

      <!-- Reset Data Button -->
      <button
        class="p-2 transition-colors text-zinc-400 hover:text-rose-300"
        tabindex="-1"
        onclick={async () => await resetData()}
      >
        <Trash2Icon class="w-6 h-6" />
      </button>
    </div>
  {/if}

  <!-- Close Modal Button -->
  <button
    class="shrink-0 ml-2 p-2 transition-colors text-zinc-400 hover:text-zinc-200"
    tabindex="-1"
    onclick={closeModal}
  >
    <XIcon class="w-6 h-6" />
  </button>
</div>
