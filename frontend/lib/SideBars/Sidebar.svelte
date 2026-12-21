<script lang="ts">
  import { CharEmotion, pendingCharID } from "../../ts/character/stores.svelte";
  import {
    DynamicGUI,
    selectedCharID,
    settingsOpen,
    sideBarClosing,
    OpenRealmStore,
    PlaygroundStore,
    additionalHamburgerMenu,
    messageSearchOpen,
    type MenuDef,
  } from "../../ts/core/stores.svelte";
  import {
    Order,
    type DragItem,
    type DropPosition,
  } from "../../ts/sidebar/order";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import { getCharacterListItemByIndex } from "src/ts/character/lookup";
  import { ListIcon } from "@lucide/svelte";
  import {
    getCharImage,
    preloadCharacterImage,
  } from "../../ts/character/image";
  import isEqual from "lodash/isEqual";
  import { getPreparedNativeThumbnailSrc } from "src/ts/core/globalApi.svelte";
  import { checkCharOrder } from "src/ts/character/order";
  import { RISU_SIDEBAR_DRAG_TYPE } from "src/ts/gui/dragTypes";
  import { isTauriMacOS, isTauriWindows } from "src/ts/core/platform";
  import { windowDragRegion } from "src/ts/desktop/nativeWindowChrome";
  import { isLinuxCsdActive } from "src/ts/desktop/linuxWindowIntegration";
  import {
    closeTauriSidebarMenuPopup,
    listenTauriSidebarMenuActions,
    toggleTauriSidebarMenuPopup,
    isTauriMacOSRuntime,
    type TauriSidebarMenuAction,
  } from "src/ts/desktop/tauriSidebarMenu";
  import { get } from "svelte/store";
  import { onMount } from "svelte";
  import { preloadChatSidebarPanel } from "./sidebarPanelLoaders";
  import {
    buildSidebarItems,
    handleSidebarFolderContextMenu,
    type SidebarDragEvent,
    type SidebarItem,
  } from "./sidebarHelpers";
  import SidebarCompactNav from "./SidebarCompactNav.svelte";
  import SidebarMenuPopover from "./SidebarMenuPopover.svelte";
  import SidebarAvatarList from "./SidebarAvatarList.svelte";
  import SidebarPanel from "./SidebarPanel.svelte";

  let sideBarMode = $state(0);
  let editMode = $state(false);
  let menuMode = $state(0);

  const settingsKeys = [
    "characterOrder",
    "roundIcons",
    "menuSideBar",
    "hamburgerButtonBottom",
    "showFolderName",
    "enableDevTools",
  ] as const;
  const settingsDefaults = {
    characterOrder: [],
    roundIcons: false,
    menuSideBar: false,
    hamburgerButtonBottom: false,
    showFolderName: false,
    enableDevTools: false,
  };
  const settingsQuery = createSqlQuery({
    query: async () => {
      trackSettingKeys(settingsKeys);
      const sql = await getSqlStorage();
      return sql.setting.getMany(settingsKeys);
    },
  });
  const settings = $derived({
    ...settingsDefaults,
    ...(settingsQuery.data ?? {}),
  });
  const characterListQuery = createSqlQuery({
    domains: ["character"],
    query: async () => {
      const sql = await getSqlStorage();
      const total = await sql.character.count();
      if (total === 0) return [];
      return sql.character.list({ offset: 0, limit: total });
    },
  });
  let characterItems = $derived(characterListQuery.data ?? []);
  let characterOrder = $derived(
    structuredClone($state.snapshot(settings.characterOrder)),
  );

  /**
   * Persists the local character order to SQL storage and normalizes invalid entries.
   * 로컬 캐릭터 순서를 SQL 저장소에 저장하고 유효하지 않은 항목을 정리합니다.
   */
  async function persistCharacterOrder(): Promise<void> {
    const sql = await getSqlStorage();
    await sql.setting.set(
      "characterOrder",
      structuredClone($state.snapshot(characterOrder)),
    );
    await checkCharOrder();
  }

  function sidebarMenuCutout(menu: HTMLElement) {
    if (!isLinuxCsdActive()) return;
    const scroll = menu
      .closest(".rs-sidebar")
      ?.querySelector<HTMLElement>(".rs-sidebar-scroll");
    if (!scroll) return;
    const update = () => {
      const menuBounds = menu.getBoundingClientRect();
      const scrollBounds = scroll.getBoundingClientRect();
      scroll.style.setProperty(
        "--risu-sidebar-menu-cutout-top",
        `${menuBounds.top - scrollBounds.top}px`,
      );
      scroll.style.setProperty(
        "--risu-sidebar-menu-cutout-height",
        `${menuBounds.height}px`,
      );
    };
    const observer = new ResizeObserver(update);
    observer.observe(menu);
    observer.observe(scroll);
    update();
    return {
      destroy() {
        observer.disconnect();
        scroll.style.removeProperty("--risu-sidebar-menu-cutout-top");
        scroll.style.removeProperty("--risu-sidebar-menu-cutout-height");
      },
    };
  }

  async function sidebarThumbnail(loc: string | undefined): Promise<string> {
    if (!loc) return "";
    return (
      getPreparedNativeThumbnailSrc(loc) ??
      (await getCharImage(loc, "plain", { thumbnail: true })) ??
      ""
    );
  }

  async function changeCharacter(index: number) {
    // Reflect the tap before loading the character module or persisted chat data,
    // without exposing partially loaded character data to the chat components.
    reseter();
    pendingCharID.set(index);
    void preloadChatSidebarPanel();
    const item = await getCharacterListItemByIndex(index);
    void preloadCharacterImage(item?.image ?? "");
    const { changeChar } = await import("../../ts/character/operations");
    if (get(pendingCharID) !== index) {
      return;
    }
    void changeChar(index);
  }

  async function addNewCharacter() {
    const { addCharacter } = await import("../../ts/character/flows");
    await addCharacter({ reseter });
  }

  function reseter() {
    pendingCharID.set(-1);
    menuMode = 0;
    sideBarMode = 0;
    editMode = false;
    settingsOpen.set(false);
    CharEmotion.set({});
  }

