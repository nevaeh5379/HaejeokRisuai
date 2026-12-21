<script lang="ts">
  import {
    ConnectionIsHost,
    ConnectionOpenStore,
    RoomIdStore,
  } from "src/ts/sync/multiuserState";
  import {
    botMakerMode,
    DynamicGUI,
    QuickSettings,
    selectedCharID,
    sideBarClosing,
    sideBarStore,
  } from "../../ts/core/stores.svelte";
  import { sideBarSize } from "src/ts/gui/guisize";
  import { btwRuntime } from "src/ts/process/btw/btwRuntime.svelte";
  import * as m from "src/paraglide/messages";
  import LazyComponent from "../Others/LazyComponent.svelte";
  import { WrenchIcon } from "@lucide/svelte";
  import {
    loadCharConfig,
    loadSideChatList,
  } from "./sidebarPanelLoaders";

  interface Props {
    hidden: boolean;
    sideBarMode: number;
    enableDevTools: boolean;
    selectedCharacterChaId: string | undefined;
    reseter: () => void;
  }

  let {
    hidden,
    sideBarMode,
    enableDevTools,
    selectedCharacterChaId,
    reseter,
  }: Props = $props();

  let devTool = $state(false);

  const recentSessionsLoader = () => import("./RecentSessionsList.svelte");
  const devToolLoader = () => import("./DevTool.svelte");
  const quickSettingsLoader = () => import("../Others/QuickSettingsGUI.svelte");
  const btwPanelLoader = () => import("../ChatScreens/BtwPanel.svelte");

/**
 * Loads the side-chat panel and clears dev-tool mode.
 * 사이드 채팅 패널을 불러오고 개발 도구 모드를 해제합니다.
 */
  function openChatTab(): void {
    void loadSideChatList();
    devTool = false;
    botMakerMode.set(false);
  }

/**
 * Loads character config and enables character mode.
 * 캐릭터 설정을 불러오고 캐릭터 모드를 활성화합니다.
 */
  function openCharacterTab(): void {
    void loadCharConfig();
    devTool = false;
    botMakerMode.set(true);
  }

/**
 * Starts the sidebar closing animation once.
 * 사이드바 닫기 애니메이션을 한 번 시작합니다.
 */
  function closePanel(): void {
    if ($sideBarClosing) {
      return;
    }
    $sideBarClosing = true;
  }
</script>

<div
  class="setting-area rs-sidebar-panel relative h-full flex-col overflow-x-hidden bg-darkbg text-textcolor max-h-full"
  class:overflow-hidden={btwRuntime.open}
  class:overflow-y-auto={!btwRuntime.open}
  class:py-0={btwRuntime.open}
  class:py-6={!btwRuntime.open}
  class:risu-sidebar={!$sideBarClosing}
  class:w-96={$sideBarSize === 0}
  class:w-110={$sideBarSize === 1}
  class:w-124={$sideBarSize === 2}
  class:w-138={$sideBarSize === 3}
  class:risu-sidebar-close={$sideBarClosing}
  class:min-w-96={!$DynamicGUI && $sideBarSize === 0}
  class:min-w-110={!$DynamicGUI && $sideBarSize === 1}
  class:min-w-124={!$DynamicGUI && $sideBarSize === 2}
  class:min-w-138={!$DynamicGUI && $sideBarSize === 3}
  class:px-0={btwRuntime.open}
  class:px-2={$DynamicGUI && !btwRuntime.open}
  class:px-4={!$DynamicGUI && !btwRuntime.open}
  class:dynamic-sidebar={$DynamicGUI}
  class:hidden
  class:flex={!hidden}
  class:max-w-[calc(100%-8rem)]={$DynamicGUI}
  onanimationend={(event) => {
    if ($sideBarClosing && event.target === event.currentTarget) {
      // Let the browser paint the closing animation's 100% frame before the
      // sidebar is removed from layout. Hiding it in the animationend task can
      // skip that final frame and look like a last-moment snap on macOS.
      requestAnimationFrame(() => {
        requestAnimationFrame(() => sideBarStore.set(false));
      });
    }
  }}
