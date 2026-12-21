<script lang="ts">
  import { HomeIcon, Settings, ShellIcon, User2Icon } from "@lucide/svelte";
  import {
    DynamicGUI,
    OpenRealmStore,
    PlaygroundStore,
    selectedCharID,
    settingsOpen,
    sideBarClosing,
  } from "../../ts/core/stores.svelte";
  import { isTauriMacOS, isTauriWindows } from "../../ts/core/platform";
  import { windowDragRegion } from "../../ts/desktop/nativeWindowChrome";
  import * as m from "src/paraglide/messages";

  interface Props {
    hidden: boolean;
    editMode: boolean;
    reseter: () => void;
    onOpenGrid: () => void;
  }

  let { hidden, editMode, reseter, onOpenGrid }: Props = $props();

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
 * Toggles the settings panel while resetting sidebar state.
 * 사이드바 상태를 초기화하며 설정 패널을 전환합니다.
 */
  function toggleSettings(): void {
    const next = !$settingsOpen;
    reseter();
    settingsOpen.set(next);
  }
</script>

<div
  class="h-full w-20 min-w-20 flex-col items-center bg-bgcolor text-textcolor shadow-lg relative rs-sidebar rs-sidebar-titlebar-inset"
  class:editMode
  class:dynamic-sidebar={$DynamicGUI}
  class:risu-sub-sidebar={!$sideBarClosing}
  class:risu-sub-sidebar-close={$sideBarClosing}
  class:hidden
  class:flex={!hidden}
>
  {#if isTauriMacOS || isTauriWindows}
    <div
      class="absolute top-0 left-0 right-1 h-8 z-20"
      use:windowDragRegion
      aria-hidden="true"
    ></div>
  {/if}
  <button
    class="flex items-center justify-center py-2 flex-col gap-1 w-full mt-4"
    class:text-textcolor2={!(
      $selectedCharID < 0 &&
      $PlaygroundStore === 0 &&
      !$settingsOpen
    )}
    onclick={goHome}
  >
    <HomeIcon />
    <span class="text-xs">{m.home()}</span>
  </button>
  <button
    class="flex items-center justify-center py-2 flex-col gap-1 w-full"
    class:text-textcolor2={!$settingsOpen}
    onclick={toggleSettings}
  >
    <Settings />
    <span class="text-xs">{m.settings()}</span>
  </button>
  <button
    class="flex items-center justify-center py-2 flex-col gap-1 w-full"
    class:text-textcolor2={!($selectedCharID >= 0)}
    onclick={() => {
      reseter();
      onOpenGrid();
    }}
  >
    <User2Icon />
    <span class="text-xs">{m.character()}</span>
  </button>
  <button
    class="flex items-center justify-center py-2 flex-col gap-1 w-full"
    class:text-textcolor2={!($selectedCharID < 0 && $PlaygroundStore !== 0)}
    onclick={() => {
      reseter();
      selectedCharID.set(-1);
      PlaygroundStore.set(1);
    }}
  >
    <ShellIcon />
    <span class="text-xs">{m.playground_playground()}</span>
  </button>
</div>
