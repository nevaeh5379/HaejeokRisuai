<script lang="ts">
  import { ChevronDownIcon, PanelLeftCloseIcon, SettingsIcon } from "@lucide/svelte";
  import isEqual from "lodash/isEqual";
  import { get } from "svelte/store";
  import { onMount } from "svelte";
  import * as m from "src/paraglide/messages";
  import { CharEmotion, pendingCharID } from "../../../ts/character/stores.svelte";
  import {
    DynamicGUI,
    QuickSettings,
    selectedCharID,
    settingsOpen,
    sideBarClosing,
    sideBarStore,
  } from "../../../ts/core/stores.svelte";
  import {
    ConnectionIsHost,
    ConnectionOpenStore,
    RoomIdStore,
  } from "src/ts/sync/multiuserState";
  import { btwRuntime } from "src/ts/process/btw/btwRuntime.svelte";
  import {
    Order,
    type DragItem,
    type DropPosition,
  } from "../../../ts/sidebar/order";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import { getCharacterListItemByIndex } from "src/ts/character/lookup";
  import {
    getCharImage,
    preloadCharacterImage,
  } from "../../../ts/character/image";
  import { getPreparedNativeThumbnailSrc } from "src/ts/core/globalApi.svelte";
  import { checkCharOrder } from "src/ts/character/order";
  import { isTauriMacOS, isTauriWindows } from "src/ts/core/platform";
  import { windowDragRegion } from "src/ts/desktop/nativeWindowChrome";
  import { sideBarSize } from "src/ts/gui/guisize";
  import LazyComponent from "../../Others/LazyComponent.svelte";
  import {
    preloadChatSidebarPanel,
  } from "../sidebarPanelLoaders";
  import {
    buildSidebarItems,
    handleSidebarFolderContextMenu,
    type SidebarItem,
  } from "../sidebarHelpers";
  import NewSidebarCharacterList from "./NewSidebarCharacterList.svelte";
  import NewSidebarChatList from "./NewSidebarChatList.svelte";
  import NewSidebarElasticBorder from "./NewSidebarElasticBorder.svelte";
  import NewSidebarLavaLamp from "./NewSidebarLavaLamp.svelte";

  interface Props {
    hidden?: boolean;
  }

  let { hidden = false }: Props = $props();

  const recentSessionsLoader = () => import("../RecentSessionsList.svelte");
  const quickSettingsLoader = () => import("../../Others/QuickSettingsGUI.svelte");
  const btwPanelLoader = () => import("../../ChatScreens/BtwPanel.svelte");

  const settingsKeys = [
    "characterOrder",
    "roundIcons",
    "sidebarLavaLamp",
    "sidebarElasticBorder",
  ] as const;
  const settingsDefaults = {
    characterOrder: [],
    roundIcons: false,
    sidebarLavaLamp: false,
    sidebarElasticBorder: false,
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

  const characterItems = $derived(characterListQuery.data ?? []);
  const characterOrder = $derived(
    structuredClone($state.snapshot(settings.characterOrder)),
  );
  const order = $derived(new Order(characterOrder));

  let charImages = $state<SidebarItem[]>([]);
  let showingCharacters = $state(false);
  let sidebarEle: HTMLElement | undefined = $state();

  const selectedCharacter = $derived(
    $selectedCharID >= 0 ? characterItems[$selectedCharID] : undefined,
  );
  const headerBotName = $derived(selectedCharacter?.name ?? m.character());

  sideBarClosing.set(false);

  $effect(() => {
    const nextItems = buildSidebarItems(characterItems, characterOrder);
    if (!isEqual(charImages, nextItems)) {
      charImages = nextItems;
    }
  });

  /**
   * Persists the local character order to SQL storage and normalizes invalid entries.
   * 로컬 캐릭터 순서를 SQL 저장소에 저장하고 유효하지 않은 항목을 정리함.
   */
  async function persistCharacterOrder(): Promise<void> {
    const sql = await getSqlStorage();
    await sql.setting.set(
      "characterOrder",
      structuredClone($state.snapshot(characterOrder)),
    );
    await checkCharOrder();
  }

  /**
   * Moves a character or folder within `characterOrder` and persists the change.
   * `characterOrder` 내에서 캐릭터나 폴더의 위치를 이동하고 변경 사항을 저장함.
   *
   * @param source - Dragged character or folder descriptor. 드래그한 캐릭터 또는 폴더 정보.
   * @param target - Destination drop position. 드롭할 대상 위치.
   */
  function moveCharacterOrder(source: DragItem, target: DropPosition): void {
    if (order.move(source, target)) {
      charImages = buildSidebarItems(characterItems, characterOrder);
      void persistCharacterOrder();
    }
  }

  /**
   * Resolves a thumbnail image source for a character or folder.
   * 캐릭터 또는 폴더의 썸네일 이미지 경로를 가져옴.
   *
   * @param loc - Asset location key. 에셋 경로 키.
   * @returns Image source URL or empty string. 이미지 URL 또는 빈 문자열.
   */
  async function sidebarThumbnail(loc: string | undefined): Promise<string> {
    if (!loc) return "";
    return (
      getPreparedNativeThumbnailSrc(loc) ??
      (await getCharImage(loc, "plain", { thumbnail: true })) ??
      ""
    );
  }

  /**
   * Resets transient sidebar states before navigation.
   * 화면 전환 전에 임시 사이드바 상태를 초기화함.
   */
  function reseter(): void {
    pendingCharID.set(-1);
    settingsOpen.set(false);
    CharEmotion.set({});
  }

  /**
   * Selects a character and switches back to its chat sessions list.
   * 캐릭터를 선택하고 해당 캐릭터의 채팅 세션 목록으로 돌아감.
   *
   * @param index - Character index in the list. 목록에서의 캐릭터 인덱스.
   */
  async function selectCharacter(index: number): Promise<void> {
    showingCharacters = false;
    reseter();
    pendingCharID.set(index);
    void preloadChatSidebarPanel();
    const item = await getCharacterListItemByIndex(index);
    void preloadCharacterImage(item?.image ?? "");
    const { changeChar } = await import("../../../ts/character/operations");
    if (get(pendingCharID) !== index) {
      return;
    }
    void changeChar(index);
  }

  /**
   * Starts the add-character flow.
   * 새 캐릭터 추가 흐름을 시작함.
   */
  async function addNewCharacter(): Promise<void> {
    const { addCharacter } = await import("../../../ts/character/flows");
    await addCharacter({ reseter });
  }

  /**
   * Toggles between the chat session list and the character picker.
   * 채팅 세션 목록과 캐릭터 목록 사이를 전환함.
   */
  function toggleCharacterPicker(): void {
    showingCharacters = !showingCharacters;
  }

  /**
   * Toggles the application settings modal.
   * 애플리케이션 설정 창을 열거나 닫음.
   */
  function toggleSettings(): void {
    const wasOpen = get(settingsOpen);
    reseter();
    settingsOpen.set(!wasOpen);
  }

  /**
   * Opens the context menu for a folder item.
   * 폴더 항목의 컨텍스트 메뉴를 염.
   *
   * @param event - Mouse contextmenu event. 마우스 컨텍스트 메뉴 이벤트.
   * @param item - Target sidebar item. 대상 사이드바 항목.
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
   * Preloads the side chat list chunk on hover.
   * 호버 시 사이드 채팅 목록 청크를 미리 불러옴.
   */
  function preloadSidebarPanel(): void {
    void preloadChatSidebarPanel();
  }

  /**
   * Starts the sidebar closing animation once.
   * 사이드바 닫기 애니메이션을 한 번 시작함.
   */
  function closeSidebar(): void {
    if ($sideBarClosing) return;
    $sideBarClosing = true;
  }

  onMount(() => {
    const warm = () => {
      void preloadChatSidebarPanel();
      void import("../RecentSessionsList.svelte");
    };
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(warm, { timeout: 3000 });
    } else {
      setTimeout(warm, 800);
    }
  });