>
  <button
    class="flex w-full justify-end text-textcolor"
    onclick={closePanel}
  >
    <!-- <button class="border-none bg-transparent p-0 text-textcolor"><X /></button> -->
  </button>
  {#if sideBarMode === 0}
    {#if btwRuntime.open}
      <LazyComponent loader={btwPanelLoader} />
    {:else if $selectedCharID < 0}
      <LazyComponent loader={recentSessionsLoader} props={{ reseter }} />
    {:else if selectedCharacterChaId === "§playground"}
      <LazyComponent loader={loadSideChatList} />
    {:else if $ConnectionOpenStore}
      <div class="flex flex-col">
        <h1 class="text-xl">{m.connectionOpen()}</h1>
        <span class="text-textcolor2 mb-4">{m.connectionOpenInfo()}</span>
        <div class="flex">
          <span>ID: </span>
          <span class="text-blue-600">{$RoomIdStore}</span>
        </div>
        <div>
          {#if $ConnectionIsHost}
            <span class="text-emerald-600">{m.connectionHost()}</span>
          {:else}
            <span class="text-gray-500">{m.connectionGuest()}</span>
          {/if}
        </div>
      </div>
    {:else}
      <div
        class="rs-sidebar-mode-tabs w-full h-8 min-h-8 border-l border-b border-r border-selected relative -mt-6 rounded-b-md flex"
        class:mb-6={QuickSettings.open || devTool || $botMakerMode}
      >
        <button
          onclick={openChatTab}
          class="grow border-r border-r-selected rounded-bl-md"
          class:text-textcolor2={$botMakerMode || devTool}
          aria-pressed={!$botMakerMode && !devTool}
        >
          {m.Chat()}
        </button>
        <button
          data-testid="sidebar-character-menu-button"
          onclick={openCharacterTab}
          class="grow rounded-br-md"
          class:text-textcolor2={!$botMakerMode || devTool}
          aria-pressed={$botMakerMode && !devTool}
        >
          {m.character()}
        </button>
        {#if enableDevTools}
          <button
            onclick={() => {
              devTool = true;
            }}
            class="border-l border-l-selected rounded-br-md px-1"
            class:text-textcolor2={!devTool}
            aria-pressed={devTool}
          >
            <WrenchIcon size={18} />
          </button>
        {/if}
      </div>
      {#if QuickSettings.open}
        <LazyComponent loader={quickSettingsLoader} />
      {:else if devTool}
        <LazyComponent loader={devToolLoader} />
      {:else if $botMakerMode}
        <LazyComponent loader={loadCharConfig} />
      {:else}
        <LazyComponent loader={loadSideChatList} />
      {/if}
    {/if}
  {/if}
</div>

<style>
  @keyframes sidebar-transition {
    from {
      transform: translateX(calc(-100% - 5rem));
    }
    to {
      transform: translateX(0);
    }
  }
  @keyframes sidebar-transition-close {
    from {
      transform: translateX(0);
    }
    to {
      transform: translateX(calc(-100% - 5rem));
    }
  }
  @keyframes sidebar-transition-non-dynamic {
    from {
      width: 0rem;
      min-width: 0rem;
    }
    to {
      width: var(--sidebar-size);
      min-width: var(--sidebar-size);
    }
  }
  @keyframes sidebar-transition-close-non-dynamic {
    from {
      width: var(--sidebar-size);
      min-width: var(--sidebar-size);
      right: 0rem;
    }
    to {
      width: 0rem;
      min-width: 0rem;
      right: 3rem;
    }
  }
  .risu-sidebar:not(.dynamic-sidebar) {
    animation-name: sidebar-transition-non-dynamic;
    animation-duration: var(--risu-animation-speed);
  }
  .risu-sidebar-close:not(.dynamic-sidebar) {
    animation-name: sidebar-transition-close-non-dynamic;
    animation-duration: var(--risu-animation-speed);
    animation-fill-mode: forwards;
    position: relative;
  }
  .risu-sidebar.dynamic-sidebar {
    animation-name: sidebar-transition;
    animation-duration: var(--risu-animation-speed);
    will-change: transform;
  }
  .risu-sidebar-close.dynamic-sidebar {
    animation-name: sidebar-transition-close;
    animation-duration: var(--risu-animation-speed);
    animation-fill-mode: forwards;
    position: relative;
    will-change: transform;
  }
</style>
