<script lang="ts">
  import {
    ChevronDownIcon,
    ChevronLeftIcon,
    ChevronRightIcon,
    FolderIcon,
    LayoutGridIcon,
    ListIcon,
    PlusIcon,
    SearchIcon,
  } from "@lucide/svelte";
  import SidebarAvatar from "../SidebarAvatar.svelte";
  import {
    folderColorClass,
    type SidebarFolderItem,
    type SidebarItem,
    type SidebarNormalItem,
  } from "../sidebarHelpers";
  import {
    loadNewSidebarCharViewMode,
    saveNewSidebarCharViewMode,
    type NewSidebarCharViewMode,
  } from "./newSidebarState";

  interface Props {
    items: SidebarItem[];
    selectedCharIndex: number;
    iconRounded: boolean;
    getThumbnail: (loc: string | undefined) => Promise<string>;
    onSelectCharacter: (index: number) => void;
    onPreload: () => void;
    onAddCharacter: () => void;
    onFolderMenu: (event: MouseEvent, item: SidebarItem) => void;
  }

  let {
    items,
    selectedCharIndex,
    iconRounded,
    getThumbnail,
    onSelectCharacter,
    onPreload,
    onAddCharacter,
    onFolderMenu,
  }: Props = $props();

  let searchQuery = $state("");
  let viewMode = $state<NewSidebarCharViewMode>(loadNewSidebarCharViewMode());
  let openListFolders = $state<string[]>([]);
  let activeGridFolderId = $state<string | null>(null);

  const normalizedQuery = $derived(searchQuery.trim().toLowerCase());

  const activeGridFolder = $derived.by<SidebarFolderItem | null>(() => {
    if (activeGridFolderId === null) {
      return null;
    }
    for (const item of items) {
      if (item.type === "folder" && item.id === activeGridFolderId) {
        return item;
      }
    }
    return null;
  });

  $effect(() => {
    if (activeGridFolderId !== null && activeGridFolder === null) {
      activeGridFolderId = null;
    }
  });

  /**
   * Flattens all character items across folders for search results.
   * 검색 결과를 위해 폴더 안팎의 모든 캐릭터 항목을 평탄화함.
   */
  const allCharacters = $derived.by(() => {
    const result: SidebarNormalItem[] = [];
    for (const item of items) {
      if (item.type === "folder") {
        result.push(...item.folder);
      } else {
        result.push(item);
      }
    }
    return result;
  });

  const searchedCharacters = $derived(
    normalizedQuery
      ? allCharacters.filter((char) =>
          char.name.toLowerCase().includes(normalizedQuery),
        )
      : [],
  );

  /**
   * Switches between list and icon-grid display modes and persists the choice.
   * 리스트형과 아이콘(그리드)형 표시 모드를 전환하고 선택을 저장함.
   */
  function toggleViewMode(): void {
    const next: NewSidebarCharViewMode = viewMode === "grid" ? "list" : "grid";
    viewMode = next;
    saveNewSidebarCharViewMode(next);
  }

  /**
   * Expands or collapses a folder in list view.
   * 리스트형 보기에서 폴더를 펼치거나 접음.
   *
   * @param folderId - Target folder identifier. 대상 폴더 ID.
   */
  function toggleListFolder(folderId: string): void {
    if (openListFolders.includes(folderId)) {
      openListFolders = openListFolders.filter((id) => id !== folderId);
    } else {
      openListFolders = [...openListFolders, folderId];
    }
  }

  /**
   * Navigates into a folder when clicked in icon-grid view.
   * 아이콘형 보기에서 폴더 클릭 시 해당 폴더 내부로 진입함.
   *
   * @param folderId - Target folder identifier. 대상 폴더 ID.
   */
  function enterGridFolder(folderId: string): void {
    activeGridFolderId = folderId;
  }

  /**
   * Returns from an opened folder to the root grid view.
   * 열린 폴더 내부에서 최상위 아이콘형 목록으로 돌아감.
   */
  function exitGridFolder(): void {
    activeGridFolderId = null;
  }

  /**
   * Returns filtered child characters for a folder in list view.
   * 리스트형 보기에서 폴더 내 검색 조건에 맞는 캐릭터 목록을 반환함.
   *
   * @param folder - Folder item to filter. 필터링할 폴더 항목.
   * @returns Matching character items. 조건에 맞는 캐릭터 항목 목록.
   */
  function getMatchingFolderChars(
    folder: SidebarFolderItem,
  ): SidebarNormalItem[] {
    if (!normalizedQuery) return folder.folder;
    if (folder.name.toLowerCase().includes(normalizedQuery)) {
      return folder.folder;
    }
    return folder.folder.filter((char) =>
      char.name.toLowerCase().includes(normalizedQuery),
    );
  }