/**
 * Resets sidebar state and opens the home screen.
 * 사이드바 상태를 초기화하고 홈 화면을 엽니다.
 */
  function goHome(): void {
    reseter();
    selectedCharID.set(-1);
    PlaygroundStore.set(0);
    OpenRealmStore.set(false);
  }

/**
 * Toggles or enters the playground screen.
 * 플레이그라운드 화면을 전환하거나 엽니다.
 */
  function goPlayground(): void {
    reseter();
    if (get(selectedCharID) === -1 && get(PlaygroundStore) !== 0) {
      PlaygroundStore.set(0);
      return;
    }
    selectedCharID.set(-1);
    PlaygroundStore.set(1);
  }

/**
 * Toggles the settings panel while resetting sidebar state.
 * 사이드바 상태를 초기화하며 설정 패널을 전환합니다.
 */
  function toggleSettings(): void {
    const wasOpen = get(settingsOpen);
    reseter();
    settingsOpen.set(!wasOpen);
  }

/**
 * Opens message search after resetting sidebar state.
 * 사이드바 상태를 초기화한 뒤 메시지 검색을 엽니다.
 */
  function openSearch(): void {
    reseter();
    messageSearchOpen.set(true);
  }

/**
 * Invokes a plugin hamburger-menu action.
 * 플러그인 햄버거 메뉴 작업을 실행합니다.
 */
  function openPlugin(menu: MenuDef): void {
    reseter();
    void menu.callback();
  }

  function runSidebarMenuAction(action: TauriSidebarMenuAction) {
    if (action === "settings") {
      toggleSettings();
      return;
    }
    if (action === "home") {
      goHome();
      return;
    }
    if (action === "playground") {
      goPlayground();
      return;
    }
    if (action === "search") {
      openSearch();
      return;
    }
    if (action === "grid") {
      reseter();
      openGrid();
      return;
    }
    if (action.startsWith("plugin:")) {
      const id = action.slice("plugin:".length);
      const menu = additionalHamburgerMenu.find((item) => item.id === id);
      if (!menu) return;
      openPlugin(menu);
    }
  }

  async function toggleHamburgerMenu(event: MouseEvent) {
    const trigger = event.currentTarget;
    if (!(trigger instanceof HTMLElement)) return;
    const result = await toggleTauriSidebarMenuPopup(
      trigger,
      additionalHamburgerMenu,
    );
    if (result !== "unavailable") {
      menuMode = 0;
      return;
    }
    menuMode = 1 - menuMode;
  }

  // Dismiss the CSS flyout when clicking outside of it. The macOS native popup
  // closes itself on window blur, but the CSS popover (used elsewhere, including
  // the Windows theme) needs an explicit outside-click handler.
  $effect(() => {
    if (menuMode !== 1) {
      return;
    }
    const closeOnPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (
        target?.closest(".rs-sidebar-menu-button") ||
        target?.closest(".rs-sidebar-menu-popover")
      ) {
        return;
      }
      menuMode = 0;
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        menuMode = 0;
      }
    };
    window.addEventListener("pointerdown", closeOnPointerDown, true);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("pointerdown", closeOnPointerDown, true);
      window.removeEventListener("keydown", closeOnEscape);
    };
  });

  let charImages: SidebarItem[] = $state([]);
  let IconRounded = $state(false);
  let openFolders: string[] = $state([]);
  let currentDrag: DragItem | null = $state(null);
  const order = $derived(new Order(characterOrder));
  interface Props {
    openGrid?: () => void;
    hidden?: boolean;
  }

  let { openGrid = () => {}, hidden = false }: Props = $props();

  sideBarClosing.set(false);

