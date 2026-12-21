<script lang="ts">
  import {
    HomeIcon,
    LayoutGridIcon,
    SearchIcon,
    Settings,
    ShellIcon,
  } from "@lucide/svelte";
  import { onMount, tick } from "svelte";
  import type { WebviewWindow } from "@tauri-apps/api/webviewWindow";
  import PluginDefinedIcon from "../Others/PluginDefinedIcon.svelte";
  import {
    TAURI_SIDEBAR_MENU_ACTION_EVENT,
    TAURI_SIDEBAR_MENU_BLUR_ARM_EVENT,
    TAURI_SIDEBAR_MENU_PAYLOAD_EVENT,
    type TauriSidebarMenuLaunch,
    type TauriSidebarMenuPopupPayload,
    type TauriSidebarMenuAction,
  } from "src/ts/desktop/tauriSidebarMenu";

  let {
    launch,
    payload,
  }: {
    launch: TauriSidebarMenuLaunch;
    payload: TauriSidebarMenuPopupPayload;
  } = $props();

  let currentPayload = $state<TauriSidebarMenuPopupPayload | null>(null);

  let popupStyle = $derived.by(() => {
    const activePayload = currentPayload ?? payload;
    return [
      `--risu-popup-text:${activePayload.theme.textColor}`,
      `--risu-popup-selected:${activePayload.theme.selectedColor}`,
      `--risu-popup-darkbg:${activePayload.theme.darkBg}`,
    ].join(";");
  });

  async function hidePopup(reason: "escape" | "action" | "blur") {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("hide_sidebar_menu_window", {
      popupLabel: launch.popupWindowLabel,
      reason,
    });
  }

  async function activate(action: TauriSidebarMenuAction) {
    const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const current = getCurrentWebviewWindow();
    try {
      await current.emitTo(launch.sourceWindowLabel, TAURI_SIDEBAR_MENU_ACTION_EVENT, {
        action,
      });
    } finally {
      await hidePopup("action");
    }
  }

  interface PopupListenerState {
    disposed: boolean;
    blurArmRequested: boolean;
    blurArmed: boolean;
    focusCloseTimer: ReturnType<typeof setTimeout> | undefined;
    unlistenFocus: (() => void) | undefined;
    unlistenPayload: (() => void) | undefined;
    unlistenBlurArm: (() => void) | undefined;
  }

  /**
   * Clears any pending delayed blur-close timer.
   * 지연된 블러 닫기 타이머가 있으면 취소합니다.
   *
   * @param state - Mutable popup listener state. 변경 가능한 팝업 리스너 상태입니다.
   */
  function clearFocusCloseTimer(state: PopupListenerState): void {
    if (state.focusCloseTimer) clearTimeout(state.focusCloseTimer);
    state.focusCloseTimer = undefined;
  }

  /**
   * Reads the current blur-armed flag without stale control-flow narrowing.
   * 오래된 제어 흐름 좁히기 없이 현재 블러 준비 플래그를 읽습니다.
   *
   * @param state - Mutable popup listener state. 변경 가능한 팝업 리스너 상태입니다.
   * @returns Whether blur closing is currently armed. 블러 닫기가 현재 준비되었는지 여부입니다.
   */
  function isBlurArmed(state: PopupListenerState): boolean {
    return state.blurArmed;
  }

  /**
   * Hides the popup when the window is still blurred and visible.
   * 창이 여전히 포커스를 잃고 표시 중이면 팝업을 숨깁니다.
   *
   * @param current - Current popup webview window. 현재 팝업 웹뷰 창입니다.
   * @param state - Mutable popup listener state. 변경 가능한 팝업 리스너 상태입니다.
   */
  async function closeIfBlurred(current: WebviewWindow, state: PopupListenerState): Promise<void> {
    if (!isBlurArmed(state)) return;
    const [stillFocused, stillVisible] = await Promise.all([
      current.isFocused(),
      current.isVisible(),
    ]);
    if (isBlurArmed(state) && stillVisible && !stillFocused) {
      state.blurArmed = false;
      state.blurArmRequested = false;
      await hidePopup("blur");
    }
  }

  /**
   * Schedules or cancels the delayed close when focus changes.
   * 포커스가 바뀔 때 지연 닫기를 예약하거나 취소합니다.
   *
   * @param current - Current popup webview window. 현재 팝업 웹뷰 창입니다.
   * @param state - Mutable popup listener state. 변경 가능한 팝업 리스너 상태입니다.
   * @param focused - Whether the popup currently has focus. 팝업이 현재 포커스를 가졌는지 여부입니다.
   */
  function handleFocusChanged(
    current: WebviewWindow,
    state: PopupListenerState,
    focused: boolean,
  ): void {
    if (focused) {
      clearFocusCloseTimer(state);
      if (state.blurArmRequested) state.blurArmed = true;
      return;
    }
    if (!state.blurArmed) return;
    clearFocusCloseTimer(state);
    state.focusCloseTimer = setTimeout(() => {
      state.focusCloseTimer = undefined;
      if (!state.blurArmed) return;
      void closeIfBlurred(current, state).catch(() => undefined);
    }, 120);
  }

  /**
   * Arms or disarms blur closing based on the host window signal.
   * 호스트 창 신호에 따라 블러 닫기를 준비하거나 해제합니다.
   *
   * @param current - Current popup webview window. 현재 팝업 웹뷰 창입니다.
   * @param state - Mutable popup listener state. 변경 가능한 팝업 리스너 상태입니다.
   * @param shouldArm - Whether blur closing should be armed. 블러 닫기를 준비해야 하는지 여부입니다.
   */
  function handleBlurArm(
    current: WebviewWindow,
    state: PopupListenerState,
    shouldArm: boolean,
  ): void {
    state.blurArmRequested = shouldArm;
    state.blurArmed = false;
    clearFocusCloseTimer(state);
    if (!shouldArm) return;
    void current
      .isFocused()
      .then((focused) => {
        if (state.blurArmRequested && focused) state.blurArmed = true;
      })
      .catch(() => undefined);
  }

  /**
   * Attaches Tauri popup event listeners and marks the window ready.
   * Tauri 팝업 이벤트 리스너를 연결하고 창을 준비 완료로 표시합니다.
   *
   * @param menuLaunch - Launch metadata for this popup. 이 팝업의 실행 메타데이터입니다.
   * @param state - Mutable popup listener state. 변경 가능한 팝업 리스너 상태입니다.
   * @param setPayload - Callback updating the reactive payload. 반응형 페이로드를 갱신하는 콜백입니다.
   */
  async function attachPopupListeners(
    menuLaunch: TauriSidebarMenuLaunch,
    state: PopupListenerState,
    setPayload: (nextPayload: TauriSidebarMenuPopupPayload) => void,
  ): Promise<void> {
    const [{ getCurrentWebviewWindow }, { invoke }] = await Promise.all([
      import("@tauri-apps/api/webviewWindow"),
      import("@tauri-apps/api/core"),
    ]);
    const current = getCurrentWebviewWindow();
    const stopPayload = await current.listen<TauriSidebarMenuPopupPayload>(
      TAURI_SIDEBAR_MENU_PAYLOAD_EVENT,
      ({ payload: nextPayload }) => setPayload(nextPayload),
    );
    const stopBlurArm = await current.listen<boolean>(
      TAURI_SIDEBAR_MENU_BLUR_ARM_EVENT,
      ({ payload: shouldArm }) => handleBlurArm(current, state, shouldArm),
    );
    const stopFocus = await current.onFocusChanged(({ payload: focused }) => {
      handleFocusChanged(current, state, focused);
    });
    if (state.disposed) {
      stopPayload();
      stopBlurArm();
      stopFocus();
      return;
    }
    state.unlistenPayload = stopPayload;
    state.unlistenBlurArm = stopBlurArm;
    state.unlistenFocus = stopFocus;
    await tick();
    await invoke("mark_sidebar_menu_window_ready", {
      popupLabel: menuLaunch.popupWindowLabel,
    });
  }

  onMount(() => {
    currentPayload = payload;
    const state: PopupListenerState = {
      disposed: false,
      blurArmRequested: false,
      blurArmed: false,
      focusCloseTimer: undefined,
      unlistenFocus: undefined,
      unlistenPayload: undefined,
      unlistenBlurArm: undefined,
    };
    void attachPopupListeners(launch, state, (nextPayload) => {
      currentPayload = nextPayload;
    });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") void hidePopup("escape");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      state.disposed = true;
      state.blurArmRequested = false;
      state.blurArmed = false;
      clearFocusCloseTimer(state);
      state.unlistenPayload?.();
      state.unlistenBlurArm?.();
      state.unlistenFocus?.();
      window.removeEventListener("keydown", onKeyDown);
    };
  });
</script>

<div class="rs-native-sidebar-menu-popup" style={popupStyle}>
  {#each (currentPayload ?? payload).items as item (item.action)}
    <button
      class="rs-native-sidebar-menu-item"
      title={item.name}
      aria-label={item.name}
      onclick={() => void activate(item.action)}
    >
      {#if item.iconType === "builtin"}
        {#if item.icon === "settings"}
          <Settings />
        {:else if item.icon === "home"}
          <HomeIcon />
        {:else if item.icon === "playground"}
          <ShellIcon />
        {:else if item.icon === "search"}
          <SearchIcon />
        {:else if item.icon === "grid"}
          <LayoutGridIcon />
        {/if}
      {:else}
        <PluginDefinedIcon
          ico={{ iconType: item.iconType, icon: item.icon }}
          className="w-5 h-5"
        />
      {/if}
    </button>
  {/each}
</div>