</script>

<div class="flex flex-col flex-1 min-h-0 gap-2">
  <div class="flex items-center gap-1.5 shrink-0">
    <div
      class="flex-1 min-w-0 flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-bgcolor border border-darkborderc text-textcolor2 focus-within:border-selected"
    >
      <SearchIcon size={14} class="shrink-0" />
      <input
        type="text"
        bind:value={searchQuery}
        placeholder="Search"
        aria-label="Search characters"
        class="w-full min-w-0 bg-transparent text-xs text-textcolor placeholder:text-textcolor2 outline-none"
      />
    </div>
    <button
      type="button"
      onclick={toggleViewMode}
      title={viewMode === "grid" ? "List view" : "Icon view"}
      aria-label={viewMode === "grid" ? "List view" : "Icon view"}
      class="h-8 w-8 shrink-0 rounded-lg flex items-center justify-center text-textcolor2 hover:text-textcolor hover:bg-selected/50 transition-colors cursor-pointer"
    >
      {#if viewMode === "grid"}
        <ListIcon size={16} />
      {:else}
        <LayoutGridIcon size={16} />
      {/if}
    </button>
    <button
      type="button"
      onclick={onAddCharacter}
      title="Add character"
      aria-label="Add character"
      data-testid="new-sidebar-add-character"
      class="h-8 w-8 shrink-0 rounded-lg flex items-center justify-center text-textcolor2 hover:text-textcolor hover:bg-selected/50 transition-colors cursor-pointer"
    >
      <PlusIcon size={16} />
    </button>
  </div>

  <div class="flex-1 min-h-0 overflow-y-auto pr-0.5">
    {#if viewMode === "grid"}
      {#if normalizedQuery}
        <div class="grid grid-cols-3 gap-1.5">
          {#each searchedCharacters as char (char.id)}
            <button
              type="button"
              onclick={() => onSelectCharacter(char.index)}
              onpointerenter={onPreload}
              class="flex flex-col items-center gap-1 p-1.5 rounded-xl border transition-colors cursor-pointer min-w-0"
              class:bg-selected={selectedCharIndex === char.index}
              class:border-selected={selectedCharIndex === char.index}
              class:border-transparent={selectedCharIndex !== char.index}
              class:hover:bg-selected={selectedCharIndex !== char.index}
            >
              <SidebarAvatar
                rounded={iconRounded}
                src={char.img ? () => getThumbnail(char.img) : ""}
                name={char.name}
                size="48"
                chaId={char.id}
              />
              <span class="w-full truncate text-center text-[11px] text-textcolor">
                {char.name}
              </span>
            </button>
          {/each}
        </div>
      {:else if activeGridFolder}
        <div class="flex flex-col gap-2">
          <button
            type="button"
            onclick={exitGridFolder}
            class="flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-xs font-medium text-textcolor2 hover:text-textcolor hover:bg-selected/50 transition-colors cursor-pointer w-full text-left"
          >
            <ChevronLeftIcon size={15} class="shrink-0" />
            <FolderIcon size={14} class="shrink-0" />
            <span class="truncate">{activeGridFolder.name}</span>
          </button>
          <div class="grid grid-cols-3 gap-1.5">
            {#each activeGridFolder.folder as char (char.id)}
              <button
                type="button"
                onclick={() => onSelectCharacter(char.index)}
                onpointerenter={onPreload}
                class="flex flex-col items-center gap-1 p-1.5 rounded-xl border transition-colors cursor-pointer min-w-0"
                class:bg-selected={selectedCharIndex === char.index}
                class:border-selected={selectedCharIndex === char.index}
                class:border-transparent={selectedCharIndex !== char.index}
                class:hover:bg-selected={selectedCharIndex !== char.index}
              >
                <SidebarAvatar
                  rounded={iconRounded}
                  src={char.img ? () => getThumbnail(char.img) : ""}
                  name={char.name}
                  size="48"
                  chaId={char.id}
                />
                <span class="w-full truncate text-center text-[11px] text-textcolor">
                  {char.name}
                </span>
              </button>
            {/each}
          </div>
        </div>
      {:else}
        <div class="grid grid-cols-3 gap-1.5">
          {#each items as item (item.id)}
            {#if item.type === "folder"}
              <button
                type="button"
                onclick={() => enterGridFolder(item.id)}
                oncontextmenu={(event) => onFolderMenu(event, item)}
                class="flex flex-col items-center gap-1 p-1.5 rounded-xl border border-transparent hover:bg-selected/50 transition-colors cursor-pointer min-w-0"
              >
                <SidebarAvatar
                  rounded={iconRounded}
                  src="slot"
                  name={item.name}
                  size="48"
                  color={item.color}
                  backgroundimg={item.img ? () => getThumbnail(item.img) : ""}
                >
                  <FolderIcon size={20} class="text-textcolor" />
                </SidebarAvatar>
                <span class="w-full truncate text-center text-[11px] text-textcolor2">
                  {item.name}
                </span>
              </button>
            {:else}
              <button
                type="button"
                onclick={() => onSelectCharacter(item.index)}
                onpointerenter={onPreload}
                class="flex flex-col items-center gap-1 p-1.5 rounded-xl border transition-colors cursor-pointer min-w-0"
                class:bg-selected={selectedCharIndex === item.index}
                class:border-selected={selectedCharIndex === item.index}
                class:border-transparent={selectedCharIndex !== item.index}
                class:hover:bg-selected={selectedCharIndex !== item.index}
              >
                <SidebarAvatar
                  rounded={iconRounded}
                  src={item.img ? () => getThumbnail(item.img) : ""}
                  name={item.name}
                  size="48"
                  chaId={item.id}
                />
                <span class="w-full truncate text-center text-[11px] text-textcolor">
                  {item.name}
                </span>
              </button>
            {/if}
          {/each}
        </div>
      {/if}
    {:else}
      <div class="flex flex-col gap-0.5">
        {#each items as item (item.id)}
          {#if item.type === "folder"}
            {@const matchingChars = getMatchingFolderChars(item)}
            {#if !normalizedQuery || matchingChars.length > 0}
              {@const isOpen =
                Boolean(normalizedQuery) || openListFolders.includes(item.id)}
              <button
                type="button"
                onclick={() => toggleListFolder(item.id)}
                oncontextmenu={(event) => onFolderMenu(event, item)}
                class="flex items-center gap-2 px-2 py-1.5 rounded-lg text-xs font-medium text-textcolor2 hover:text-textcolor hover:bg-selected/40 transition-colors cursor-pointer w-full text-left {folderColorClass(item.color)}"
              >
                {#if isOpen}
                  <ChevronDownIcon size={14} class="shrink-0" />
                {:else}
                  <ChevronRightIcon size={14} class="shrink-0" />
                {/if}
                <FolderIcon size={14} class="shrink-0" />
                <span class="truncate flex-1">{item.name}</span>
                <span class="text-[11px] opacity-70 shrink-0">
                  {matchingChars.length}
                </span>
              </button>
              {#if isOpen}
                <div class="flex flex-col gap-0.5 pl-3 ml-3 border-l border-darkborderc/50 my-0.5">
                  {#each matchingChars as char (char.id)}
                    <button
                      type="button"
                      onclick={() => onSelectCharacter(char.index)}
                      onpointerenter={onPreload}
                      class="flex items-center gap-2.5 px-2 py-1.5 rounded-lg border transition-colors cursor-pointer w-full text-left min-w-0"
                      class:bg-selected={selectedCharIndex === char.index}
                      class:border-selected={selectedCharIndex === char.index}
                      class:border-transparent={selectedCharIndex !== char.index}
                      class:hover:bg-selected={selectedCharIndex !== char.index}
                    >
                      <SidebarAvatar
                        rounded={iconRounded}
                        src={char.img ? () => getThumbnail(char.img) : ""}
                        name={char.name}
                        size="32"
                        chaId={char.id}
                      />
                      <span class="truncate text-xs font-medium text-textcolor">
                        {char.name}
                      </span>
                    </button>
                  {/each}
                </div>
              {/if}
            {/if}
          {:else if !normalizedQuery || item.name.toLowerCase().includes(normalizedQuery)}
            <button
              type="button"
              onclick={() => onSelectCharacter(item.index)}
              onpointerenter={onPreload}
              class="flex items-center gap-2.5 px-2 py-1.5 rounded-lg border transition-colors cursor-pointer w-full text-left min-w-0"
              class:bg-selected={selectedCharIndex === item.index}
              class:border-selected={selectedCharIndex === item.index}
              class:border-transparent={selectedCharIndex !== item.index}
              class:hover:bg-selected={selectedCharIndex !== item.index}
            >
              <SidebarAvatar
                rounded={iconRounded}
                src={item.img ? () => getThumbnail(item.img) : ""}
                name={item.name}
                size="32"
                chaId={item.id}
              />
              <span class="truncate text-xs font-medium text-textcolor">
                {item.name}
              </span>
            </button>
          {/if}
        {/each}
      </div>
    {/if}
  </div>
</div>
