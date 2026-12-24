<script lang="ts">
  import { tick } from "svelte";
  import { v4 } from "uuid";
  import type Sortable from "sortablejs";
  import { PlusIcon } from "@lucide/svelte";

import type { ChatFolder } from "@risuai/protocol/domain/database.ts";
import type { SqlChatListItem } from "@risuai/storage-core/sqlStorage";
  import { selectedCharID } from "src/ts/core/stores.svelte";
  import { activeSelection, selectChat } from "src/ts/storage/sql/activeSelection.svelte";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import { batchStorageNotifications } from "src/ts/storage/sql/storageEvents.svelte";
  import {
    collectSortedChats,
    computeMinimalMoves,
    persistChatNameChanges,
    measureVerticalSize,
    persistFolderNameChanges,
    readSideChatCharacterInfo,
    updateActiveChat,
    updateActiveGroup,
    loadActivePersona,
  } from "./sideChatListHelpers";
  import SideChatFolder from "./SideChatFolder.svelte";
  import SideChatItem from "./SideChatItem.svelte";
  import SideChatToolbar from "./SideChatToolbar.svelte";

  import { persistNewChatMessages } from "src/ts/storage/sql/messagePersistence";

  import CheckInput from "../UI/GUI/CheckInput.svelte";
  import Button from "../UI/GUI/Button.svelte";

  import {
    alertChatOptions,
    alertConfirm,
    alertError,
    alertNormal,
    alertSelect,
  } from "src/ts/gui/alert";
  import * as m from "src/paraglide/messages";
  import Toggles from "./Toggles.svelte";
  import { releaseInactiveChatMessages } from "src/ts/storage/sql/chatMemoryControl";
  import { getProtectedChatIds } from "src/ts/memory/chatWorkingSet";
  import { pruneChatTargets } from "src/ts/chat/chatTabs.svelte";
  import { duplicateChat } from "src/ts/process/chat/io";

  let editMode = $state(false);

  const characterQuery = createSqlQuery({
    domains: ["character"],
    query: async () => {
      const chaId = activeSelection.chaId;
      if (!chaId) return null;
      const sql = await getSqlStorage();
      return readSideChatCharacterInfo(sql, chaId);
    },
  });
  const chatsQuery = createSqlQuery({
    domains: ["chat"],
    query: async () => {
      const chaId = activeSelection.chaId;
      if (!chaId) return [];
      const sql = await getSqlStorage();
      const total = await sql.chat.count(chaId);
      if (total === 0) return [];
      return sql.chat.list(chaId, { offset: 0, limit: total });
    },
  });
  const chatFoldersQuery = createSqlQuery({
    domains: ["chat", "character"],
    query: async (): Promise<ChatFolder[]> => {
      const chaId = activeSelection.chaId;
      if (!chaId) return [];
      const sql = await getSqlStorage();
      return sql.chat.folder.list(chaId);
    },
  });
  const activeChatQuery = createSqlQuery({
    domains: ["chat"],
    query: async () => {
      const chatId = activeSelection.chatId;
      if (!chatId) return null;
      const sql = await getSqlStorage();
      return sql.chat.read(chatId, "id", "bindedPersona");
    },
  });
  const activePersonaQuery = createSqlQuery({
    domains: ["persona"],
    query: () => loadActivePersona(),
  });

  type EditableChatFolder = ChatFolder & { name: string };
  let chats = $state<SqlChatListItem[]>([]);
  let chatFolders = $state<EditableChatFolder[]>([]);
  let validFolderIds = $derived(new Set(chatFolders.map((folder) => folder.id)));
  let activeChatIndex = $derived(chats.findIndex((chat) => chat.id === activeSelection.chatId));

    let groupChar = $derived(characterQuery.data ?? null);

  let chatsStb: Sortable[] = [];
  let folderStb: Sortable | null = null;

  let folderEles: HTMLDivElement | undefined = $state();
  let listEle: HTMLDivElement | undefined = $state();
  let parentContainerEl: HTMLDivElement | undefined = $state();
  let bottomContainerEl: HTMLDivElement | undefined = $state();
  let separatorEl: HTMLDivElement | undefined = $state();
  let sorted = $state(0);
  let sortableLoadId = 0;
  let isResizing = $state(false);

  const MIN_CHAT_LIST_HEIGHT = 80;
  const MIN_BOTTOM_HEIGHT = 80;
  const STORAGE_KEY = "risu_sidechat_bottom_height";
  const FOLDER_COLORS = [
    "red",
    "green",
    "blue",
    "yellow",
    "indigo",
    "purple",
    "pink",
    "default",
  ] as const;

  let bottomHeight = $state(
    typeof localStorage !== "undefined"
      ? Math.max(
          MIN_BOTTOM_HEIGHT,
          parseInt(localStorage.getItem(STORAGE_KEY) || "220", 10) || 220,
        )
      : 220,
  );

  function getTopReservedHeight(): number {
    if (!parentContainerEl) return 150;
    const firstChild = parentContainerEl.firstElementChild;
    const btn = firstChild instanceof HTMLElement ? firstChild : null;
    const btnHeight = btn ? measureVerticalSize(btn) : 42;
    const sep =
      separatorEl ??
      parentContainerEl.querySelector<HTMLElement>('[role="separator"]');
    const sepHeight = sep ? measureVerticalSize(sep) : 20;
    const listMarginTop = 8;
    return btnHeight + listMarginTop + MIN_CHAT_LIST_HEIGHT + sepHeight;
  }

  function getMaxBottomHeight(containerHeight: number): number {
    return Math.max(
      MIN_BOTTOM_HEIGHT,
      containerHeight - getTopReservedHeight(),
    );
  }

  $effect(() => {
    const parent = parentContainerEl;
    if (!parent) return;
    const clampHeight = () => {
      const containerHeight = parent.clientHeight;
      if (containerHeight <= 0) return;
      const maxHeight = getMaxBottomHeight(containerHeight);
      if (bottomHeight > maxHeight) {
        bottomHeight = maxHeight;
      }
    };
    clampHeight();
    const ro = new ResizeObserver(clampHeight);
    ro.observe(parent);
    return () => ro.disconnect();
  });

  function startResize(event: PointerEvent) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    isResizing = true;

    const startY = event.clientY;
    const startHeight = bottomHeight;

    const currentTarget = event.currentTarget;
    if (!(currentTarget instanceof HTMLElement)) return;
    const target = currentTarget;
    try {
      target.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture may be unavailable for synthetic events.
    }

    function onPointerMove(e: PointerEvent) {
      const deltaY = startY - e.clientY;
      const containerHeight = parentContainerEl
        ? parentContainerEl.clientHeight
        : window.innerHeight;
      const maxHeight = getMaxBottomHeight(containerHeight);
      bottomHeight = Math.min(
        Math.max(startHeight + deltaY, MIN_BOTTOM_HEIGHT),
        maxHeight,
      );
    }

    function onPointerUp(e: PointerEvent) {
      isResizing = false;
      target.removeEventListener("pointermove", onPointerMove);
      target.removeEventListener("pointerup", onPointerUp);
      target.removeEventListener("pointercancel", onPointerUp);
      try {
        target.releasePointerCapture(e.pointerId);
      } catch {
        // Pointer capture may already have been released.
      }
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(STORAGE_KEY, bottomHeight.toString());
      } else {
        console.error("localStorage is undefined!!!");
      }
    }

    target.addEventListener("pointermove", onPointerMove);
    target.addEventListener("pointerup", onPointerUp);
    target.addEventListener("pointercancel", onPointerUp);
  }

  const changeChatTo = (index: number) => {
    const target = chats.at(index);
    if (!target) return;
    selectChat(target.id);
    releaseInactiveChatMessages(() =>
      getProtectedChatIds([target.id]),
    );
  };

  /**
   * Selects a side chat without forcing a global display reload.
   * 전역 디스플레이 리로드를 강제하지 않고 사이드 채팅을 선택함.
   */
  const selectSideChat = (index: number) => {
    changeChatTo(index);
  };

    // Chat name edits bind to local summaries; persist changed names
    // with a debounce so typing coalesces into one SQL write per chat.
    let lastChatNamesJson = "[]";
    let lastHydratedChatsData: SqlChatListItem[] | null = null;
    let lastChatsChaId: string | null = null;
    $effect(() => {
        const chaId = activeSelection.chaId;
        const data = chatsQuery.data;
        if (!chaId || !data) {
            if (lastChatsChaId !== null) chats = [];
            lastChatsChaId = null;
            lastHydratedChatsData = null;
            lastChatNamesJson = "[]";
            return;
        }
        if (lastChatsChaId !== chaId) {
            lastChatsChaId = chaId;
            lastHydratedChatsData = null;
            lastChatNamesJson = "[]";
            chats = [];
        }
        if (data === lastHydratedChatsData) return;
        lastHydratedChatsData = data;
        chats = structuredClone($state.snapshot(data));
        lastChatNamesJson = JSON.stringify(chats.map((c) => [c.id, c.name]));
    });
    $effect(() => {
        const chaId = activeSelection.chaId;
        if (!chaId) return;
        const json = JSON.stringify(chats.map((c) => [c.id, c.name]));
        if (json === lastChatNamesJson) return;
        const prevJson = lastChatNamesJson;
        lastChatNamesJson = json;
        if (!prevJson) return;
        const timer = setTimeout(() => {
            void persistChatNameChanges(json, prevJson).catch(() => {
                // Persistence errors are non-fatal for sidebar name edits.
            });
        }, 500);
        return () => clearTimeout(timer);
    });

    // Folder name edits bind to local summaries; persist changed names
    // with a debounce so typing coalesces into one SQL write per folder.
    let lastFolderNamesJson = "[]";
    let lastHydratedFoldersData: ChatFolder[] | null = null;
    let lastFoldersChaId: string | null = null;
    $effect(() => {
        const chaId = activeSelection.chaId;
        const data = chatFoldersQuery.data;
        if (!chaId || !data) {
            if (lastFoldersChaId !== null) chatFolders = [];
            lastFoldersChaId = null;
            lastHydratedFoldersData = null;
            lastFolderNamesJson = "[]";
            return;
        }
        if (lastFoldersChaId !== chaId) {
            lastFoldersChaId = chaId;
            lastHydratedFoldersData = null;
            lastFolderNamesJson = "[]";
            chatFolders = [];
        }
        if (data === lastHydratedFoldersData) return;
        lastHydratedFoldersData = data;
        chatFolders = structuredClone($state.snapshot(data)).map((f) => ({
            ...f,
            name: f.name ?? "",
        }));
        lastFolderNamesJson = JSON.stringify(
            chatFolders.map((f) => [f.id, f.name]),
        );
    });
    $effect(() => {
        const chaId = activeSelection.chaId;
        if (!chaId) return;
        const json = JSON.stringify(
            chatFolders.map((f) => [f.id, f.name]),
        );
        if (json === lastFolderNamesJson) return;
        const prevJson = lastFolderNamesJson;
        lastFolderNamesJson = json;
        if (!prevJson) return;
        const timer = setTimeout(() => {
            void persistFolderNameChanges(chaId, json, prevJson).catch(() => {
                // Persistence errors are non-fatal for sidebar folder edits.
            });
        }, 500);
        return () => clearTimeout(timer);
    });

  const sortableOptions = {
    delay: 300,
    delayOnTouchOnly: true,
    filter: ".no-sort",
    onMove: (event: { related: HTMLElement }) => {
      return !event.related.classList.contains("no-sort");
    },
  } as const;

  const destroySortable = () => {
    if (folderStb) {
      try {
        folderStb.destroy();
      } catch {
        // Ignore stale Sortable instances.
      }
      folderStb = null;
    }
    for (const sortable of chatsStb) {
      try {
        sortable.destroy();
      } catch {
        // Ignore stale Sortable instances.
      }
    }
    chatsStb = [];
  };

  /**
   * Reads the post-drag DOM order of chats across folders and root, updates local
   * state optimistically, and persists folder assignment and position changes to SQL.
   * 드래그 이후 폴더와 루트에 걸친 채팅의 DOM 순서를 읽어 로컬 상태를 먼저 반영하고,
   * 폴더 지정과 위치 변경을 SQL에 영구 저장함.
   *
   * @param folders - Folder container elements in DOM order. DOM 순서의 폴더 컨테이너 요소.
   * @param assignFolderId - Whether to update each chat's `folderId` from its container. 컨테이너에 따라 각 채팅의 `folderId` 갱신 여부.
   * @returns Promise resolving after SQL persistence finishes. SQL 저장 완료 후 resolve되는 프로미스.
   */
  const syncSortedChats = async (
    folders: Iterable<Element>,
    assignFolderId: boolean,
  ): Promise<void> => {
    if (!listEle) return;
    const prevChats = chats;
    const prevIds = prevChats.map((c) => c.id);
    const { newChats, folderUpdates } = collectSortedChats({
      prevChats,
      folders,
      rootList: listEle,
      chatFolders,
      assignFolderId,
    });

    chats = newChats;
    lastChatNamesJson = JSON.stringify(chats.map((c) => [c.id, c.name]));

    const moves = computeMinimalMoves(
      prevIds,
      newChats.map((c) => c.id),
    );
    if (folderUpdates.length === 0 && moves.length === 0) return;

    const sql = await getSqlStorage();
    await batchStorageNotifications(async () => {
      for (const update of folderUpdates) {
        await sql.chat.update(update.id, { folderId: update.folderId });
      }
      for (const move of moves) {
        await sql.chat.move(move.id, move.position);
      }
    });
  };

  /**
   * Lazily initializes SortableJS instances for folders and chat lists while `editMode` is active.
   * `editMode`가 활성화된 동안 폴더와 채팅 목록의 SortableJS 인스턴스를 지연 초기화함.
   */
  const isSortableContextActive = (loadId: number): boolean =>
    editMode && loadId === sortableLoadId && !!listEle && !!folderEles;

  /**
   * Persists chat ordering after a chat drag ends.
   * 채팅 드래그가 끝난 후 채팅 순서를 저장함.
   */
  const handleChatSortEnd = async (stb: Sortable): Promise<void> => {
    if (!listEle) return;
    const folderNodes = Array.from(
      listEle.querySelectorAll("[data-risu-chat-folder-idx]"),
    );
    await syncSortedChats(folderNodes, true);
    try {
      stb.destroy();
    } catch {
      // The Sortable instance may already be destroyed.
    }
    sorted += 1;
  };

  /**
   * Persists folder ordering after a folder drag ends.
   * 폴더 드래그가 끝난 후 폴더 순서를 저장함.
   */
  const handleFolderSortEnd = async (
    event: Sortable.SortableEvent,
  ): Promise<void> => {
    const chaId = activeSelection.chaId;
    if (!chaId) return;
    const folderNodes = Array.from(event.to.children);
    const prevFolderIds = chatFolders.map((f) => f.id);
    const newFolders: EditableChatFolder[] = folderNodes.flatMap((folderEl) => {
      const folderIdx = parseInt(
        folderEl.getAttribute("data-risu-chat-folder-idx") ?? "-1",
        10,
      );
      const folder = chatFolders.at(folderIdx);
      return folder ? [folder] : [];
    });

    const folderMoves = computeMinimalMoves(
      prevFolderIds,
      newFolders.map((f) => f.id),
    );

    await batchStorageNotifications(async () => {
      await syncSortedChats(folderNodes, false);
      chatFolders = newFolders;
      lastFolderNamesJson = JSON.stringify(
        chatFolders.map((f) => [f.id, f.name]),
      );
      if (folderMoves.length > 0) {
        const sql = await getSqlStorage();
        for (const move of folderMoves) {
          await sql.chat.folder.move(chaId, move.id, move.position);
        }
      }
    });

    try {
      folderStb?.destroy();
    } catch {
      // The Sortable instance may already be destroyed.
    }
    sorted += 1;
  };

  const createStb = async () => {
    const loadId = ++sortableLoadId;
    destroySortable();
    if (!editMode) return;

    await tick();
    const { default: Sortable } = await import("sortablejs");
    if (!isSortableContextActive(loadId)) return;

    const list = listEle;
    const folders = folderEles;
    if (!list || !folders) return;

    for (const chatContainer of list.querySelectorAll<HTMLElement>(".risu-chat")) {
      const stb = new Sortable(chatContainer, {
        group: "chats",
        onEnd: () => {
          void handleChatSortEnd(stb);
        },
        ...sortableOptions,
      });
      chatsStb.push(stb);
    }

    folderStb = Sortable.create(folders, {
      group: "folders",
      onEnd: (event: Sortable.SortableEvent) => {
        void handleFolderSortEnd(event);
      },
      ...sortableOptions,
    });
  };

  /**
   * Declares reactive dependencies for sortable initialization.
   * 정렬 가능 초기화의 반응형 의존성을 선언함.
   */
  const observeSortableInputs = (active: boolean, order: number, count: number): void => {
    void active;
    void order;
    void count;
  };

  $effect(() => {
    observeSortableInputs(editMode, sorted, chatFolders.length);
    void createStb();
    return () => {
      sortableLoadId += 1;
      destroySortable();
    };
  });

  const handleCreateFolder = async () => {
    const chaId = activeSelection.chaId;
    if (!chaId) return;
    const sql = await getSqlStorage();
    const created = await sql.chat.folder.create(
      chaId,
      `New Folder ${chatFolders.length + 1}`,
      0,
    );
    chatFolders = [{ ...created, name: created.name ?? "" }, ...chatFolders];
    lastFolderNamesJson = JSON.stringify(
      chatFolders.map((f) => [f.id, f.name]),
    );
    chatFoldersQuery.refresh();
  };

  const handleToggleFoldFolder = async (
    folder: ChatFolder,
    folderIdx: number,
  ) => {
    const chaId = activeSelection.chaId;
    if (!chaId) return;
    const nextFolded = !folder.folded;
    chatFolders[folderIdx].folded = nextFolded;
    const sql = await getSqlStorage();
    await sql.chat.folder.update(chaId, folder.id, { folded: nextFolded });
  };

  const handleFolderMenu = async (
    e: MouseEvent,
    folder: ChatFolder,
    folderIdx: number,
  ) => {
    e.stopPropagation();
    const chaId = activeSelection.chaId;
    if (!chaId) return;
    const sel = parseInt(
      await alertSelect([m.changeFolderColor(), m.cancel()]),
      10,
    );
    if (sel === 0) {
      const colorSel = parseInt(await alertSelect([...FOLDER_COLORS]), 10);
      const color = FOLDER_COLORS.at(colorSel);
      if (!color) return;
      chatFolders[folderIdx].color = color;
      const sql = await getSqlStorage();
      await sql.chat.folder.update(chaId, folder.id, { color });
    }
  };

  const handleDeleteFolder = async (
    e: MouseEvent,
    folder: ChatFolder,
    folderIdx: number,
  ) => {
    e.stopPropagation();
    const chaId = activeSelection.chaId;
    if (!chaId) return;
    const d = await alertConfirm(`${m.removeConfirm()}${folder.name ?? ""}`);
    if (!d) return;
    const sql = await getSqlStorage();
    await sql.chat.folder.delete(chaId, folder.id);
    chatFolders = chatFolders.filter((_, idx) => idx !== folderIdx);
    chats = chats.map((chat) =>
      chat.folderId === folder.id ? { ...chat, folderId: undefined } : chat,
    );
    lastFolderNamesJson = JSON.stringify(
      chatFolders.map((f) => [f.id, f.name]),
    );
    chatFoldersQuery.refresh();
    chatsQuery.refresh();
  };

  const toggleEditMode = () => {
    editMode = !editMode;
  };

  /**
   * Writes a persona binding for a chat.
   * 채팅에 페르소나 바인딩을 기록함.
   */
  const setChatPersonaBinding = async (
    chatId: string,
    value: string,
    isCurrent: boolean,
  ): Promise<void> => {
    if (isCurrent) {
      await updateActiveChat({ bindedPersona: value });
      return;
    }
    const sql = await getSqlStorage();
    await sql.chat.update(chatId, { bindedPersona: value });
  };

  /**
   * Confirms and clears a chat persona binding.
   * 채팅 페르소나 바인딩을 확인 후 해제함.
   */
  const unbindPersona = async (
    chatId: string,
    isCurrent: boolean,
  ): Promise<void> => {
    const confirm = await alertConfirm(m.doYouWantToUnbindCurrentPersona());
    if (confirm) return;
    await setChatPersonaBinding(chatId, "", isCurrent);
    void alertNormal(m.personaUnbindedSuccess());
  };

  /**
   * Confirms and assigns the active persona to a chat.
   * 활성 페르소나를 채팅에 확인 후 연결함.
   */
  const bindPersona = async (
    chatId: string,
    isCurrent: boolean,
  ): Promise<void> => {
    const confirm = await alertConfirm(m.doYouWantToBindCurrentPersona());
    if (!confirm) return;
    const currentPersona = activePersonaQuery.data;
    if (!currentPersona) {
      console.warn("activePersona is null");
      return;
    }
    await setChatPersonaBinding(chatId, currentPersona.id, isCurrent);
    void alertNormal(m.personaBindedSuccess());
  };

  /**
   * Toggles persona binding for a chat.
   * 채팅의 페르소나 바인딩을 전환함.
   */
  const togglePersonaBinding = async (
    chat: SqlChatListItem,
  ): Promise<void> => {
    if (!chat.id) return;
    const sql = await getSqlStorage();
    const isCurrent = chat.id === activeSelection.chatId;
    const currentBind = isCurrent
      ? (activeChatQuery.data?.bindedPersona ?? "")
      : ((await sql.chat.read(chat.id, "bindedPersona")).bindedPersona ?? "");
    if (currentBind) {
      await unbindPersona(chat.id, isCurrent);
      return;
    }
    await bindPersona(chat.id, isCurrent);
  };

  /**
   * Dispatches the selected chat context-menu action.
   * 선택한 채팅 컨텍스트 메뉴 작업을 실행함.
   */
  const handleChatMenuOption = async (
    option: number,
    chat: SqlChatListItem,
    chatIdx: number,
  ): Promise<void> => {
    if (option === 0) {
      await duplicateChat($selectedCharID, chatIdx, { selectNew: true });
      return;
    }
    if (option === 1) {
      await togglePersonaBinding(chat);
      return;
    }
    if (option === 2) {
      changeChatTo(chatIdx);
      const { createMultiuserRoom } = await import("src/ts/sync/multiuser");
      void createMultiuserRoom();
      return;
    }
    if (option === 3) {
      const { createWindowsChatShortcut } = await import(
        "src/ts/desktop/windowsShortcut"
      );
      await createWindowsChatShortcut($selectedCharID, chatIdx);
      return;
    }
    if (option === 4) {
      await renameChatByAI(chat);
    }
  };

  /**
   * Renames a chat using the AI title generator.
   * AI 제목 생성기로 채팅 이름을 변경함.
   */
  const renameChatByAI = async (chat: SqlChatListItem): Promise<void> => {
    const chaId = activeSelection.chaId;
    if (!chat.id || !chaId) return;
    try {
      const { renameChatWithAI } = await import("src/ts/process/chat/chatTitle");
      await renameChatWithAI({ characterId: chaId, chatId: chat.id });
    } catch (error) {
      void alertError(error instanceof Error ? error : String(error));
    }
  };

  const handleChatMenu = async (
    chat: SqlChatListItem,
    chatIdx: number,
  ): Promise<void> => {
    const option = await alertChatOptions();
    await handleChatMenuOption(option, chat, chatIdx);
  };

  /**
   * Handles the quick AI rename button click without selecting the chat row.
   * 채팅 행 선택 없이 빠른 AI 이름 짓기 버튼 클릭을 처리함.
   */
  const handleRenameChatWithAI = (
    e: MouseEvent,
    chat: SqlChatListItem,
  ): void => {
    e.stopPropagation();
    void renameChatByAI(chat);
  };

  const handleExportChat = async (e: MouseEvent, chat: SqlChatListItem) => {
    e.stopPropagation();
    if (!chat.id) return;
    const { exportChatInteractive } = await import("src/ts/haejeok/utils/chat/export");
    await exportChatInteractive(chat.id);
  };

  const handleDeleteChat = async (e: MouseEvent, chat: SqlChatListItem) => {
    e.stopPropagation();
    if (chats.length === 1) {
      void alertError(m.errors_onlyOneChat());
      return;
    }
    const d = await alertConfirm(`${m.removeConfirm()}${chat.name}`);
    if (d && chat.id) {
      const sql = await getSqlStorage();
      const chaId = activeSelection.chaId;
      await sql.chat.delete(chat.id);
      // Keep chat tabs consistent with the store: a tab that
      // still referenced the deleted chat would deadlock the
      // chat screen on its loading gate once activated.
      pruneChatTargets(chat.id);
      if (chaId) {
        const remainingCount = await sql.chat.count(chaId);
        const remaining = remainingCount > 0 ? await sql.chat.list(chaId, { offset: 0, limit: remainingCount }) : [];
        const next = remaining.at(0);
        if (next) {
          selectChat(next.id);
          releaseInactiveChatMessages(() => getProtectedChatIds([next.id]));
        } else {
          selectChat(null);
        }
      }
      chatsQuery.refresh();
    }
  };
