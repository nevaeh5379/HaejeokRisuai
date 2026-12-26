<script lang="ts">
  import {
    ActivityIcon,
    BookIcon,
    BookmarkIcon,
    BracesIcon,
    PanelRightIcon,
    Share2Icon,
    SlidersHorizontalIcon,
    SmileIcon,
    UserIcon,
    Volume2Icon,
  } from "@lucide/svelte";
  import { CharConfigSubMenu } from "../../../ts/character/stores.svelte";
  import { DynamicGUI, selectedCharID } from "../../../ts/core/stores.svelte";
  import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
  import { createSqlQuery, createSettingsQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import * as m from "src/paraglide/messages";
  import LazyComponent from "../../Others/LazyComponent.svelte";
  import {
    loadCharConfig,
    preloadCharacterSidebarPanel,
  } from "../sidebarPanelLoaders";
  import { readSideChatCharacterInfo } from "../sideChatListHelpers";
  import NewSidebarElasticBorder from "./NewSidebarElasticBorder.svelte";
  import {
    rightCharacterPanelOpen,
    toggleRightCharacterPanel,
  } from "./newSidebarState";

  type RightPanelMode = "character" | "toggles";

  /** One icon entry in the single-row CharConfig submenu strip. CharConfig 하위 메뉴 한 줄 아이콘 띠의 항목 하나. */
  interface CharSubMenuItem {
    subMenu: number;
    icon: typeof UserIcon;
    testid: string;
    title: () => string;
    ariaLabel: () => string;
    hideForGroup?: boolean;
  }

  const charSubMenuItems: readonly CharSubMenuItem[] = [
    { subMenu: 0, icon: UserIcon, testid: "sidebar-user-icon", title: m.basic, ariaLabel: m.characterProfile },
    { subMenu: 1, icon: SmileIcon, testid: "sidebar-smile-icon", title: m.displayTab, ariaLabel: m.characterDisplay },
    { subMenu: 3, icon: BookIcon, testid: "sidebar-book-icon", title: m.loreBook, ariaLabel: m.loreBook },
    { subMenu: 5, icon: Volume2Icon, testid: "sidebar-volume2-icon", title: m.voiceAndTTS, ariaLabel: m.voiceAndTTS, hideForGroup: true },
    { subMenu: 4, icon: BracesIcon, testid: "sidebar-braces-icon", title: m.scripts, ariaLabel: m.scriptsAndTriggers, hideForGroup: true },
    { subMenu: 2, icon: ActivityIcon, testid: "sidebar-activity-icon", title: m.advanced, ariaLabel: m.advancedSettings },
    { subMenu: 6, icon: Share2Icon, testid: "sidebar-share2-icon", title: m.shareCharacter, ariaLabel: m.shareCharacter, hideForGroup: true },
  ];

  const togglesLoader = () => import("../Toggles.svelte");
  const favoriteTogglesLoader = () =>
    import("./FavoriteTogglesPopover.svelte");

  let panelMode = $state<RightPanelMode>("character");
  let favoritesOpen = $state(false);
  let panelEle: HTMLElement | undefined = $state();
  const hasSelectedCharacter = $derived($selectedCharID >= 0);

  const charInfoQuery = createSqlQuery({
    domains: ["character"],
    query: async () => {
      const chaId = activeSelection.chaId;
      if (!chaId) return null;
      const sql = await getSqlStorage();
      return readSideChatCharacterInfo(sql, chaId);
    },
  });

  const borderSettingKeys = ["sidebarElasticBorder"] as const;
  const borderSettingsQuery = createSettingsQuery(borderSettingKeys);
  const elasticBorderEnabled = $derived(
    borderSettingsQuery.data?.sidebarElasticBorder ?? false,
  );

  const isGroupCharacter = $derived(charInfoQuery.data?.type === "group");

  $effect(() => {
    if (!hasSelectedCharacter && $rightCharacterPanelOpen) {
      rightCharacterPanelOpen.set(false);
    }
    if (!hasSelectedCharacter || ($rightCharacterPanelOpen && $DynamicGUI)) {
      favoritesOpen = false;
    }
  });

  /**
   * Toggles the quick favorite-toggles popover.
   * 빠른 즐겨찾기 토글 팝오버를 열거나 닫음.
   */
  function toggleFavoritesPopover(): void {
    favoritesOpen = !favoritesOpen;
  }

  /**
   * Opens the right panel directly on the toggles tab.
   * 우측 패널을 토글 탭으로 바로 염.
   */
  function openTogglesTab(): void {
    favoritesOpen = false;
    panelMode = "toggles";
    rightCharacterPanelOpen.set(true);
  }

  /**
   * Selects a CharConfig submenu tab and switches to character view.
   * CharConfig 하위 메뉴 탭을 선택하고 캐릭터 설정 보기로 전환함.
   *
   * @param subMenu - CharConfigSubMenu index. CharConfig 하위 메뉴 인덱스.
   */
  function selectCharSubMenu(subMenu: number): void {
    panelMode = "character";
    CharConfigSubMenu.set(subMenu);
  }

  /**
   * Switches the right panel to the presets and toggles view.
   * 우측 패널을 프리셋 및 토글 보기로 전환함.
   */
  function selectTogglesView(): void {
    panelMode = "toggles";
  }

  /**
   * Closes the right-side panel.
   * 우측 패널을 닫음.
   */
  function closePanel(): void {
    rightCharacterPanelOpen.set(false);
  }

  /**
   * Preloads the character configuration component when the toggle is hovered.
   * 토글 버튼 호버 시 캐릭터 설정 컴포넌트를 미리 불러옴.
   */
  function preloadPanel(): void {
    void preloadCharacterSidebarPanel();
  }
</script>

{#snippet panelContent()}
  <div class="flex items-center justify-between gap-1 px-3 pt-2.5 pb-2 shrink-0">
    <div class="flex items-center gap-0.5 min-w-0">
      {#each charSubMenuItems as item (item.subMenu)}
        {#if !(isGroupCharacter && item.hideForGroup)}
          {@const Icon = item.icon}
          {@const active = panelMode === "character" && $CharConfigSubMenu === item.subMenu}
          <button
            type="button"
            data-testid={item.testid}
            onclick={() => selectCharSubMenu(item.subMenu)}
            title={item.title()}
            aria-label={item.ariaLabel()}
            class="h-8 w-8 rounded-lg flex items-center justify-center transition-colors cursor-pointer"
            class:bg-selected={active}
            class:text-textcolor={active}
            class:text-textcolor2={!active}
            class:hover:text-textcolor={!active}
            class:hover:bg-selected={!active}
          >
            <Icon size={17} />
          </button>
        {/if}
      {/each}

      <div class="w-px h-4 bg-darkborderc/70 mx-1 shrink-0" aria-hidden="true"></div>

      <button
        type="button"
        onclick={selectTogglesView}
        title={m.presetsAndToggles()}
        aria-label={m.presetsAndToggles()}
        class="h-8 w-8 rounded-lg flex items-center justify-center transition-colors cursor-pointer"
        class:bg-selected={panelMode === "toggles"}
        class:text-textcolor={panelMode === "toggles"}
        class:text-textcolor2={panelMode !== "toggles"}
        class:hover:text-textcolor={panelMode !== "toggles"}
        class:hover:bg-selected={panelMode !== "toggles"}
      >
        <SlidersHorizontalIcon size={17} />
      </button>
    </div>

    <button
      type="button"
      onclick={toggleRightCharacterPanel}
      data-testid="new-sidebar-right-panel-toggle"
      aria-label={m.closeRightPanel()}
      class="h-8 w-8 shrink-0 rounded-lg flex items-center justify-center text-textcolor2 hover:text-textcolor hover:bg-selected/60 transition-colors cursor-pointer"
    >
      <PanelRightIcon size={17} />
    </button>
  </div>

  <div class="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-3 pb-4">
    {#if panelMode === "character"}
      <LazyComponent loader={loadCharConfig} props={{ hideSubNav: true }} />
    {:else}
      <LazyComponent
        loader={togglesLoader}
        props={{ noContainer: true, showFavoriteStars: true }}
      />
    {/if}
  </div>
{/snippet}

{#if hasSelectedCharacter}
  {@const desktopRightPanelOpen = $rightCharacterPanelOpen && !$DynamicGUI}
  {#if !($rightCharacterPanelOpen && $DynamicGUI)}
    <div
      class="fixed top-3 z-30 flex items-center gap-1.5 transition-[right] duration-150"
      style:right={desktopRightPanelOpen ? "calc(24rem + 0.75rem)" : "0.75rem"}
    >
      <button
        type="button"
        data-favorite-toggles-trigger
        onclick={toggleFavoritesPopover}
        aria-pressed={favoritesOpen}
        aria-label={m.favoriteToggles()}
        title={m.favoriteToggles()}
        class="h-8 w-8 rounded-lg flex items-center justify-center bg-darkbg/80 border backdrop-blur-xs transition-colors cursor-pointer"
        class:bg-selected={favoritesOpen}
        class:border-selected={favoritesOpen}
        class:text-textcolor={favoritesOpen}
        class:border-darkborderc={!favoritesOpen}
        class:text-textcolor2={!favoritesOpen}
        class:hover:text-textcolor={!favoritesOpen}
        class:hover:border-selected={!favoritesOpen}
      >
        <BookmarkIcon size={16} />
      </button>
      {#if !$rightCharacterPanelOpen}
        <button
          type="button"
          onclick={toggleRightCharacterPanel}
          onpointerenter={preloadPanel}
          data-testid="new-sidebar-right-panel-toggle"
          aria-pressed={false}
          aria-label={m.openRightPanel()}
          class="h-8 w-8 rounded-lg flex items-center justify-center bg-darkbg/80 border border-darkborderc text-textcolor2 hover:text-textcolor hover:border-selected backdrop-blur-xs transition-colors cursor-pointer"
        >
          <PanelRightIcon size={17} />
        </button>
      {/if}
    </div>
  {/if}

  {#if $rightCharacterPanelOpen && $DynamicGUI}
    <div class="fixed inset-0 z-40 flex justify-end">
      <div
        role="button"
        tabindex="0"
        aria-label={m.closeRightPanel()}
        class="absolute inset-0 bg-black/50"
        onclick={closePanel}
        onkeydown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            closePanel();
          }
        }}
      ></div>
      <aside
        bind:this={panelEle}
        class="relative z-10 h-full w-96 max-w-[calc(100%-3rem)] bg-darkbg text-textcolor flex flex-col {elasticBorderEnabled
          ? ''
          : 'border-l border-darkborderc/60'}"
      >
        {#if elasticBorderEnabled}
          <NewSidebarElasticBorder
            container={panelEle}
            side="left"
            active={$rightCharacterPanelOpen}
          />
        {/if}
        {@render panelContent()}
      </aside>
    </div>
  {:else if $rightCharacterPanelOpen}
    <aside
      bind:this={panelEle}
      class="relative h-full w-96 min-w-96 bg-darkbg text-textcolor flex flex-col shrink-0 {elasticBorderEnabled
        ? ''
        : 'border-l border-darkborderc/60'}"
    >
      {#if elasticBorderEnabled}
        <NewSidebarElasticBorder
          container={panelEle}
          side="left"
          active={$rightCharacterPanelOpen}
        />
      {/if}
      {@render panelContent()}
    </aside>
  {/if}

  {#if favoritesOpen}
    <LazyComponent
      loader={favoriteTogglesLoader}
      props={{
        offsetForRightPanel: desktopRightPanelOpen,
        onManageToggles: openTogglesTab,
      }}
    />
  {/if}
{/if}