/**
 * Resets state and opens the character grid.
 * 상태를 초기화하고 캐릭터 그리드를 엽니다.
 */
  function openGridFromMenu(): void {
    reseter();
    openGrid();
  }

/**
 * Opens or closes a sidebar folder.
 * 사이드바 폴더를 열거나 닫습니다.
 */
  function toggleFolderOpen(folderId: string): void {
    if (openFolders.includes(folderId)) {
      openFolders.splice(openFolders.indexOf(folderId), 1);
    } else {
      openFolders.push(folderId);
    }
    openFolders = openFolders;
  }

/**
 * Opens the context menu for a folder avatar item.
 * 폴더 아바타 항목의 컨텍스트 메뉴를 엽니다.
 */
  function openFolderMenu(event: MouseEvent, item: SidebarItem): void {
    if (item.type !== "folder") return;
    void handleSidebarFolderContextMenu(event, {
      folderId: item.id,
      folderName: item.name,
      order,
      persist: persistCharacterOrder,
    });
  }

/**
 * Starts preloading the side-chat panel chunk.
 * 사이드 채팅 패널 청크 프리로드를 시작합니다.
 */
  function preloadSidebarPanel(): void {
    void preloadChatSidebarPanel();
  }

  onMount(() => {
    // Warm up the panel chunks while the browser is idle so the first sidebar
    // open on mobile does not pay the network + parse cost mid-animation.
    const warm = () => {
      void preloadChatSidebarPanel();
      void import("./RecentSessionsList.svelte");
    };
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(warm, { timeout: 3000 });
    } else {
      setTimeout(warm, 800);
    }

    let disposed = false;
    let unlistenSidebarMenu: (() => void) | undefined;
    if (isTauriMacOSRuntime()) {
      void listenTauriSidebarMenuActions(runSidebarMenuAction).then(
        (unlisten) => {
          if (disposed) unlisten();
          else unlistenSidebarMenu = unlisten;
        },
      );
    }

    return () => {
      disposed = true;
      unlistenSidebarMenu?.();
      void closeTauriSidebarMenuPopup();
    };
  });

  $effect(() => {
    const nextItems = buildSidebarItems(characterItems, characterOrder);
    if (!isEqual(charImages, nextItems)) {
      charImages = nextItems;
    }
    if (IconRounded !== settings.roundIcons) {
      IconRounded = settings.roundIcons;
    }
  });

  const inserter = (source: DragItem, target: DropPosition) => {
    if (order.move(source, target)) {
      void persistCharacterOrder();
    }
  };

  function scrollToActiveCharacter() {
    const selectedId = $selectedCharID;
    if (selectedId === -1) return;

    const characterId = characterItems[selectedId]?.chaId;
    if (!characterId) return;

    let targetFolderId: string | null = null;

    for (const item of charImages) {
      if (item.type === "folder") {
        const foundChar = item.folder.find((child) => child.id === characterId);
        if (foundChar) {
          targetFolderId = item.id;
          break;
        }
      }
    }

    if (targetFolderId && !openFolders.includes(targetFolderId)) {
      openFolders.push(targetFolderId);
      openFolders = openFolders;
    }

    setTimeout(() => {
      const activeElement = document.querySelector(
        `[data-char-id="${characterId}"]`,
      );
      if (activeElement) {
        activeElement.scrollIntoView({
          behavior: "smooth",
          block: "start",
        });
      }
    }, 100);
  }

  $effect(() => {
    if (typeof window === "undefined") return;

    const handler = () => {
      scrollToActiveCharacter();
    };

    window.addEventListener("scrollToActiveCharacter", handler);

    return () => {
      window.removeEventListener("scrollToActiveCharacter", handler);
    };
  });

  const createFolder = (source: DragItem, target: DragItem) => {
    if (order.group(source, target)) {
      void persistCharacterOrder();
    }
  };

  const avatarDragStart = (ind: DragItem, e: SidebarDragEvent) => {
    const dataTransfer = e.dataTransfer;
    if (!dataTransfer) return;
    dataTransfer.setData("text/plain", "");
    dataTransfer.setData(RISU_SIDEBAR_DRAG_TYPE, "true");
    currentDrag = ind;
    const avatar = e.currentTarget.querySelector(".avatar");
    if (avatar) {
      dataTransfer.setDragImage(avatar, 10, 10);
    }
  };

  const clearCurrentDrag = () => {
    currentDrag = null;
  };

  $effect(() => {
    if (typeof window === "undefined") return;

    window.addEventListener("dragend", clearCurrentDrag);
    window.addEventListener("drop", clearCurrentDrag);
    window.addEventListener("blur", clearCurrentDrag);

    return () => {
      window.removeEventListener("dragend", clearCurrentDrag);
      window.removeEventListener("drop", clearCurrentDrag);
      window.removeEventListener("blur", clearCurrentDrag);
    };
  });

  const getCurrentSidebarDrag = (e: DragEvent) => {
    if (
      !currentDrag ||
      !e.dataTransfer?.types.includes(RISU_SIDEBAR_DRAG_TYPE)
    ) {
      return null;
    }
    return currentDrag;
  };

  const avatarDragOver = (e: SidebarDragEvent) => {
    if (!getCurrentSidebarDrag(e)) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
  };

  const avatarDrop = (ind: DragItem, e: SidebarDragEvent) => {
    const drag = getCurrentSidebarDrag(e);
    if (!drag) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    try {
      createFolder(drag, ind);
    } catch (error) {
      console.error("avatarDrop error:", error);
    } finally {
      clearCurrentDrag();
    }
  };

