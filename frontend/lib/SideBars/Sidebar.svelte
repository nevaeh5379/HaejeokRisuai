<script lang="ts">
  import { CharEmotion, pendingCharID } from "../../ts/character/stores.svelte";
  import {
    DynamicGUI,
    botMakerMode,
    selectedCharID,
    settingsOpen,
    sideBarClosing,
    sideBarStore,
    OpenRealmStore,
    PlaygroundStore,
    QuickSettings,
    additionalHamburgerMenu,
    messageSearchOpen,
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
  import type { folder } from "@risuai/protocol/domain/database.ts";
  import BarIcon from "./BarIcon.svelte";
  import SidebarIndicator from "./SidebarIndicator.svelte";
  import {
    ShellIcon,
    Settings,
    ListIcon,
    LayoutGridIcon,
    FolderIcon,
    FolderOpenIcon,
    HomeIcon,
    WrenchIcon,
    User2Icon,
    SearchIcon,
    PanelLeft,
  } from "@lucide/svelte";
  import {
    getCharImage,
    preloadCharacterImage,
  } from "../../ts/character/image";
  import { language } from "../../lang";
  import isEqual from "lodash/isEqual";
  import SidebarAvatar from "./SidebarAvatar.svelte";
  import BaseRoundedButton from "../UI/BaseRoundedButton.svelte";
  import { selectSingleFile } from "src/ts/util/util";
  import {
    getFileSrc,
    getPreparedNativeThumbnailSrc,
    saveAsset,
  } from "src/ts/core/globalApi.svelte";
  import { checkCharOrder } from "src/ts/character/order";
  import { alertInput, alertSelect } from "src/ts/gui/alert";
  import {
    ConnectionIsHost,
    ConnectionOpenStore,
    RoomIdStore,
  } from "src/ts/sync/multiuserState";
  import { sideBarSize } from "src/ts/gui/guisize";
  import LazyComponent from "../Others/LazyComponent.svelte";
  import PluginDefinedIcon from "../Others/PluginDefinedIcon.svelte";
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
  import {
    loadCharConfig,
    loadSideChatList,
    preloadChatSidebarPanel,
  } from "./sidebarPanelLoaders";
  import { btwRuntime } from "src/ts/process/btw/btwRuntime.svelte";
  let sideBarMode = $state(0);
  let editMode = $state(false);
  let menuMode = $state(0);
  let devTool = $state(false);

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
  let characterOrder = $state<(string | folder)[]>([]);
  $effect(() => {
    characterOrder = structuredClone(
      $state.snapshot(settings.characterOrder ?? []),
    );
  });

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

  const recentSessionsLoader = () => import("./RecentSessionsList.svelte");
  const devToolLoader = () => import("./DevTool.svelte");
  const quickSettingsLoader = () => import("../Others/QuickSettingsGUI.svelte");
  const btwPanelLoader = () => import("../ChatScreens/BtwPanel.svelte");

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
    addCharacter({ reseter });
  }

  function reseter() {
    pendingCharID.set(-1);
    menuMode = 0;
    sideBarMode = 0;
    editMode = false;
    settingsOpen.set(false);
    CharEmotion.set({});
  }

  function runSidebarMenuAction(action: TauriSidebarMenuAction) {
    if (action === "settings") {
      const wasOpen = get(settingsOpen);
      reseter();
      settingsOpen.set(!wasOpen);
      return;
    }
    if (action === "home") {
      reseter();
      selectedCharID.set(-1);
      PlaygroundStore.set(0);
      OpenRealmStore.set(false);
      return;
    }
    if (action === "playground") {
      const selected = get(selectedCharID);
      const playground = get(PlaygroundStore);
      reseter();
      if (selected === -1 && playground !== 0) {
        PlaygroundStore.set(0);
        return;
      }
      selectedCharID.set(-1);
      PlaygroundStore.set(1);
      return;
    }
    if (action === "search") {
      reseter();
      messageSearchOpen.set(true);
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
      reseter();
      menu.callback();
    }
  }

  async function toggleHamburgerMenu(event: MouseEvent) {
    const result = await toggleTauriSidebarMenuPopup(
      event.currentTarget as HTMLElement,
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
      const target = event.target as Element | null;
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

  type sortTypeNormal = {
    type: "normal";
    img: string;
    index: number;
    id: string;
    name: string;
  };
  type sortType =
    | sortTypeNormal
    | {
        type: "folder";
        folder: sortTypeNormal[];
        id: string;
        name: string;
        color: string;
        img?: string;
      };
  let charImages: sortType[] = $state([]);
  let IconRounded = $state(false);
  let openFolders: string[] = $state([]);
  let currentDrag: DragItem | null = $state(null);
  const order = $derived(new Order(characterOrder));
  interface Props {
    openGrid?: any;
    hidden?: boolean;
  }

  let { openGrid = () => {}, hidden = false }: Props = $props();

  sideBarClosing.set(false);

  onMount(() => {
    // Warm up the panel chunks while the browser is idle so the first sidebar
    // open on mobile does not pay the network + parse cost mid-animation.
    const warm = () => {
      void preloadChatSidebarPanel();
      void import("./RecentSessionsList.svelte");
    };
    const ric = (globalThis as any).requestIdleCallback;
    if (typeof ric === "function") {
      ric(warm, { timeout: 3000 });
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
    let newCharImages: sortType[] = [];
    const idObject: Record<string, number> = {};
    characterItems.forEach((item, index) => {
      idObject[item.chaId] = index;
    });
    for (const id of characterOrder) {
      if (typeof id === "string") {
        const index = idObject[id] ?? -1;
        if (index !== -1) {
          const cha = characterItems[index];
          if (cha) {
            newCharImages.push({
              img: cha.image ?? "",
              index: index,
              id: id,
              type: "normal",
              name: cha.name,
            });
          }
        }
      } else {
        const folder = id;
        let folderCharImages: sortTypeNormal[] = [];
        for (const id of folder.data) {
          const index = idObject[id] ?? -1;
          if (index !== -1) {
            const cha = characterItems[index];
            if (!cha) continue;
            folderCharImages.push({
              img: cha.image ?? "",
              index: index,
              id: id,
              type: "normal",
              name: cha.name,
            });
          }
        }
        newCharImages.push({
          folder: folderCharImages,
          type: "folder",
          id: folder.id,
          name: folder.name,
          color: folder.color,
          img: folder.imgFile,
        });
      }
    }
    if (!isEqual(charImages, newCharImages)) {
      charImages = newCharImages;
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
        const foundChar = item.folder.find((c) => c.id === characterId);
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

  type DragEv = DragEvent & {
    currentTarget: EventTarget & HTMLDivElement;
  };
  const avatarDragStart = (ind: DragItem, e: DragEv) => {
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

  const avatarDragOver = (e: DragEv) => {
    if (!getCurrentSidebarDrag(e)) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
  };

  const avatarDrop = (ind: DragItem, e: DragEv) => {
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

  const preventAll = (e: DragEvent) => {
    if (!getCurrentSidebarDrag(e)) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    return false;
  };

  let isSidebarOpen = $derived($sideBarStore && !$DynamicGUI);
</script>

{#if settings.menuSideBar}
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
      onclick={() => {
        reseter();
        selectedCharID.set(-1);
        PlaygroundStore.set(0);
        OpenRealmStore.set(false);
      }}
    >
      <HomeIcon />
      <span class="text-xs">{language.home}</span>
    </button>
    <button
      class="flex items-center justify-center py-2 flex-col gap-1 w-full"
      class:text-textcolor2={!$settingsOpen}
      onclick={() => {
        if ($settingsOpen) {
          reseter();
          settingsOpen.set(false);
        } else {
          reseter();
          settingsOpen.set(true);
        }
      }}
    >
      <Settings />
      <span class="text-xs">{language.settings}</span>
    </button>
    <button
      class="flex items-center justify-center py-2 flex-col gap-1 w-full"
      class:text-textcolor2={!($selectedCharID >= 0)}
      onclick={() => {
        reseter();
        openGrid();
      }}
    >
      <User2Icon />
      <span class="text-xs">{language.character}</span>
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
      <span class="text-xs">{language.playground.playground}</span>
    </button>
  </div>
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
            <BarIcon
              onClick={() => {
                if ($settingsOpen) {
                  reseter();
                  settingsOpen.set(false);
                } else {
                  reseter();
                  settingsOpen.set(true);
                }
              }}
              data-testid="settings-button"
            >
              <Settings />
            </BarIcon>
            <div class="rs-sidebar-menu-gap mt-2"></div>
            <BarIcon
              onClick={() => {
                reseter();
                selectedCharID.set(-1);
                PlaygroundStore.set(0);
                OpenRealmStore.set(false);
              }}
            >
              <HomeIcon />
            </BarIcon>
            <div class="rs-sidebar-menu-gap mt-2"></div>
            <BarIcon
              onClick={() => {
                reseter();
                if ($selectedCharID === -1 && $PlaygroundStore !== 0) {
                  PlaygroundStore.set(0);
                  return;
                }
                selectedCharID.set(-1);
                PlaygroundStore.set(1);
              }}
            >
              <ShellIcon />
            </BarIcon>
            <div class="rs-sidebar-menu-gap mt-2"></div>
            <BarIcon
              onClick={() => {
                reseter();
                messageSearchOpen.set(true);
              }}
            >
              <SearchIcon />
            </BarIcon>
            {#each additionalHamburgerMenu as menu}
              <div class="rs-sidebar-menu-gap mt-2"></div>
              <BarIcon
                onClick={() => {
                  reseter();
                  menu.callback();
                }}
              >
                <PluginDefinedIcon ico={menu} />
              </BarIcon>
            {/each}
            <div class="rs-sidebar-menu-gap mt-2"></div>
            <BarIcon
              onClick={() => {
                reseter();
                openGrid();
              }}
            >
              <LayoutGridIcon />
            </BarIcon>
          </div>
        {/if}
      </div>
    {/if}
    <div
      class="rs-sidebar-scroll scrollbar-none flex grow w-full flex-col items-center overflow-x-hidden overflow-y-auto pr-0"
      class:rs-sidebar-scroll-floating-menu={settings.hamburgerButtonBottom}
    >
      <div
        class="h-4 min-h-4 w-14"
        role="listitem"
        ondragover={(e) => {
          if (!getCurrentSidebarDrag(e)) {
            return;
          }
          e.preventDefault();
          e.stopPropagation();
          if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
          e.currentTarget.classList.add("bg-green-500");
        }}
        ondragleave={(e) => {
          e.currentTarget.classList.remove("bg-green-500");
        }}
        ondrop={(e) => {
          const drag = getCurrentSidebarDrag(e);
          if (!drag) {
            return;
          }
          e.preventDefault();
          e.stopPropagation();
          e.currentTarget.classList.remove("bg-green-500");
          try {
            inserter(drag, {});
          } finally {
            clearCurrentDrag();
          }
        }}
        ondragenter={preventAll}
      ></div>
      {#each charImages as char}
        <div
          class="group relative flex items-center px-2 [content-visibility:auto] [contain-intrinsic-size:64px]"
          role="listitem"
          draggable="true"
          ondragstart={(e) => {
            avatarDragStart({ id: char.id }, e);
          }}
          ondragend={clearCurrentDrag}
          ondragover={avatarDragOver}
          ondrop={(e) => {
            avatarDrop({ id: char.id }, e);
          }}
          ondragenter={preventAll}
        >
          <SidebarIndicator
            isActive={char.type === "normal" &&
              ($pendingCharID === char.index ||
                ($pendingCharID < 0 && $selectedCharID === char.index)) &&
              sideBarMode !== 1}
          />
          <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
          <div
            role="button"
            tabindex="0"
            onpointerenter={() => void preloadChatSidebarPanel()}
            onfocus={() => void preloadChatSidebarPanel()}
            onclick={() => {
              if (char.type === "normal") {
                void changeCharacter(char.index);
              }
            }}
            onkeydown={(e) => {
              if (e.key === "Enter") {
                if (char.type === "normal") {
                  void changeCharacter(char.index);
                }
              }
            }}
          >
            {#if char.type === "normal"}
              <SidebarAvatar
                src={char.img ? () => sidebarThumbnail(char.img) : "/none.webp"}
                size="56"
                rounded={IconRounded}
                name={char.name}
                chaId={char.id}
              />
            {:else if char.type === "folder"}
              {#key char.color}
                {#key char.name}
                  <SidebarAvatar
                    src="slot"
                    size="56"
                    rounded={IconRounded}
                    bordered
                    name={char.name}
                    color={char.color}
                    backgroundimg={char.img
                      ? () => sidebarThumbnail(char.img)
                      : ""}
                    oncontextmenu={async (e) => {
                      e.preventDefault();
                      const folderId = char.id;
                      const folderName = char.name;
                      const sel = parseInt(
                        await alertSelect([
                          language.renameFolder,
                          language.changeFolderColor,
                          language.changeFolderImage,
                          language.cancel,
                        ]),
                      );
                      if (sel === 0) {
                        const v = await alertInput(
                          language.changeFolderName,
                          [],
                          folderName,
                        );
                        const folder = order.findFolder(folderId);
                        if (v && folder) {
                          folder.name = v;
                          void persistCharacterOrder();
                        }
                      } else if (sel === 1) {
                        const colors = [
                          "red",
                          "green",
                          "blue",
                          "yellow",
                          "indigo",
                          "purple",
                          "pink",
                          "default",
                        ];
                        const sel = parseInt(await alertSelect(colors));
                        const folder = order.findFolder(folderId);
                        if (folder && colors[sel]) {
                          folder.color = colors[sel].toLocaleLowerCase();
                          void persistCharacterOrder();
                        }
                      } else if (sel === 2) {
                        const sel = parseInt(
                          await alertSelect([
                            "Reset to Default Image",
                            "Select Image File",
                          ]),
                        );
                        if (sel === 0) {
                          const folder = order.findFolder(folderId);
                          if (folder) {
                            folder.imgFile = undefined;
                            folder.img = "";
                            void persistCharacterOrder();
                          }
                        } else if (sel === 1) {
                          const folderImage = await selectSingleFile([
                            "png",
                            "jpg",
                            "webp",
                          ]);
                          if (!folderImage) {
                            return;
                          }
                          const folderImageData = await saveAsset(
                            folderImage.data,
                          );
                          const folderImageSrc =
                            await getFileSrc(folderImageData);
                          const folder = order.findFolder(folderId);
                          if (folder) {
                            folder.imgFile = folderImageData;
                            folder.img = folderImageSrc;
                            void persistCharacterOrder();
                          }
                        }
                      }
                    }}
                    onClick={() => {
                      if (char.type !== "folder") {
                        return;
                      }
                      if (openFolders.includes(char.id)) {
                        openFolders.splice(openFolders.indexOf(char.id), 1);
                      } else {
                        openFolders.push(char.id);
                      }
                      openFolders = openFolders;
                    }}
                  >
                    {#if settings.showFolderName}
                      <div
                        class="h-full w-full flex justify-center items-center"
                      >
                        <span class="hyphens-auto truncate font-bold">
                          {char.name}
                        </span>
                      </div>
                    {:else if openFolders.includes(char.id)}
                      <FolderOpenIcon />
                    {:else}
                      <FolderIcon />
                    {/if}
                  </SidebarAvatar>
                {/key}
              {/key}
            {/if}
          </div>
        </div>
        {#if char.type === "folder" && openFolders.includes(char.id)}
          {#key char.color}
            <div
              class="p-1 flex flex-col items-center py-1 mt-1 rounded-lg relative"
            >
              <div
                class="absolute top-0 left-1 border border-selected w-full h-full rounded-lg z-0 {char.color ===
                'red'
                  ? 'bg-red-700/20'
                  : char.color === 'yellow'
                    ? 'bg-yellow-700/20'
                    : char.color === 'green'
                      ? 'bg-green-700/20'
                      : char.color === 'blue'
                        ? 'bg-blue-700/20'
                        : char.color === 'indigo'
                          ? 'bg-indigo-700/20'
                          : char.color === 'purple'
                            ? 'bg-purple-700/20'
                            : char.color === 'pink'
                              ? 'bg-pink-700/20'
                              : 'bg-darkbg/20'}"
              ></div>
              <div
                class="h-4 min-h-4 w-14 relative z-10"
                role="listitem"
                ondragover={(e) => {
                  if (!getCurrentSidebarDrag(e)) {
                    return;
                  }
                  e.preventDefault();
                  e.stopPropagation();
                  if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
                  e.currentTarget.classList.add("bg-green-500");
                }}
                ondragleave={(e) => {
                  e.currentTarget.classList.remove("bg-green-500");
                }}
                ondrop={(e) => {
                  const drag = getCurrentSidebarDrag(e);
                  if (!drag) {
                    return;
                  }
                  e.preventDefault();
                  e.stopPropagation();
                  e.currentTarget.classList.remove("bg-green-500");
                  try {
                    if (char.type === "folder") {
                      inserter(drag, { folder: char.id });
                    }
                  } finally {
                    clearCurrentDrag();
                  }
                }}
                ondragenter={preventAll}
              ></div>
              {#each char.folder as char2}
                <div
                  class="group relative flex items-center px-2 z-10"
                  role="listitem"
                  draggable="true"
                  ondragstart={(e) => {
                    if (char.type === "folder") {
                      avatarDragStart({ id: char2.id, folder: char.id }, e);
                    }
                  }}
                  ondragend={clearCurrentDrag}
                  ondragover={avatarDragOver}
                  ondrop={(e) => {
                    if (char.type === "folder") {
                      avatarDrop({ id: char2.id, folder: char.id }, e);
                    }
                  }}
                  ondragenter={preventAll}
                >
                  <SidebarIndicator
                    isActive={($pendingCharID === char2.index ||
                      ($pendingCharID < 0 &&
                        $selectedCharID === char2.index)) &&
                      sideBarMode !== 1}
                  />
                  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
                  <div
                    role="button"
                    tabindex="0"
                    onpointerenter={() => void preloadChatSidebarPanel()}
                    onfocus={() => void preloadChatSidebarPanel()}
                    onclick={() => {
                      if (char2.type === "normal") {
                        void changeCharacter(char2.index);
                      }
                    }}
                    onkeydown={(e) => {
                      if (e.key === "Enter") {
                        if (char2.type === "normal") {
                          void changeCharacter(char2.index);
                        }
                      }
                    }}
                  >
                    <SidebarAvatar
                      src={char2.img
                        ? () => sidebarThumbnail(char2.img)
                        : "/none.webp"}
                      size="56"
                      rounded={IconRounded}
                      name={char2.name}
                      chaId={char2.id}
                    />
                  </div>
                </div>
                <div
                  class="h-4 min-h-4 w-14 relative z-20"
                  role="listitem"
                  ondragover={(e) => {
                    if (!getCurrentSidebarDrag(e)) {
                      return;
                    }
                    e.preventDefault();
                    e.stopPropagation();
                    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
                    e.currentTarget.classList.add("bg-green-500");
                  }}
                  ondragleave={(e) => {
                    e.currentTarget.classList.remove("bg-green-500");
                  }}
                  ondrop={(e) => {
                    const drag = getCurrentSidebarDrag(e);
                    if (!drag) {
                      return;
                    }
                    e.preventDefault();
                    e.stopPropagation();
                    e.currentTarget.classList.remove("bg-green-500");
                    try {
                      if (char.type === "folder") {
                        inserter(drag, {
                          id: char2.id,
                          after: true,
                          folder: char.id,
                        });
                      }
                    } finally {
                      clearCurrentDrag();
                    }
                  }}
                  ondragenter={preventAll}
                ></div>
              {/each}
            </div>
          {/key}
        {/if}
        <div
          class="h-4 min-h-4 w-14"
          role="listitem"
          ondragover={(e) => {
            if (!getCurrentSidebarDrag(e)) {
              return;
            }
            e.preventDefault();
            e.stopPropagation();
            if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
            e.currentTarget.classList.add("bg-green-500");
          }}
          ondragleave={(e) => {
            e.currentTarget.classList.remove("bg-green-500");
          }}
          ondrop={(e) => {
            const drag = getCurrentSidebarDrag(e);
            if (!drag) {
              return;
            }
            e.preventDefault();
            e.stopPropagation();
            e.currentTarget.classList.remove("bg-green-500");
            try {
              inserter(drag, { id: char.id, after: true });
            } finally {
              clearCurrentDrag();
            }
          }}
          ondragenter={preventAll}
        ></div>
      {/each}
      <div class="flex flex-col items-center gap-2 px-2">
        <BaseRoundedButton
          data-testid="char-create-button"
          onClick={async () => {
            void addNewCharacter();
          }}
        >
          <svg viewBox="0 0 24 24" width="1.2em" height="1.2em">
            <path
              fill="none"
              stroke="currentColor"
              stroke-linecap="round"
              stroke-linejoin="round"
              stroke-width="2"
              d="M12 6v6m0 0v6m0-6h6m-6 0H6"
            />
          </svg>
        </BaseRoundedButton>
      </div>
    </div>
    {#if settings.hamburgerButtonBottom}
      <div
        class="rs-sidebar-menu-anchor border-t border-t-selected w-full relative text-white"
      >
        {#if menuMode === 1}
          <div
            use:sidebarMenuCutout
            class="rs-sidebar-menu-popover absolute bottom-full w-20 min-w-20 flex border-t-selected border-t bg-bgcolor flex-col items-center pt-2 rounded-t-md z-20 pb-2"
          >
            <BarIcon
              onClick={() => {
                if ($settingsOpen) {
                  reseter();
                  settingsOpen.set(false);
                } else {
                  reseter();
                  settingsOpen.set(true);
                }
              }}
            >
              <Settings />
            </BarIcon>
            <div class="rs-sidebar-menu-gap mt-2"></div>
            <BarIcon
              onClick={() => {
                reseter();
                selectedCharID.set(-1);
                PlaygroundStore.set(0);
                OpenRealmStore.set(false);
              }}
            >
              <HomeIcon />
            </BarIcon>
            <div class="rs-sidebar-menu-gap mt-2"></div>
            <BarIcon
              onClick={() => {
                reseter();
                if ($selectedCharID === -1 && $PlaygroundStore !== 0) {
                  PlaygroundStore.set(0);
                  return;
                }
                selectedCharID.set(-1);
                PlaygroundStore.set(1);
              }}
            >
              <ShellIcon />
            </BarIcon>
            <div class="rs-sidebar-menu-gap mt-2"></div>
            <BarIcon
              onClick={() => {
                reseter();
                messageSearchOpen.set(true);
              }}
            >
              <SearchIcon />
            </BarIcon>
            {#each additionalHamburgerMenu as menu}
              <div class="rs-sidebar-menu-gap mt-2"></div>
              <BarIcon
                onClick={() => {
                  reseter();
                  menu.callback();
                }}
              >
                <PluginDefinedIcon ico={menu} />
              </BarIcon>
            {/each}
            <div class="rs-sidebar-menu-gap mt-2"></div>
            <BarIcon
              onClick={() => {
                reseter();
                openGrid();
              }}
            >
              <LayoutGridIcon />
            </BarIcon>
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
    onclick={async () => {
      if ($sideBarClosing) {
        return;
      }
      $sideBarClosing = true;
    }}
  >
    <!-- <button class="border-none bg-transparent p-0 text-textcolor"><X /></button> -->
  </button>
  {#if sideBarMode === 0}
    {#if btwRuntime.open}
      <LazyComponent loader={btwPanelLoader} />
    {:else if $selectedCharID < 0}
      <LazyComponent loader={recentSessionsLoader} props={{ reseter }} />
    {:else if characterItems[$selectedCharID]?.chaId === "§playground"}
      <LazyComponent loader={loadSideChatList} />
    {:else if $ConnectionOpenStore}
      <div class="flex flex-col">
        <h1 class="text-xl">{language.connectionOpen}</h1>
        <span class="text-textcolor2 mb-4">{language.connectionOpenInfo}</span>
        <div class="flex">
          <span>ID: </span>
          <span class="text-blue-600">{$RoomIdStore}</span>
        </div>
        <div>
          {#if $ConnectionIsHost}
            <span class="text-emerald-600">{language.connectionHost}</span>
          {:else}
            <span class="text-gray-500">{language.connectionGuest}</span>
          {/if}
        </div>
      </div>
    {:else}
      <div
        class="rs-sidebar-mode-tabs w-full h-8 min-h-8 border-l border-b border-r border-selected relative -mt-6 rounded-b-md flex"
        class:mb-6={QuickSettings.open || devTool || $botMakerMode}
      >
        <button
          onclick={() => {
            void loadSideChatList();
            devTool = false;
            botMakerMode.set(false);
          }}
          class="grow border-r border-r-selected rounded-bl-md"
          class:text-textcolor2={$botMakerMode || devTool}
          aria-pressed={!$botMakerMode && !devTool}
        >
          {language.Chat}
        </button>
        <button
          data-testid="sidebar-character-menu-button"
          onclick={() => {
            void loadCharConfig();
            devTool = false;
            botMakerMode.set(true);
          }}
          class="grow rounded-br-md"
          class:text-textcolor2={!$botMakerMode || devTool}
          aria-pressed={$botMakerMode && !devTool}
        >
          {language.character}
        </button>
        {#if settings.enableDevTools}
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
    /* translateX keeps the panel on the GPU compositor so the hundreds of
       child nodes inside the sidebar are not re-laid-out every frame. */
    will-change: transform;
  }
  .risu-sidebar-close.dynamic-sidebar {
    animation-name: sidebar-transition-close;
    animation-duration: var(--risu-animation-speed);
    animation-fill-mode: forwards;
    position: relative;
    will-change: transform;
  }

  .risu-sub-sidebar:not(.dynamic-sidebar) {
    animation-name: sub-sidebar-transition-width;
    animation-duration: var(--risu-animation-speed);
  }
  .risu-sub-sidebar-close:not(.dynamic-sidebar) {
    animation-name: sub-sidebar-transition-close-width;
    animation-duration: var(--risu-animation-speed);
    animation-fill-mode: forwards;
    position: relative;
  }
  .risu-sub-sidebar.dynamic-sidebar {
    animation-name: sub-sidebar-transition;
    animation-duration: var(--risu-animation-speed);
    will-change: transform;
  }
  .risu-sub-sidebar-close.dynamic-sidebar {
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
