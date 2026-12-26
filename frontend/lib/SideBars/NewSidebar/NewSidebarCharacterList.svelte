<script lang="ts">
  import { tick } from "svelte";
  import type Sortable from "sortablejs";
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
  import type { DragItem, DropPosition } from "../../../ts/sidebar/order";
  import * as m from "src/paraglide/messages";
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
    onMoveItem: (source: DragItem, target: DropPosition) => void;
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
    onMoveItem,
  }: Props = $props();

  let searchQuery = $state("");
  let viewMode = $state<NewSidebarCharViewMode>(loadNewSidebarCharViewMode());
  let openListFolders = $state<string[]>([]);
  let activeGridFolderId = $state<string | null>(null);

  let scrollContainerEle: HTMLDivElement | undefined = $state();
  let sortables: Sortable[] = [];
  let sortableLoadId = 0;
  let isDragging = $state(false);
  let suppressClick = false;
  let suppressClickTimer: ReturnType<typeof setTimeout> | null = null;
  let draggedOriginParent: Node | null = null;
  let draggedOriginNextSibling: Node | null = null;
  const thumbnailLoaderCache: Record<string, () => Promise<string>> = {};

  /**
   * Returns a stable thumbnail loader function per asset key so reordering items
   * does not recreate `SidebarAvatar` lazy-source closures and cause flicker.
   * 에셋 키마다 안정적인 썸네일 로더 함수를 반환해 항목 재정렬 시
   * `SidebarAvatar` 지연 로딩 클로저가 재생성되어 깜빡이는 현상을 방지함.
   *
   * @param loc - Asset location key. 에셋 경로 키.
   * @returns Stable async loader or empty string when absent. 안정적인 비동기 로더 또는 없을 때 빈 문자열.
   */
  function getStableThumbnailLoader(
    loc: string | undefined,
  ): string | (() => Promise<string>) {
    if (!loc) return "";
    if (Object.hasOwn(thumbnailLoaderCache, loc)) {
      return thumbnailLoaderCache[loc];
    }
    const loader = () => getThumbnail(loc);
    thumbnailLoaderCache[loc] = loader;
    return loader;
  }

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
   * Destroys all active SortableJS instances for character containers.
   * 캐릭터 목록 컨테이너의 활성 SortableJS 인스턴스를 모두 해제함.
   */
  function destroySortables(): void {
    for (const stb of sortables) {
      try {
        stb.destroy();
      } catch {
        // Ignore stale Sortable instances.
      }
    }
    sortables = [];
  }

  /**
   * Marks drag start and records the dragged node's exact DOM anchor (including
   * Svelte comment markers) so it can be restored before Svelte reconciles.
   * 드래그 시작을 표시하고, Svelte 재조정 전에 복원할 수 있도록 Svelte 주석
   * 마커를 포함한 드래그 노드의 정확한 DOM 앵커를 기록함.
   *
   * @param event - SortableJS start event. SortableJS 시작 이벤트.
   */
  function handleSortStart(event: Sortable.SortableEvent): void {
    if (suppressClickTimer !== null) {
      clearTimeout(suppressClickTimer);
      suppressClickTimer = null;
    }
    isDragging = true;
    suppressClick = true;
    draggedOriginParent = event.item.parentNode;
    draggedOriginNextSibling = event.item.nextSibling;
  }

  /**
   * Schedules clearing the post-drag click suppression flag.
   * 드래그 이후 클릭 억제 플래그 해제를 예약함.
   */
  function releaseSortClickSuppression(): void {
    if (suppressClickTimer !== null) {
      clearTimeout(suppressClickTimer);
    }
    suppressClickTimer = setTimeout(() => {
      suppressClick = false;
      suppressClickTimer = null;
    }, 0);
  }

  /**
   * Restores a SortableJS-moved DOM node back to its exact pre-drag sibling anchor
   * so Svelte's keyed reconciliation moves the existing component instance cleanly.
   * SortableJS가 이동한 DOM 노드를 드래그 이전의 정확한 형제 앵커 위치로 되돌려,
   * Svelte의 키 기반 재조정이 기존 컴포넌트 인스턴스를 깔끔하게 이동시키도록 함.
   *
   * @param event - SortableJS end event. SortableJS 종료 이벤트.
   */
  function restoreDraggedElement(event: Sortable.SortableEvent): void {
    const parent = draggedOriginParent;
    const nextSibling = draggedOriginNextSibling;
    draggedOriginParent = null;
    draggedOriginNextSibling = null;
    if (!parent) return;
    if (nextSibling && nextSibling.parentNode === parent) {
      parent.insertBefore(event.item, nextSibling);
    } else {
      parent.appendChild(event.item);
    }
  }

  /**
   * Collects ordered character and folder IDs from the direct children of a container.
   * 컨테이너의 직계 자식 요소에서 정렬된 캐릭터 및 폴더 ID 목록을 수집함.
   *
   * @param container - Sortable container element. 정렬 가능한 컨테이너 요소.
   * @returns Ordered list of item IDs. 정렬된 항목 ID 목록.
   */
  function collectDirectItemIds(container: HTMLElement): string[] {
    const ids: string[] = [];
    for (const child of Array.from(container.children)) {
      const id = child.getAttribute("data-risu-char-id");
      if (id) {
        ids.push(id);
      }
    }
    return ids;
  }

  /**
   * Computes the `DragItem` source and `DropPosition` target for a completed sort event.
   * 완료된 정렬 이벤트에서 `DragItem` 출발지와 `DropPosition` 목표 위치를 계산함.
   *
   * @param event - SortableJS end event. SortableJS 종료 이벤트.
   * @returns Move payload, or null when no reorder is needed. 이동 정보 또는 재정렬이 불필요하면 null.
   */
  function resolveMoveFromSortEvent(
    event: Sortable.SortableEvent,
  ): { source: DragItem; target: DropPosition } | null {
    const draggedId = event.item.getAttribute("data-risu-char-id");
    if (!draggedId) return null;

    const orderedIds = collectDirectItemIds(event.to);
    const newIndex = orderedIds.indexOf(draggedId);
    if (newIndex < 0) return null;

    const fromFolder = event.from.getAttribute("data-risu-char-folder-id") ?? undefined;
    const toFolder = event.to.getAttribute("data-risu-char-folder-id") ?? undefined;

    const source: DragItem = fromFolder
      ? { id: draggedId, folder: fromFolder }
      : { id: draggedId };
    const folderPatch = toFolder ? { folder: toFolder } : {};
    const prevId = newIndex > 0 ? orderedIds[newIndex - 1] : undefined;
    const target: DropPosition = prevId
      ? { id: prevId, ...folderPatch, after: true }
      : folderPatch;

    return { source, target };
  }

  /**
   * Resolves the drag source and drop target from a SortableJS end event and commits the move.
   * SortableJS 종료 이벤트에서 드래그 출발지와 드롭 위치를 계산해 이동을 반영함.
   *
   * @param event - SortableJS end event. SortableJS 종료 이벤트.
   */
  function handleSortEnd(event: Sortable.SortableEvent): void {
    isDragging = false;
    releaseSortClickSuppression();
    if (event.from === event.to && event.oldIndex === event.newIndex) {
      draggedOriginParent = null;
      draggedOriginNextSibling = null;
      return;
    }

    const move = resolveMoveFromSortEvent(event);
    restoreDraggedElement(event);
    if (move) {
      onMoveItem(move.source, move.target);
    }
  }

  /**
   * Lazily loads SortableJS and binds mouse/touch drag reordering to character lists and grids.
   * SortableJS를 지연 로드해 캐릭터 리스트 및 그리드에 마우스/터치 드래그 재정렬을 연결함.
   */
  async function createSortables(): Promise<void> {
    const loadId = ++sortableLoadId;
    destroySortables();
    if (normalizedQuery || items.length === 0) return;

    await tick();
    const { default: Sortable } = await import("sortablejs");
    if (loadId !== sortableLoadId || !scrollContainerEle) return;

    const containers = scrollContainerEle.querySelectorAll<HTMLElement>(
      ".risu-new-char-list",
    );
    const sharedGroup = viewMode === "list" ? "new-sidebar-chars" : undefined;

    for (const container of containers) {
      const stb = new Sortable(container, {
        group: sharedGroup,
        delay: 300,
        delayOnTouchOnly: true,
        touchStartThreshold: 5,
        forceFallback: true,
        fallbackOnBody: true,
        fallbackTolerance: 4,
        animation: 150,
        scroll: true,
        scrollSensitivity: 60,
        scrollSpeed: 12,
        bubbleScroll: true,
        filter: ".no-sort",
        ghostClass: "rs-char-sort-ghost",
        chosenClass: "rs-char-sort-chosen",
        fallbackClass: "rs-char-sort-fallback",
        onMove: (event: Sortable.MoveEvent) => {
          if (event.related.classList.contains("no-sort")) {
            return false;
          }
          const draggedType = event.dragged.getAttribute("data-risu-char-type");
          const targetFolderId = event.to.getAttribute(
            "data-risu-char-folder-id",
          );
          if (draggedType === "folder" && targetFolderId) {
            return false;
          }
          return true;
        },
        onStart: handleSortStart,
        onEnd: (event: Sortable.SortableEvent) => {
          handleSortEnd(event);
        },
      });
      sortables.push(stb);
    }
  }

  /**
   * Declares reactive dependencies for character sortable initialization.
   * 캐릭터 정렬 가능 초기화의 반응형 의존성을 선언함.
   *
   * @param deps - Reactive inputs that require re-binding SortableJS. SortableJS 재연결이 필요한 반응형 입력.
   */
  function observeSortableInputs(deps: {
    mode: NewSidebarCharViewMode;
    gridFolderId: string | null;
    query: string;
    itemCount: number;
    openFolderCount: number;
  }): void {
    void deps;
  }

  $effect(() => {
    observeSortableInputs({
      mode: viewMode,
      gridFolderId: activeGridFolderId,
      query: normalizedQuery,
      itemCount: items.length,
      openFolderCount: openListFolders.length,
    });
    void createSortables();
    return () => {
      sortableLoadId += 1;
      if (suppressClickTimer !== null) {
        clearTimeout(suppressClickTimer);
        suppressClickTimer = null;
      }
      isDragging = false;
      suppressClick = false;
      draggedOriginParent = null;
      draggedOriginNextSibling = null;
      destroySortables();
    };
  });

  /**
   * Selects a character unless a drag gesture just ended.
   * 드래그 직후가 아닐 때 캐릭터를 선택함.
   *
   * @param index - Character index in the list. 목록에서의 캐릭터 인덱스.
   */
  function handleSelectCharacter(index: number): void {
    if (suppressClick) return;
    onSelectCharacter(index);
  }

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
    if (suppressClick) return;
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
    if (suppressClick) return;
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
        placeholder={m.search()}
        aria-label={m.searchCharacters()}
        class="w-full min-w-0 bg-transparent text-xs text-textcolor placeholder:text-textcolor2 outline-none"
      />
    </div>
    <button
      type="button"
      onclick={toggleViewMode}
      title={viewMode === "grid" ? m.listView() : m.iconView()}
      aria-label={viewMode === "grid" ? m.listView() : m.iconView()}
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
      title={m.addCharacter()}
      aria-label={m.addCharacter()}
      data-testid="new-sidebar-add-character"
      class="h-8 w-8 shrink-0 rounded-lg flex items-center justify-center text-textcolor2 hover:text-textcolor hover:bg-selected/50 transition-colors cursor-pointer"
    >
      <PlusIcon size={16} />
    </button>
  </div>

  <div
    bind:this={scrollContainerEle}
    class="flex-1 min-h-0 overflow-y-auto pr-0.5"
    class:rs-char-sorting={isDragging}
  >
    {#if viewMode === "grid"}
      {#if normalizedQuery}
        <div class="grid grid-cols-3 gap-1.5">
          {#each searchedCharacters as char (char.id)}
            <button
              type="button"
              onclick={() => handleSelectCharacter(char.index)}
              onpointerenter={onPreload}
              class="flex flex-col items-center gap-1 p-1.5 rounded-xl border transition-colors cursor-pointer min-w-0"
              class:bg-selected={selectedCharIndex === char.index}
              class:border-selected={selectedCharIndex === char.index}
              class:border-transparent={selectedCharIndex !== char.index}
              class:hover:bg-selected={selectedCharIndex !== char.index}
            >
              <SidebarAvatar
                rounded={iconRounded}
                src={getStableThumbnailLoader(char.img)}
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
          <div
            class="risu-new-char-list grid grid-cols-3 gap-1.5"
            data-risu-char-folder-id={activeGridFolder.id}
          >
            {#each activeGridFolder.folder as char (char.id)}
              <button
                type="button"
                data-risu-char-id={char.id}
                data-risu-char-type="normal"
                onclick={() => handleSelectCharacter(char.index)}
                onpointerenter={onPreload}
                class="flex flex-col items-center gap-1 p-1.5 rounded-xl border transition-colors cursor-pointer min-w-0"
                class:bg-selected={selectedCharIndex === char.index}
                class:border-selected={selectedCharIndex === char.index}
                class:border-transparent={selectedCharIndex !== char.index}
                class:hover:bg-selected={selectedCharIndex !== char.index}
              >
                <SidebarAvatar
                  rounded={iconRounded}
                  src={getStableThumbnailLoader(char.img)}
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
        <div class="risu-new-char-list grid grid-cols-3 gap-1.5">
          {#each items as item (item.id)}
            {#if item.type === "folder"}
              <button
                type="button"
                data-risu-char-id={item.id}
                data-risu-char-type="folder"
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
                  backgroundimg={getStableThumbnailLoader(item.img)}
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
                data-risu-char-id={item.id}
                data-risu-char-type="normal"
                onclick={() => handleSelectCharacter(item.index)}
                onpointerenter={onPreload}
                class="flex flex-col items-center gap-1 p-1.5 rounded-xl border transition-colors cursor-pointer min-w-0"
                class:bg-selected={selectedCharIndex === item.index}
                class:border-selected={selectedCharIndex === item.index}
                class:border-transparent={selectedCharIndex !== item.index}
                class:hover:bg-selected={selectedCharIndex !== item.index}
              >
                <SidebarAvatar
                  rounded={iconRounded}
                  src={getStableThumbnailLoader(item.img)}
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
      <div class="risu-new-char-list flex flex-col gap-0.5 min-h-10">
        {#each items as item (item.id)}
          {#if item.type === "folder"}
            {@const matchingChars = getMatchingFolderChars(item)}
            {#if !normalizedQuery || matchingChars.length > 0}
              {@const isOpen =
                Boolean(normalizedQuery) || openListFolders.includes(item.id)}
              <div
                data-risu-char-id={item.id}
                data-risu-char-type="folder"
                class="flex flex-col"
              >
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
                  <div
                    class="risu-new-char-list flex flex-col gap-0.5 pl-3 ml-3 border-l border-darkborderc/50 my-0.5 min-h-7"
                    data-risu-char-folder-id={item.id}
                  >
                    {#if matchingChars.length === 0}
                      <span
                        class="no-sort pointer-events-none px-2 py-1 text-[11px] text-textcolor2/60 select-none"
                      >
                        {m.empty()}
                      </span>
                    {:else}
                      {#each matchingChars as char (char.id)}
                        <button
                          type="button"
                          data-risu-char-id={char.id}
                          data-risu-char-type="normal"
                          onclick={() => handleSelectCharacter(char.index)}
                          onpointerenter={onPreload}
                          class="flex items-center gap-2.5 px-2 py-1.5 rounded-lg border transition-colors cursor-pointer w-full text-left min-w-0"
                          class:bg-selected={selectedCharIndex === char.index}
                          class:border-selected={selectedCharIndex === char.index}
                          class:border-transparent={selectedCharIndex !== char.index}
                          class:hover:bg-selected={selectedCharIndex !== char.index}
                        >
                          <SidebarAvatar
                            rounded={iconRounded}
                            src={getStableThumbnailLoader(char.img)}
                            name={char.name}
                            size="32"
                            chaId={char.id}
                          />
                          <span class="truncate text-xs font-medium text-textcolor">
                            {char.name}
                          </span>
                        </button>
                      {/each}
                    {/if}
                  </div>
                {/if}
              </div>
            {/if}
          {:else if !normalizedQuery || item.name.toLowerCase().includes(normalizedQuery)}
            <button
              type="button"
              data-risu-char-id={item.id}
              data-risu-char-type="normal"
              onclick={() => handleSelectCharacter(item.index)}
              onpointerenter={onPreload}
              class="flex items-center gap-2.5 px-2 py-1.5 rounded-lg border transition-colors cursor-pointer w-full text-left min-w-0"
              class:bg-selected={selectedCharIndex === item.index}
              class:border-selected={selectedCharIndex === item.index}
              class:border-transparent={selectedCharIndex !== item.index}
              class:hover:bg-selected={selectedCharIndex !== item.index}
            >
              <SidebarAvatar
                rounded={iconRounded}
                src={getStableThumbnailLoader(item.img)}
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

<style>
  .rs-char-sorting :global([data-risu-char-id]:not(.bg-selected):hover) {
    background-color: transparent;
  }

  .rs-char-sorting :global([data-risu-char-id]:not(.bg-selected)) {
    transition: none;
  }

  :global(.rs-char-sort-ghost) {
    opacity: 0 !important;
  }

  :global(.rs-char-sort-fallback) {
    opacity: 1 !important;
    background-color: var(--risu-theme-darkbg);
    box-shadow: 0 8px 20px rgb(0 0 0 / 0.35);
    pointer-events: none;
  }
</style>