/**
 * Highlights a drop zone when a sidebar drag hovers over it.
 * 사이드바 드래그가 위에 있을 때 드롭 영역을 강조합니다.
 */
  const handleDropZoneDragOver = (e: SidebarDragEvent) => {
    if (!getCurrentSidebarDrag(e)) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    e.currentTarget.classList.add("bg-green-500");
  };

/**
 * Clears a drop zone highlight after dragging leaves.
 * 드래그가 떠난 뒤 드롭 영역 강조를 지웁니다.
 */
  const handleDropZoneDragLeave = (e: SidebarDragEvent) => {
    e.currentTarget.classList.remove("bg-green-500");
  };

/**
 * Drops a dragged sidebar item into a target position.
 * 드래그한 사이드바 항목을 대상 위치에 드롭합니다.
 */
  const handleInsertDrop = (target: DropPosition, e: SidebarDragEvent) => {
    const drag = getCurrentSidebarDrag(e);
    if (!drag) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.classList.remove("bg-green-500");
    try {
      inserter(drag, target);
    } finally {
      clearCurrentDrag();
    }
  };

  const preventAll = (e: DragEvent) => {
    if (!getCurrentSidebarDrag(e)) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    return false;
  };
</script>

{#if settings.menuSideBar}
  <SidebarCompactNav
    {hidden}
    {editMode}
    {reseter}
    onOpenGrid={openGrid}
  />
{:else}
  <div
    class="h-full w-20 min-w-20 flex-col items-center bg-bgcolor text-textcolor shadow-lg relative rs-sidebar"
    class:rs-sidebar-titlebar-inset={!settings.hamburgerButtonBottom}
    class:editMode
    class:dynamic-sidebar={$DynamicGUI}
    class:risu-sub-sidebar={!$sideBarClosing}
    class:risu-sub-sidebar-close={$sideBarClosing}
    class:hidden
    class:flex={!hidden}
  >
    {#if isTauriMacOS || isTauriWindows}
      {#if !settings.hamburgerButtonBottom}
        <div
          class="absolute top-0 left-0 right-1 h-8 z-20"
          use:windowDragRegion
          aria-hidden="true"
        ></div>
      {:else}
        <div
          class="absolute inset-y-0 left-0 w-1.5 z-20"
          use:windowDragRegion
          aria-hidden="true"
        ></div>
      {/if}
    {/if}
    {#if !settings.hamburgerButtonBottom}
      <button
        class="rs-sidebar-menu-button rs-sidebar-toggle-button relative z-30 flex h-8 min-h-8 w-14 min-w-14 cursor-pointer text-white mt-2 items-center justify-center rounded-md bg-textcolor2 transition-colors hover:bg-blue-500"
        onclick={toggleHamburgerMenu}
        data-testid="hamburger-button"
      >
        <ListIcon />
      </button>
      <div
        class="rs-sidebar-top-menu-anchor mt-2 border-b border-b-selected w-full relative text-white"
      >
        {#if menuMode === 1}
          <div
            use:sidebarMenuCutout
            class="rs-sidebar-menu-popover absolute w-20 min-w-20 flex border-b-selected border-b bg-bgcolor flex-col items-center pt-2 rounded-b-md z-20 pb-2"
          >
            <SidebarMenuPopover
              placement="top"
              onSettings={toggleSettings}
              onHome={goHome}
              onPlayground={goPlayground}
              onSearch={openSearch}
              onPlugin={openPlugin}
              onGrid={openGridFromMenu}
            />
          </div>
        {/if}
      </div>
    {/if}
    <SidebarAvatarList
      {charImages}
      {openFolders}
      iconRounded={IconRounded}
      {sideBarMode}
      showFolderName={settings.showFolderName}
      hamburgerButtonBottom={settings.hamburgerButtonBottom}
      onCharacterChange={(index: number) => {
        void changeCharacter(index);
      }}
      onPreload={preloadSidebarPanel}
      onFolderMenu={openFolderMenu}
      onToggleFolder={toggleFolderOpen}
      onAddCharacter={() => {
        void addNewCharacter();
      }}
      onAvatarDragStart={avatarDragStart}
      onAvatarDragEnd={clearCurrentDrag}
      onAvatarDragOver={avatarDragOver}
      onAvatarDrop={avatarDrop}
      onDropZoneDragOver={handleDropZoneDragOver}
      onDropZoneDragLeave={handleDropZoneDragLeave}
      onDropZoneDrop={handleInsertDrop}
      onDragEnter={preventAll}
      getThumbnail={sidebarThumbnail}
    />
    {#if settings.hamburgerButtonBottom}
      <div
        class="rs-sidebar-menu-anchor border-t border-t-selected w-full relative text-white"
      >
        {#if menuMode === 1}
          <div
            use:sidebarMenuCutout
            class="rs-sidebar-menu-popover absolute bottom-full w-20 min-w-20 flex border-t-selected border-t bg-bgcolor flex-col items-center pt-2 rounded-t-md z-20 pb-2"
          >
            <SidebarMenuPopover
              placement="bottom"
              onSettings={toggleSettings}
              onHome={goHome}
              onPlayground={goPlayground}
              onSearch={openSearch}
              onPlugin={openPlugin}
              onGrid={openGridFromMenu}
            />
          </div>
        {/if}
      </div>
      <button
        class="rs-sidebar-menu-button flex h-8 min-h-8 w-14 min-w-14 cursor-pointer text-white mb-2 mt-2 items-center justify-center rounded-md bg-textcolor2 transition-colors hover:bg-blue-500"
        onclick={toggleHamburgerMenu}
        data-testid="hamburger-button"
      >
        <ListIcon />
      </button>
    {/if}
  </div>
{/if}

<SidebarPanel
  {hidden}
  {sideBarMode}
  enableDevTools={settings.enableDevTools}
  selectedCharacterChaId={characterItems[$selectedCharID]?.chaId}
  {reseter}
/>

{#if $DynamicGUI}
  <!-- Full-cover scrim BEHIND the sliding bars. With transform-based
         animation the backdrop must not sit next to the panel's final layout
         slot (that leaves an undimmed gap where the panel has not arrived
         yet). Covering everything at z-[-1] reproduces the old width
         animation's look - the whole area dims first, the opaque panel and
         avatar bar slide in on top of it, and at rest they cover the scrim
         exactly like before. -->
  <div
    role="button"
    tabindex="0"
    class="absolute inset-0 z-[-1]"
    class:hidden
    onclick={() => {
      if ($sideBarClosing) {
        return;
      }
      $sideBarClosing = true;
    }}
    onkeydown={(e) => {
      if (e.key === "Enter") {
        e.currentTarget.click();
      }
    }}
    class:sidebar-dark-animation={!$sideBarClosing}
    class:sidebar-dark-close-animation={$sideBarClosing}
  ></div>
{/if}

<style>
  .editMode {
    min-width: 6rem;
  }
  /* DynamicGUI overlay: the panel sits right of the w-20 (5rem) avatar bar,
     so shifting by calc(-100% - 5rem) moves it fully off-screen. Transform-only
     animation keeps this on the compositor; width animation would re-layout
     the whole panel content every frame. */
  /* Avatar bar: fixed 5rem wide. Desktop keeps the width animation (needed
     for flex re-layout); DynamicGUI overlay uses transform instead to avoid
     re-layout of the avatar list every frame. */
  @keyframes sub-sidebar-transition {
    from {
      transform: translateX(-100%);
    }
    to {
      transform: translateX(0);
    }
  }
  @keyframes sub-sidebar-transition-close {
    from {
      transform: translateX(0);
    }
    to {
      transform: translateX(-100%);
    }
  }
  @keyframes sub-sidebar-transition-width {
    from {
      width: 0rem;
      min-width: 0rem;
    }
    to {
      width: 5rem;
      min-width: 5rem;
    }
  }
  @keyframes sub-sidebar-transition-close-width {
    from {
      width: 5rem;
      min-width: 5rem;
      max-width: 5rem;
      right: 0rem;
    }
    to {
      width: 0rem;
      min-width: 0rem;
      max-width: 0rem;
      right: 10rem;
    }
  }
  @keyframes sidebar-dark-animation {
    from {
      opacity: 0;
    }
    to {
      opacity: 0.5;
    }
  }
  @keyframes sidebar-dark-closing-animation {
    from {
      opacity: 0.5;
    }
    to {
      opacity: 0;
    }
  }


  :global(.risu-sub-sidebar:not(.dynamic-sidebar)) {
    animation-name: sub-sidebar-transition-width;
    animation-duration: var(--risu-animation-speed);
  }
  :global(.risu-sub-sidebar-close:not(.dynamic-sidebar)) {
    animation-name: sub-sidebar-transition-close-width;
    animation-duration: var(--risu-animation-speed);
    animation-fill-mode: forwards;
    position: relative;
  }
  :global(.risu-sub-sidebar.dynamic-sidebar) {
    animation-name: sub-sidebar-transition;
    animation-duration: var(--risu-animation-speed);
    will-change: transform;
  }
  :global(.risu-sub-sidebar-close.dynamic-sidebar) {
    animation-name: sub-sidebar-transition-close;
    animation-duration: var(--risu-animation-speed);
    animation-fill-mode: forwards;
    position: relative;
    will-change: transform;
  }
  .sidebar-dark-animation {
    animation-name: sidebar-dark-animation;
    animation-duration: var(--risu-animation-speed);
    background-color: rgb(0, 0, 0);
    opacity: 0.5;
  }
  .sidebar-dark-close-animation {
    animation-name: sidebar-dark-closing-animation;
    animation-duration: var(--risu-animation-speed);
    background-color: rgb(0, 0, 0);
    opacity: 0;
  }
</style>