</script>

<aside
  bind:this={sidebarEle}
  class="rs-new-sidebar relative h-full flex-col bg-darkbg text-textcolor max-h-full select-none {settings.sidebarElasticBorder
    ? ''
    : 'border-r border-darkborderc/50'}"
  class:rs-new-sidebar-open={!$sideBarClosing}
  class:rs-new-sidebar-close={$sideBarClosing}
  class:dynamic-sidebar={$DynamicGUI}
  class:w-72={$sideBarSize === 0}
  class:w-80={$sideBarSize === 1}
  class:w-88={$sideBarSize === 2}
  class:w-96={$sideBarSize === 3}
  class:min-w-72={!$DynamicGUI && $sideBarSize === 0}
  class:min-w-80={!$DynamicGUI && $sideBarSize === 1}
  class:min-w-88={!$DynamicGUI && $sideBarSize === 2}
  class:min-w-96={!$DynamicGUI && $sideBarSize === 3}
  class:max-w-[calc(100%-3.5rem)]={$DynamicGUI}
  class:hidden
  class:flex={!hidden}
  onanimationend={(event) => {
    if ($sideBarClosing && event.target === event.currentTarget) {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => sideBarStore.set(false));
      });
    }
  }}
>
  {#if settings.sidebarElasticBorder}
    <NewSidebarElasticBorder
      container={sidebarEle}
      active={!hidden && !$sideBarClosing}
    />
  {/if}

  {#if settings.sidebarLavaLamp}
    <NewSidebarLavaLamp
      container={sidebarEle}
      active={!hidden && !$sideBarClosing}
    />
  {/if}

  {#if isTauriMacOS || isTauriWindows}
    <div
      class="absolute top-0 left-0 right-0 h-5 z-10"
      use:windowDragRegion
      aria-hidden="true"
    ></div>
  {/if}

  <header
    class="relative z-20 grid grid-cols-[2rem_1fr_2rem] items-center h-12 px-2.5 shrink-0"
    class:pt-2={isTauriMacOS}
  >
    <button
      type="button"
      onclick={closeSidebar}
      aria-label="Close sidebar"
      class="h-8 w-8 rounded-lg flex items-center justify-center text-textcolor2 hover:text-textcolor hover:bg-selected/60 transition-colors cursor-pointer"
    >
      <PanelLeftCloseIcon size={17} />
    </button>
    <button
      type="button"
      onclick={toggleCharacterPicker}
      data-testid="new-sidebar-bot-switcher"
      aria-expanded={showingCharacters}
      class="inline-flex items-center justify-center gap-1.5 max-w-full justify-self-center px-3 py-1.5 rounded-lg text-sm font-semibold text-textcolor hover:bg-selected/60 transition-colors cursor-pointer"
      class:bg-selected={showingCharacters}
    >
      <span class="truncate">{headerBotName}</span>
      <ChevronDownIcon
        size={14}
        class="shrink-0 text-textcolor2 transition-transform duration-150 {showingCharacters
          ? 'rotate-180'
          : ''}"
      />
    </button>
    <div aria-hidden="true"></div>
  </header>

  <div
    class="relative z-10 flex-1 min-h-0 flex flex-col overflow-hidden"
    class:px-3={!btwRuntime.open}
    class:py-1={!btwRuntime.open}
  >
    {#if btwRuntime.open}
      <LazyComponent loader={btwPanelLoader} />
    {:else if QuickSettings.open}
      <div class="flex-1 min-h-0 overflow-y-auto">
        <LazyComponent loader={quickSettingsLoader} />
      </div>
    {:else if showingCharacters}
      <NewSidebarCharacterList
        items={charImages}
        selectedCharIndex={$selectedCharID}
        iconRounded={settings.roundIcons}
        getThumbnail={sidebarThumbnail}
        onSelectCharacter={(index: number) => {
          void selectCharacter(index);
        }}
        onPreload={preloadSidebarPanel}
        onAddCharacter={() => {
          void addNewCharacter();
        }}
        onFolderMenu={openFolderMenu}
        onMoveItem={moveCharacterOrder}
      />
    {:else if $selectedCharID < 0}
      <div class="flex-1 min-h-0 overflow-y-auto">
        <LazyComponent loader={recentSessionsLoader} props={{ reseter }} />
      </div>
    {:else if $ConnectionOpenStore}
      <div class="flex flex-col p-2">
        <h1 class="text-lg font-semibold">{m.connectionOpen()}</h1>
        <span class="text-textcolor2 text-xs mb-3">{m.connectionOpenInfo()}</span>
        <div class="flex gap-1 text-xs">
          <span>ID:</span>
          <span class="text-blue-500">{$RoomIdStore}</span>
        </div>
        <div class="text-xs mt-1">
          {#if $ConnectionIsHost}
            <span class="text-emerald-500">{m.connectionHost()}</span>
          {:else}
            <span class="text-textcolor2">{m.connectionGuest()}</span>
          {/if}
        </div>
      </div>
    {:else}
      <NewSidebarChatList />
    {/if}
  </div>

  <footer class="relative z-10 flex items-center px-3 py-2.5 shrink-0">
    <button
      type="button"
      onclick={toggleSettings}
      data-testid="settings-button"
      title={m.settings()}
      aria-label={m.settings()}
      class="h-8 w-8 rounded-lg flex items-center justify-center text-textcolor2 hover:text-textcolor hover:bg-selected/60 transition-colors cursor-pointer"
    >
      <SettingsIcon size={18} />
    </button>
  </footer>
</aside>

{#if $DynamicGUI}
  <div
    role="button"
    tabindex="0"
    aria-label="Close sidebar"
    class="absolute inset-0 z-[-1]"
    class:hidden
    onclick={closeSidebar}
    onkeydown={(e) => {
      if (e.key === "Enter" || e.key === " ") {
        closeSidebar();
      }
    }}
    class:new-sidebar-scrim-open={!$sideBarClosing}
    class:new-sidebar-scrim-close={$sideBarClosing}
  ></div>
{/if}

<style>
  @keyframes new-sidebar-slide-in {
    from {
      transform: translateX(-100%);
    }
    to {
      transform: translateX(0);
    }
  }
  @keyframes new-sidebar-slide-out {
    from {
      transform: translateX(0);
    }
    to {
      transform: translateX(-100%);
    }
  }
  @keyframes new-sidebar-scrim-in {
    from {
      opacity: 0;
    }
    to {
      opacity: 0.5;
    }
  }
  @keyframes new-sidebar-scrim-out {
    from {
      opacity: 0.5;
    }
    to {
      opacity: 0;
    }
  }

  .rs-new-sidebar-open.dynamic-sidebar {
    animation: new-sidebar-slide-in var(--risu-animation-speed) ease-out;
    will-change: transform;
  }
  .rs-new-sidebar-close.dynamic-sidebar {
    animation: new-sidebar-slide-out var(--risu-animation-speed) ease-in forwards;
    will-change: transform;
  }
  .rs-new-sidebar-close:not(.dynamic-sidebar) {
    animation: new-sidebar-slide-out var(--risu-animation-speed) ease-in forwards;
  }
  .new-sidebar-scrim-open {
    animation: new-sidebar-scrim-in var(--risu-animation-speed) forwards;
    background-color: rgb(0, 0, 0);
  }
  .new-sidebar-scrim-close {
    animation: new-sidebar-scrim-out var(--risu-animation-speed) forwards;
    background-color: rgb(0, 0, 0);
  }
</style>
