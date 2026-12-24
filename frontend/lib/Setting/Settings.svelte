<script lang="ts">
  import { CircleArrowLeft, CircleXIcon } from "@lucide/svelte";
  import * as m from "src/paraglide/messages";
  import Lorepreset from "./lorepreset.svelte";
  import {
    MobileGUI,
    SettingsMenuIndex,
    settingsOpen,
    mobileBotTargetStore,
  } from "src/ts/core/stores.svelte";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import PostgresDbExplorerSettings from "./Pages/PostgresDbExplorerSettings.svelte";
  import StorageExplorerSettings from "./Pages/StorageExplorerSettings.svelte";
  import BrowserDbExplorerSettings from "./Pages/BrowserDbExplorerSettings.svelte";
  import BrowserStorageExplorerSettings from "./Pages/BrowserStorageExplorerSettings.svelte";
  import PluginStorageExplorerSettings from "./Pages/PluginStorageExplorerSettings.svelte";
  import { isNodeServer, isTauri, isTauriWindows } from "src/ts/core/platform";
  import { getActiveStorageRuntime } from "src/ts/storage/runtime/activeStorageRuntime";
  import { windowDragRegion } from "src/ts/desktop/nativeWindowChrome";
  import SettingsDesktopMenu from "./SettingsDesktopMenu.svelte";
  import SettingsMobileMenu from "./SettingsMobileMenu.svelte";
  import SettingsPageContent from "./SettingsPageContent.svelte";
  import {
    scrollToSettingAnchor,
    type SettingSearchResult,
  } from "src/ts/setting/searchIndex";
  import {
    resolveMenuTitle,
    type DesktopBotTarget,
    type SettingsSearchNavigation,
  } from "./settingsNavigation";

  const settingsKeys = [
    "enableRisuaiProTools",
    "settingsCloseButtonSize",
  ] as const;
  const settingsDefaults = {
    enableRisuaiProTools: false,
    settingsCloseButtonSize: 24,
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
  const enableRisuaiProTools = $derived(settings.enableRisuaiProTools);
  const settingsCloseButtonSize = $derived(settings.settingsCloseButtonSize);

  let openLoreList = $state(false);
  let dbExplorerOpen = $state(false);
  let storageExplorerOpen = $state(false);
  let pluginStorageExplorerOpen = $state(false);
  let searchNavigation = $state<SettingsSearchNavigation | null>(null);
  let desktopBotTarget = $state<DesktopBotTarget>({ submenu: 0, modelTab: "main" });
  let desktopPromptSubmenu = $state<number>(0);
  let desktopMediaSubmenu = $state<number>(0);
  let innerWidth = $state(
    typeof window !== "undefined" ? window.innerWidth : 1200,
  );
  let isMobile = $derived(innerWidth < 768 || $MobileGUI);
  const isRemoteStorage = (() => {
    if (isNodeServer) return true;
    try {
      return getActiveStorageRuntime().isRemote;
    } catch {
      return false;
    }
  })();
  const hasLocalExplorers = !isRemoteStorage;

  $effect(() => {
    if (!isMobile && $SettingsMenuIndex === -1) {
      $SettingsMenuIndex = 1;
    }
    if ($SettingsMenuIndex === -1) {
      $mobileBotTargetStore = null;
    }
  });

  $effect(() => {
    if (!searchNavigation || searchNavigation.subTab === undefined) return;
    if (searchNavigation.menuIndex === 1) {
      desktopBotTarget = {
        submenu: searchNavigation.subTab,
        modelTab: searchNavigation.modelTab || "main",
      };
    } else if (searchNavigation.menuIndex === 18) {
      desktopPromptSubmenu = searchNavigation.subTab;
    } else if (searchNavigation.menuIndex === 2) {
      desktopMediaSubmenu = searchNavigation.subTab;
    }
  });

  let currentMenuTitle = $derived(
    resolveMenuTitle($SettingsMenuIndex, isMobile, $mobileBotTargetStore?.title),
  );

  $effect(() => {
    if (searchNavigation && $SettingsMenuIndex !== searchNavigation.menuIndex) {
      searchNavigation = null;
    }
  });

  /**
   * Opens the prompt template page from the bot settings page.
   * 챗봇 설정 페이지에서 프롬프트 템플릿 페이지를 엽니다.
   */
  function handleGoPromptTemplate() {
    $SettingsMenuIndex = 13;
  }

  function handleSearchSelect(result: SettingSearchResult) {
    const target = result.target;
    if (target.kind === "dbExplorer") {
      storageExplorerOpen = false;
      pluginStorageExplorerOpen = false;
      dbExplorerOpen = true;
      return;
    }
    if (target.kind === "storageExplorer") {
      dbExplorerOpen = false;
      pluginStorageExplorerOpen = false;
      storageExplorerOpen = true;
      return;
    }
    dbExplorerOpen = false;
    storageExplorerOpen = false;
    pluginStorageExplorerOpen = false;
    searchNavigation = {
      menuIndex: target.menuIndex,
      subTab: target.subTab,
      modelTab: target.modelTab,
    };
    if (isMobile && (target.menuIndex === 1 || target.menuIndex === 2 || target.menuIndex === 18)) {
      $mobileBotTargetStore = {
        submenu: target.subTab ?? 0,
        modelTab: target.modelTab,
        title: result.label,
      };
    }
    $SettingsMenuIndex = target.menuIndex;
    const itemId = target.itemId;
    if (itemId) {
      requestAnimationFrame(() => scrollToSettingAnchor(itemId));
    }
  }
</script>

<svelte:window bind:innerWidth />

{#if isMobile}
  {#if $MobileGUI}
    <!-- MobileGUI embedded view in MobileBody -->
    <div
      class="flex-1 overflow-y-auto min-w-0 bg-bgcolor rs-setting-mobile-view w-full h-full"
    >
      {#if $SettingsMenuIndex === -1}
        <SettingsMobileMenu bind:dbExplorerOpen bind:storageExplorerOpen bind:pluginStorageExplorerOpen isRemoteStorage={isRemoteStorage} hasLocalExplorers={hasLocalExplorers} onselect={handleSearchSelect} enableRisuaiProTools={enableRisuaiProTools} />
      {:else}
        {#key $SettingsMenuIndex}
          <div
            class="py-4 px-4 pb-[max(var(--risu-safe-area-inset-bottom),32px)] flex flex-col min-w-0"
          >
            <SettingsPageContent
          menuIndex={$SettingsMenuIndex}
          searchNavigation={searchNavigation}
          isMobile={isMobile}
          mobileBotTarget={$mobileBotTargetStore}
          desktopBotTarget={desktopBotTarget}
          desktopPromptSubmenu={desktopPromptSubmenu}
          desktopMediaSubmenu={desktopMediaSubmenu}
          bind:openLoreList
          onGoPromptTemplate={handleGoPromptTemplate}
        />
          </div>
        {/key}
      {/if}
    </div>
  {:else}
    <!-- Standalone Mobile Modal (Dynamic GUI) -->
    <div
      class="fixed inset-0 z-[900] bg-bgcolor flex flex-col w-full h-full text-textcolor overflow-hidden rs-setting-cont"
    >
      <!-- Mobile Header (Safe Area Aware) -->
      <div
        class="relative w-full px-4 pt-[max(env(safe-area-inset-top),12px)] pb-3 border-b border-b-darkborderc bg-darkbg/95 backdrop-blur-md flex justify-between items-center shrink-0 z-20 rs-setting-mobile-header"
      >
        <div
          class="absolute inset-0 rs-setting-mobile-drag-region"
          class:right-36={isTauriWindows}
          use:windowDragRegion
          aria-hidden="true"
        ></div>
        <div
          class="z-10 flex items-center gap-2 min-w-0 rs-setting-mobile-heading-group"
        >
          {#if $SettingsMenuIndex !== -1}
            <button
              class="hover:text-green-500 text-textcolor transition-colors cursor-pointer shrink-0 p-1 flex items-center justify-center"
              onclick={() => {
                $SettingsMenuIndex = -1;
                $mobileBotTargetStore = null;
              }}
              aria-label="Back"
            >
              <CircleArrowLeft size={settingsCloseButtonSize || 24} />
            </button>
          {/if}
          <h1
            class="font-bold text-lg text-textcolor truncate m-0 rs-setting-mobile-title"
          >
            {$SettingsMenuIndex === -1 ? m.settings() : currentMenuTitle}
          </h1>
        </div>
        <button
          class="relative z-10 hover:text-green-500 text-textcolor transition-colors cursor-pointer shrink-0 p-1 flex items-center justify-center"
          onclick={() => {
            settingsOpen.set(false);
          }}
          aria-label="Close"
        >
          <CircleXIcon size={settingsCloseButtonSize || 24} />
        </button>
      </div>

      <!-- Mobile Content -->
      <div
        class="flex-1 overflow-y-auto min-w-0 bg-bgcolor rs-setting-mobile-view"
      >
        {#if $SettingsMenuIndex === -1}
          <SettingsMobileMenu bind:dbExplorerOpen bind:storageExplorerOpen bind:pluginStorageExplorerOpen isRemoteStorage={isRemoteStorage} hasLocalExplorers={hasLocalExplorers} onselect={handleSearchSelect} enableRisuaiProTools={enableRisuaiProTools} />
        {:else}
          {#key $SettingsMenuIndex}
            <div
              class="py-4 px-4 pb-[max(var(--risu-safe-area-inset-bottom),32px)] flex flex-col min-w-0"
            >
              <SettingsPageContent
          menuIndex={$SettingsMenuIndex}
          searchNavigation={searchNavigation}
          isMobile={isMobile}
          mobileBotTarget={$mobileBotTargetStore}
          desktopBotTarget={desktopBotTarget}
          desktopPromptSubmenu={desktopPromptSubmenu}
          desktopMediaSubmenu={desktopMediaSubmenu}
          bind:openLoreList
          onGoPromptTemplate={handleGoPromptTemplate}
        />
            </div>
          {/key}
        {/if}
      </div>
    </div>
  {/if}
{:else}
  <!-- Desktop Floating Modal -->
  <div
    class="fixed inset-0 z-[900] bg-black/60 backdrop-blur-[2px] flex items-center justify-center p-2 sm:p-4 md:p-6 rs-setting-backdrop"
    role="presentation"
    onclick={(e) => {
      if (e.target === e.currentTarget) {
        settingsOpen.set(false);
      }
    }}
  >
    {#if isTauri}
      <div
        class="fixed top-0 left-0 h-8 z-[915]"
        class:right-1={!isTauriWindows}
        class:right-36={isTauriWindows}
        use:windowDragRegion
        aria-hidden="true"
      ></div>
    {/if}

    <div
      class="relative w-[90vw] h-[90vh] bg-bgcolor rounded-2xl shadow-2xl border border-darkborderc overflow-hidden flex flex-row rs-setting-cont-2"
    >
      {#if isTauri}
        <div
          class="absolute top-0 left-0 right-14 h-6 z-10"
          use:windowDragRegion
          aria-hidden="true"
        ></div>
      {/if}

      <!-- Sidebar -->
      <div
        class="rs-settings-menu flex h-full flex-col p-3 pt-4 gap-1 overflow-y-auto relative rs-setting-cont-3 shrink-0 bg-darkbg border-r border-darkborderc w-64 md:w-72"
      >
        <SettingsDesktopMenu bind:desktopBotTarget bind:desktopPromptSubmenu bind:desktopMediaSubmenu bind:dbExplorerOpen bind:storageExplorerOpen bind:pluginStorageExplorerOpen enableRisuaiProTools={enableRisuaiProTools} isRemoteStorage={isRemoteStorage} hasLocalExplorers={hasLocalExplorers} onselect={handleSearchSelect} />
      </div>

      <!-- Content Area -->
      {#key $SettingsMenuIndex}
        <div
          class="grow py-6 px-6 bg-bgcolor flex flex-col text-textcolor overflow-y-auto relative rs-setting-cont-4 min-w-0"
        >
          <SettingsPageContent
          menuIndex={$SettingsMenuIndex}
          searchNavigation={searchNavigation}
          isMobile={isMobile}
          mobileBotTarget={$mobileBotTargetStore}
          desktopBotTarget={desktopBotTarget}
          desktopPromptSubmenu={desktopPromptSubmenu}
          desktopMediaSubmenu={desktopMediaSubmenu}
          bind:openLoreList
          onGoPromptTemplate={handleGoPromptTemplate}
        />
        </div>
      {/key}

      <!-- Close Button -->
      <button
        class="absolute top-3 right-3 hover:text-green-500 text-textcolor p-1.5 transition-colors z-20 cursor-pointer"
        onclick={() => {
          settingsOpen.set(false);
        }}
        aria-label="Close"
        data-testid="settings-close-button"
      >
        <CircleXIcon size={settingsCloseButtonSize || 24} />
      </button>
    </div>
  </div>
{/if}

{#if openLoreList || dbExplorerOpen || storageExplorerOpen || pluginStorageExplorerOpen}
  <div class="fixed inset-0 z-[910]">
    {#if openLoreList}
      <Lorepreset
        close={() => {
          openLoreList = false;
        }}
      />
    {/if}
    {#if dbExplorerOpen}
      {#if isRemoteStorage}
        <PostgresDbExplorerSettings
          close={() => {
            dbExplorerOpen = false;
          }}
        />
      {:else if hasLocalExplorers}
        <BrowserDbExplorerSettings
          close={() => {
            dbExplorerOpen = false;
          }}
        />
      {/if}
    {/if}
    {#if storageExplorerOpen}
      {#if isRemoteStorage}
        <StorageExplorerSettings
          close={() => {
            storageExplorerOpen = false;
          }}
        />
      {:else if hasLocalExplorers}
        <BrowserStorageExplorerSettings
          close={() => {
            storageExplorerOpen = false;
          }}
        />
      {/if}
    {/if}
    {#if pluginStorageExplorerOpen}
      <PluginStorageExplorerSettings
        close={() => {
          pluginStorageExplorerOpen = false;
        }}
      />
    {/if}
  </div>
{/if}

<style>
  :global(.rs-setting-mobile-view h2:first-of-type) {
    display: none !important;
  }
</style>