</script>

<div
  bind:this={parentContainerEl}
  class="rs-sidechat-container flex flex-1 flex-col w-full min-h-0 overflow-hidden"
>
  <Button
    className="rs-sidechat-new-btn relative shrink-0 flex items-center justify-center gap-1.5"
    onclick={async () => {
      const chaId = activeSelection.chaId;
      if (!chaId) return;
      const sql = await getSqlStorage();
      const len = chats.length;
      const chat = await sql.chat.create(chaId, `New Chat ${len + 1}`, 0);
      if (groupChar?.characters) {
        const memberIds = groupChar.characters;
        const docs = await sql.character.readMany(memberIds, ["firstMessage"]);
        const firstMessages = new Map(
          docs.map((d) => [d.chaId, d.firstMessage]),
        );
        const initialMessages = memberIds.map((c) => ({
          chatId: v4(),
          saying: c,
          role: "char" as const,
          data: firstMessages.get(c) ?? "",
        }));
        if (chat.id) {
          await persistNewChatMessages(chaId, chat.id, initialMessages);
        }
      }
      if (chat.id) {
        selectChat(chat.id);
        releaseInactiveChatMessages(() => getProtectedChatIds([chat.id]));
      }
      chatsQuery.refresh();
    }}
  >
    <PlusIcon size={16} />
    <span>{m.newChat()}</span>
  </Button>

  {#key sorted}
    <div
      class="flex flex-col mt-2 overflow-y-auto flex-1 min-h-[80px]"
      bind:this={listEle}
    >
      <!-- folder div -->
      <div class="flex flex-col" bind:this={folderEles}>
        <!-- chat folder -->
        {#each chatFolders as folder, i (folder.id)}
          <SideChatFolder
            {folder}
            folderIndex={i}
            {chats}
            {editMode}
            {activeChatIndex}
            onToggleFold={(target: ChatFolder, index: number) => {
              void handleToggleFoldFolder(target, index);
            }}
            onFolderMenu={(event: MouseEvent, target: ChatFolder, index: number) => {
              void handleFolderMenu(event, target, index);
            }}
            onDeleteFolder={(event: MouseEvent, target: ChatFolder, index: number) => {
              void handleDeleteFolder(event, target, index);
            }}
            onToggleEdit={toggleEditMode}
            onSelectChat={selectSideChat}
            onChatMenu={(target: SqlChatListItem, index: number) => {
              void handleChatMenu(target, index);
            }}
            onRenameChatWithAI={handleRenameChatWithAI}
            onExportChat={(event: MouseEvent, target: SqlChatListItem) => {
              void handleExportChat(event, target);
            }}
            onDeleteChat={(event: MouseEvent, target: SqlChatListItem) => {
              void handleDeleteChat(event, target);
            }}
          />
        {/each}
      </div>
      <!-- chat without folder div -->
      <div class="risu-chat flex flex-col">
        {#each chats as chat, i (chat.id)}
          {#if !chat.folderId || !validFolderIds.has(chat.folderId)}
            <SideChatItem
              {chat}
              chatIdx={i}
              inFolder={false}
              {editMode}
              active={i === activeChatIndex}
              onSelect={selectSideChat}
              onMenu={(target: SqlChatListItem, index: number) => {
                void handleChatMenu(target, index);
              }}
              onRenameWithAI={handleRenameChatWithAI}
              onToggleEdit={toggleEditMode}
              onExport={(event: MouseEvent, target: SqlChatListItem) => {
                void handleExportChat(event, target);
              }}
              onDelete={(event: MouseEvent, target: SqlChatListItem) => {
                void handleDeleteChat(event, target);
              }}
            />
          {/if}
        {/each}
      </div>
    </div>
  {/key}

  <div
    bind:this={separatorEl}
    role="separator"
    aria-orientation="horizontal"
    class="rs-sidechat-separator group relative flex items-center justify-center h-3 shrink-0 cursor-row-resize touch-none select-none my-1"
    class:bg-selected={isResizing}
    onpointerdown={startResize}
  >
    <div
      class="rs-sidechat-separator-line w-full h-px bg-selected/40 group-hover:bg-selected transition-colors"
    ></div>
    <div
      class="rs-sidechat-resize-handle absolute px-3 py-0.5 rounded-full bg-darkbg border border-selected/40 group-hover:border-selected flex items-center justify-center shadow-xs transition-colors pointer-events-none"
    >
      <div
        class="rs-sidechat-resize-grip w-6 h-0.5 rounded-full bg-textcolor2/50 group-hover:bg-selected"
      ></div>
    </div>
  </div>

  <div
    bind:this={bottomContainerEl}
    style="height: {bottomHeight}px;"
    class="flex flex-col shrink-0 min-h-[80px] overflow-hidden"
  >
    <SideChatToolbar
      onToggleEdit={toggleEditMode}
      onCreateFolder={() => {
        void handleCreateFolder();
      }}
    />

    <div class="flex-1 min-h-0 overflow-y-auto flex flex-col gap-2 pr-0.5">
      {#if activeSelection.chaId !== "§playground"}
        <Toggles noContainer />
      {/if}
      {#if characterQuery.data?.type === "group"}
        <div class="flex mt-2 items-center">
          <CheckInput
            check={groupChar?.orderByOrder ?? false}
            onChange={(v: boolean) =>
              void updateActiveGroup({ orderByOrder: v })}
            name={m.orderByOrder()}
          />
        </div>
      {/if}
    </div>
  </div>
</div>