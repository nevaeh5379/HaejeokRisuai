<script lang="ts">
  import { tick } from "svelte";
  import { v4 } from "uuid";
  import type Sortable from "sortablejs";
  import {
    ChevronDownIcon,
    ChevronRightIcon,
    EllipsisIcon,
    FolderIcon,
    FolderPlusIcon,
    PencilIcon,
    SquarePenIcon,
    Trash2Icon,
  } from "@lucide/svelte";
  import type { ChatFolder } from "@risuai/protocol/domain/database.ts";
  import type { SqlChatListItem } from "@risuai/storage-core/sqlStorage";
  import * as m from "src/paraglide/messages";
  import { selectedCharID } from "src/ts/core/stores.svelte";
  import {
    activeSelection,
    selectChat,
  } from "src/ts/storage/sql/activeSelection.svelte";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import { batchStorageNotifications } from "src/ts/storage/sql/storageEvents.svelte";
  import { persistNewChatMessages } from "src/ts/storage/sql/messagePersistence";
  import { releaseInactiveChatMessages } from "src/ts/storage/sql/chatMemoryControl";
  import { getProtectedChatIds } from "src/ts/memory/chatWorkingSet";
  import { pruneChatTargets } from "src/ts/chat/chatTabs.svelte";
  import { duplicateChat } from "src/ts/process/chat/io";
  import {
    alertChatOptions,
    alertConfirm,
    alertError,
    alertNormal,
  } from "src/ts/gui/alert";
  import {
    collectSortedChats,
    computeMinimalMoves,
    loadActivePersona,
    readSideChatCharacterInfo,
    updateActiveChat,
  } from "../sideChatListHelpers";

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

  const groupChar = $derived(characterQuery.data ?? null);
  let chats = $state<SqlChatListItem[]>([]);
  let chatFolders = $state<ChatFolder[]>([]);
  const validFolderIds = $derived(new Set(chatFolders.map((f) => f.id)));

  let editingChatId = $state<string | null>(null);
  let editingChatName = $state("");

  let listEle: HTMLDivElement | undefined = $state();
  let folderEles: HTMLDivElement | undefined = $state();
  let chatsStb: Sortable[] = [];
  let folderStb: Sortable | null = null;
  let sorted = $state(0);
  let sortableLoadId = 0;
  let suppressClick = false;
  let suppressClickTimer: ReturnType<typeof setTimeout> | null = null;

  let lastHydratedChatsData: SqlChatListItem[] | null = null;
  let lastChatsChaId: string | null = null;
  $effect(() => {
    const chaId = activeSelection.chaId;
    const data = chatsQuery.data;
    if (!chaId || !data) {
      if (lastChatsChaId !== null) {
        chats = [];
        editingChatId = null;
      }
      lastChatsChaId = null;
      lastHydratedChatsData = null;
      return;
    }
    if (lastChatsChaId !== chaId) {
      lastChatsChaId = chaId;
      lastHydratedChatsData = null;
      editingChatId = null;
      chats = [];
    }
    if (data === lastHydratedChatsData) return;
    lastHydratedChatsData = data;
    chats = data.map((item) => ({ ...item }));
  });

  let lastHydratedFoldersData: ChatFolder[] | null = null;
  let lastFoldersChaId: string | null = null;
  $effect(() => {
    const chaId = activeSelection.chaId;
    const data = chatFoldersQuery.data;
    if (!chaId || !data) {
      if (lastFoldersChaId !== null) chatFolders = [];
      lastFoldersChaId = null;
      lastHydratedFoldersData = null;
      return;
    }
    if (lastFoldersChaId !== chaId) {
      lastFoldersChaId = chaId;
      lastHydratedFoldersData = null;
      chatFolders = [];
    }
    if (data === lastHydratedFoldersData) return;
    lastHydratedFoldersData = data;
    chatFolders = data.map((folder) => ({ ...folder }));
  });

  const sortableOptions = {
    delay: 300,
    delayOnTouchOnly: true,
    touchStartThreshold: 5,
    animation: 150,
    scroll: true,
    scrollSensitivity: 60,
    scrollSpeed: 12,
    bubbleScroll: true,
    filter: "button, input, .no-sort",
    preventOnFilter: false,
    ghostClass: "rs-chat-sort-ghost",
    chosenClass: "rs-chat-sort-chosen",
    onMove: (event: { related: HTMLElement }) => {
      return !event.related.classList.contains("no-sort");
    },
  } as const;

  /**
   * Destroys all active SortableJS instances for chat and folder lists.
   * 채팅 및 폴더 목록의 활성 SortableJS 인스턴스를 모두 해제함.
   */
  function destroySortable(): void {
    if (folderStb) {
      try {
        folderStb.destroy();
      } catch {
        // Ignore stale Sortable instances. 만료된 Sortable 인스턴스를 무시함.
      }
      folderStb = null;
    }
    for (const sortable of chatsStb) {
      try {
        sortable.destroy();
      } catch {
        // Ignore stale Sortable instances. 만료된 Sortable 인스턴스를 무시함.
      }
    }
    chatsStb = [];
  }

  /**
   * Marks drag start to ignore synthetic click events right after dragging.
   * 드래그 직후 발생하는 가짜 클릭 이벤트를 무시하도록 드래그 시작을 표시함.
   */
  function handleSortStart(): void {
    if (suppressClickTimer !== null) {
      clearTimeout(suppressClickTimer);
      suppressClickTimer = null;
    }
    suppressClick = true;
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
   * Reads the post-drag DOM order of chats across folders and root, updates local
   * state optimistically, and persists folder assignment and position changes to SQL.
   * 드래그 이후 폴더와 루트에 걸친 채팅의 DOM 순서를 읽어 로컬 상태를 먼저 반영하고,
   * 폴더 지정과 위치 변경을 SQL에 영구 저장함.
   *
   * @param folders - Folder container elements in DOM order. DOM 순서의 폴더 컨테이너 요소.
   * @param assignFolderId - Whether to update each chat's `folderId` from its container. 컨테이너에 따라 각 채팅의 `folderId` 갱신 여부.
   */
  async function syncSortedChats(
    folders: Iterable<Element>,
    assignFolderId: boolean,
  ): Promise<void> {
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
  }

  /**
   * Remounts the keyed list container while preserving the current scroll offset.
   * 현재 스크롤 위치를 유지한 채 키 기반 목록 컨테이너를 다시 마운트함.
   */
  async function remountListPreservingScroll(): Promise<void> {
    const prevScrollTop = listEle?.scrollTop ?? 0;
    sorted += 1;
    await tick();
    if (listEle) {
      listEle.scrollTop = prevScrollTop;
    }
  }

  /**
   * Persists chat ordering and folder assignment after a chat drag ends.
   * 채팅 드래그가 끝난 후 채팅 순서와 폴더 배치를 저장함.
   *
   * @param stb - Sortable instance that emitted the event. 이벤트를 발생시킨 Sortable 인스턴스.
   */
  async function handleChatSortEnd(stb: Sortable): Promise<void> {
    releaseSortClickSuppression();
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
    await remountListPreservingScroll();
  }

  /**
   * Persists folder ordering after a folder drag ends.
   * 폴더 드래그가 끝난 후 폴더 순서를 저장함.
   *
   * @param event - Sortable end event containing the reordered container. 재정렬된 컨테이너를 담은 Sortable 종료 이벤트.
   */
  async function handleFolderSortEnd(
    event: Sortable.SortableEvent,
  ): Promise<void> {
    releaseSortClickSuppression();
    const chaId = activeSelection.chaId;
    if (!chaId) return;
    const folderNodes = Array.from(event.to.children);
    const prevFolderIds = chatFolders.map((f) => f.id);
    const newFolders: ChatFolder[] = folderNodes.flatMap((folderEl) => {
      const folderIdx = Number.parseInt(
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
    await remountListPreservingScroll();
  }

  /**
   * Checks whether an async SortableJS initialization is still current.
   * 비동기 SortableJS 초기화가 여전히 유효한지 확인함.
   *
   * @param loadId - Monotonic initialization token. 단조 증가 초기화 토큰.
   * @returns True when the DOM targets still match this load pass. DOM 대상이 현재 로드 단계와 일치하면 true.
   */
  function isSortableContextActive(loadId: number): boolean {
    return loadId === sortableLoadId && !!listEle && !!folderEles;
  }

  /**
   * Lazily loads SortableJS and binds mouse/touch drag reordering to chats and folders.
   * SortableJS를 지연 로드하여 채팅과 폴더에 마우스/터치 드래그 재정렬을 연결함.
   */
  async function createSortable(): Promise<void> {
    const loadId = ++sortableLoadId;
    destroySortable();
    if (chats.length <= 1 && chatFolders.length === 0) return;

    await tick();
    const { default: Sortable } = await import("sortablejs");
    if (!isSortableContextActive(loadId)) return;

    const list = listEle;
    const folders = folderEles;
    if (!list || !folders) return;

    for (const chatContainer of list.querySelectorAll<HTMLElement>(
      ".risu-new-chat-list",
    )) {
      const stb = new Sortable(chatContainer, {
        group: "new-sidebar-chats",
        onStart: handleSortStart,
        onEnd: () => {
          void handleChatSortEnd(stb);
        },
        ...sortableOptions,
      });
      chatsStb.push(stb);
    }

    if (chatFolders.length > 1) {
      folderStb = Sortable.create(folders, {
        group: "new-sidebar-folders",
        onStart: handleSortStart,
        onEnd: (event: Sortable.SortableEvent) => {
          void handleFolderSortEnd(event);
        },
        ...sortableOptions,
      });
    }
  }

  /**
   * Declares reactive dependencies for sortable initialization.
   * 정렬 가능 초기화의 반응형 의존성을 선언함.
   */
  function observeSortableInputs(
    order: number,
    chatCount: number,
    folderCount: number,
    chaId: string | null,
  ): void {
    void order;
    void chatCount;
    void folderCount;
    void chaId;
  }

  $effect(() => {
    observeSortableInputs(
      sorted,
      chats.length,
      chatFolders.length,
      activeSelection.chaId,
    );
    void createSortable();
    return () => {
      sortableLoadId += 1;
      if (suppressClickTimer !== null) {
        clearTimeout(suppressClickTimer);
        suppressClickTimer = null;
      }
      suppressClick = false;
      destroySortable();
    };
  });

  /**
   * Switches the active chat session and releases inactive chat messages.
   * 활성 채팅 세션을 전환하고 비활성 채팅 메시지를 메모리에서 해제함.
   *
   * @param chatId - Target chat identifier. 대상 채팅 ID.
   */
  function handleSelectChat(chatId: string | undefined): void {
    if (suppressClick) return;
    if (!chatId || chatId === activeSelection.chatId) return;
    selectChat(chatId);
    releaseInactiveChatMessages(() => getProtectedChatIds([chatId]));
  }

  /**
   * Creates a new chat session for the active character.
   * 현재 캐릭터에 새 채팅 세션을 생성함.
   */
  async function handleCreateChat(): Promise<void> {
    const chaId = activeSelection.chaId;
    if (!chaId) return;
    const sql = await getSqlStorage();
    const chat = await sql.chat.create(chaId, `New Chat ${chats.length + 1}`, 0);
    if (groupChar?.characters) {
      const memberIds = groupChar.characters;
      const docs = await sql.character.readMany(memberIds, ["firstMessage"]);
      const firstMessages = new Map(
        docs.map((doc) => [doc.chaId, doc.firstMessage]),
      );
      const initialMessages = memberIds.map((memberId) => ({
        chatId: v4(),
        saying: memberId,
        role: "char" as const,
        data: firstMessages.get(memberId) ?? "",
      }));
      if (chat.id) {
        await persistNewChatMessages(chaId, chat.id, initialMessages);
      }
    }
    if (chat.id) {
      selectChat(chat.id);
      releaseInactiveChatMessages(() => getProtectedChatIds([chat.id]));
    }
  }

  /**
   * Creates a new chat folder for the active character.
   * 현재 캐릭터에 새 채팅 폴더를 생성함.
   */
  async function handleCreateFolder(): Promise<void> {
    const chaId = activeSelection.chaId;
    if (!chaId) return;
    const sql = await getSqlStorage();
    await sql.chat.folder.create(chaId, `New Folder ${chatFolders.length + 1}`, 0);
  }

  /**
   * Toggles the folded state of a chat folder.
   * 채팅 폴더의 접힘 상태를 전환함.
   *
   * @param folder - Target chat folder. 대상 채팅 폴더.
   */
  async function handleToggleFolder(folder: ChatFolder): Promise<void> {
    if (suppressClick) return;
    const chaId = activeSelection.chaId;
    if (!chaId) return;
    const sql = await getSqlStorage();
    await sql.chat.folder.update(chaId, folder.id, { folded: !folder.folded });
  }

  /**
   * Deletes a chat folder after confirmation.
   * 확인 후 채팅 폴더를 삭제함.
   *
   * @param event - Mouse click event. 마우스 클릭 이벤트.
   * @param folder - Target chat folder. 대상 채팅 폴더.
   */
  async function handleDeleteFolder(
    event: MouseEvent,
    folder: ChatFolder,
  ): Promise<void> {
    event.stopPropagation();
    const chaId = activeSelection.chaId;
    if (!chaId) return;
    const confirmed = await alertConfirm(`${m.removeConfirm()}${folder.name ?? ""}`);
    if (!confirmed) return;
    const sql = await getSqlStorage();
    await sql.chat.folder.delete(chaId, folder.id);
  }

  /**
   * Enters inline rename mode for one chat item.
   * 특정 채팅 항목의 인라인 이름 변경 모드를 시작함.
   *
   * @param event - Mouse click event. 마우스 클릭 이벤트.
   * @param chat - Target chat item. 대상 채팅 항목.
   */
  function startRenameChat(event: MouseEvent, chat: SqlChatListItem): void {
    event.stopPropagation();
    if (!chat.id) return;
    editingChatId = chat.id;
    editingChatName = chat.name;
  }

  /**
   * Commits an inline chat rename to SQL storage.
   * 인라인 채팅 이름 변경 내용을 SQL 저장소에 저장함.
   */
  async function commitRenameChat(): Promise<void> {
    const targetId = editingChatId;
    const nextName = editingChatName.trim();
    editingChatId = null;
    if (!targetId || !nextName) return;
    const sql = await getSqlStorage();
    await sql.chat.update(targetId, { name: nextName });
  }

  /**
   * Writes a persona binding value to either the active chat or a stored chat.
   * 활성 채팅 또는 저장된 채팅에 페르소나 바인딩 값을 기록함.
   *
   * @param chatId - Target chat identifier. 대상 채팅 ID.
   * @param value - Persona ID to bind, or empty string to unbind. 연결할 페르소나 ID, 해제 시 빈 문자열.
   */
  async function setChatPersonaBinding(
    chatId: string,
    value: string,
  ): Promise<void> {
    if (chatId === activeSelection.chatId) {
      await updateActiveChat({ bindedPersona: value });
      return;
    }
    const sql = await getSqlStorage();
    await sql.chat.update(chatId, { bindedPersona: value });
  }

  /**
   * Toggles persona binding for the selected chat after user confirmation.
   * 사용자 확인 후 선택한 채팅의 페르소나 바인딩을 연결하거나 해제함.
   *
   * @param chat - Target chat item. 대상 채팅 항목.
   */
  async function togglePersonaBinding(chat: SqlChatListItem): Promise<void> {
    if (!chat.id) return;
    const sql = await getSqlStorage();
    const { bindedPersona } = await sql.chat.read(chat.id, "bindedPersona");
    if (bindedPersona) {
      const confirmed = await alertConfirm(m.doYouWantToUnbindCurrentPersona());
      if (!confirmed) return;
      await setChatPersonaBinding(chat.id, "");
      void alertNormal(m.personaUnbindedSuccess());
      return;
    }
    const confirmed = await alertConfirm(m.doYouWantToBindCurrentPersona());
    if (!confirmed) return;
    const currentPersona = await loadActivePersona();
    if (!currentPersona) return;
    await setChatPersonaBinding(chat.id, currentPersona.id);
    void alertNormal(m.personaBindedSuccess());
  }

  /**
   * Renames a chat using the AI title generator.
   * AI 제목 생성기로 채팅 이름을 변경함.
   *
   * @param chat - Target chat item. 대상 채팅 항목.
   */
  async function renameChatByAI(chat: SqlChatListItem): Promise<void> {
    if (!chat.id || !activeSelection.chaId) return;
    try {
      const { renameChatWithAI } = await import(
        "src/ts/process/chat/chatTitle"
      );
      await renameChatWithAI({
        characterId: activeSelection.chaId,
        chatId: chat.id,
      });
    } catch (error) {
      void alertError(error instanceof Error ? error : String(error));
    }
  }

  /**
   * Opens the chat options menu for duplicate, persona binding, multiuser, shortcut, or AI rename.
   * 복제, 페르소나 바인딩, 멀티유저, 바로가기, AI 제목 변경 채팅 옵션 메뉴를 염.
   *
   * @param event - Mouse click event. 마우스 클릭 이벤트.
   * @param chat - Target chat item. 대상 채팅 항목.
   * @param chatIdx - Index of the chat in the list. 목록에서의 채팅 인덱스.
   */
  async function handleChatOptions(
    event: MouseEvent,
    chat: SqlChatListItem,
    chatIdx: number,
  ): Promise<void> {
    event.stopPropagation();
    const option = await alertChatOptions();
    if (option === 0) {
      await duplicateChat($selectedCharID, chatIdx, { selectNew: true });
    } else if (option === 1) {
      await togglePersonaBinding(chat);
    } else if (option === 2) {
      handleSelectChat(chat.id);
      const { createMultiuserRoom } = await import("src/ts/sync/multiuser");
      void createMultiuserRoom();
    } else if (option === 3) {
      const { createWindowsChatShortcut } = await import(
        "src/ts/desktop/windowsShortcut"
      );
      await createWindowsChatShortcut($selectedCharID, chatIdx);
    } else if (option === 4) {
      await renameChatByAI(chat);
    }
  }

  /**
   * Deletes a chat session after confirmation.
   * 확인 후 채팅 세션을 삭제함.
   *
   * @param event - Mouse click event. 마우스 클릭 이벤트.
   * @param chat - Target chat item. 대상 채팅 항목.
   */
  async function handleDeleteChat(
    event: MouseEvent,
    chat: SqlChatListItem,
  ): Promise<void> {
    event.stopPropagation();
    if (chats.length <= 1) {
      void alertError(m.errors_onlyOneChat());
      return;
    }
    const confirmed = await alertConfirm(`${m.removeConfirm()}${chat.name}`);
    if (!confirmed || !chat.id) return;
    const sql = await getSqlStorage();
    const chaId = activeSelection.chaId;
    await sql.chat.delete(chat.id);
    pruneChatTargets(chat.id);
    if (chaId) {
      const remainingCount = await sql.chat.count(chaId);
      const remaining =
        remainingCount > 0
          ? await sql.chat.list(chaId, { offset: 0, limit: remainingCount })
          : [];
      const next = remaining.at(0);
      if (next) {
        selectChat(next.id);
        releaseInactiveChatMessages(() => getProtectedChatIds([next.id]));
      } else {
        selectChat(null);
      }
    }
  }
</script>

{#snippet chatRow(chat: SqlChatListItem, chatIdx: number)}
  {@const isActive = chat.id === activeSelection.chatId}
  <div
    data-risu-chat-idx={chatIdx}
    role="button"
    tabindex="0"
    onclick={() => handleSelectChat(chat.id)}
    onkeydown={(event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        handleSelectChat(chat.id);
      }
    }}
    class="group flex items-center gap-1.5 px-2.5 py-2 rounded-lg text-xs transition-colors cursor-pointer min-w-0"
    class:no-sort={editingChatId === chat.id}
    class:bg-selected={isActive}
    class:text-textcolor={isActive}
    class:font-medium={isActive}
    class:text-textcolor2={!isActive}
    class:hover:bg-selected={!isActive}
    class:hover:text-textcolor={!isActive}
  >
    {#if editingChatId === chat.id}
      <input
        type="text"
        bind:value={editingChatName}
        onclick={(event) => event.stopPropagation()}
        onblur={() => {
          void commitRenameChat();
        }}
        onkeydown={(event) => {
          if (event.key === "Enter") {
            void commitRenameChat();
          } else if (event.key === "Escape") {
            editingChatId = null;
          }
        }}
        class="flex-1 min-w-0 bg-bgcolor text-textcolor text-xs px-1.5 py-0.5 rounded border border-selected outline-none"
      />
    {:else}
      <span class="flex-1 truncate">{chat.name}</span>
      <div
        class="flex items-center gap-0.5 shrink-0 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity"
      >
        <button
          type="button"
          onclick={(event) => startRenameChat(event, chat)}
          title={m.rename()}
          aria-label={m.renameChat()}
          class="p-1 rounded text-textcolor2 hover:text-textcolor hover:bg-bgcolor/60 cursor-pointer"
        >
          <PencilIcon size={12} />
        </button>
        <button
          type="button"
          onclick={(event) => {
            void handleChatOptions(event, chat, chatIdx);
          }}
          title={m.chatOptions()}
          aria-label={m.chatOptions()}
          class="p-1 rounded text-textcolor2 hover:text-textcolor hover:bg-bgcolor/60 cursor-pointer"
        >
          <EllipsisIcon size={12} />
        </button>
        <button
          type="button"
          onclick={(event) => {
            void handleDeleteChat(event, chat);
          }}
          title={m.delete()}
          aria-label={m.deleteChat()}
          class="p-1 rounded text-textcolor2 hover:text-red-400 hover:bg-bgcolor/60 cursor-pointer"
        >
          <Trash2Icon size={12} />
        </button>
      </div>
    {/if}
  </div>
{/snippet}

<div class="flex flex-col flex-1 min-h-0 gap-1">
  <div class="flex items-center justify-end gap-1 shrink-0">
    <button
      type="button"
      onclick={() => {
        void handleCreateFolder();
      }}
      title={m.newFolder()}
      aria-label={m.newFolder()}
      class="h-8 w-8 shrink-0 rounded-lg flex items-center justify-center text-textcolor2 hover:text-textcolor hover:bg-selected/60 transition-colors cursor-pointer"
    >
      <FolderPlusIcon size={16} />
    </button>
    <button
      type="button"
      onclick={() => {
        void handleCreateChat();
      }}
      data-testid="new-sidebar-new-chat"
      title={m.newChat()}
      aria-label={m.newChat()}
      class="h-8 w-8 shrink-0 rounded-lg flex items-center justify-center text-textcolor2 hover:text-textcolor hover:bg-selected/60 transition-colors cursor-pointer"
    >
      <SquarePenIcon size={16} />
    </button>
  </div>

  {#key sorted}
    <div
      bind:this={listEle}
      class="flex-1 min-h-0 overflow-y-auto flex flex-col gap-0.5 pr-0.5"
    >
      <div bind:this={folderEles} class="flex flex-col gap-0.5">
        {#each chatFolders as folder, folderIdx (folder.id)}
          {@const folderChats = chats
            .map((chat, idx) => ({ chat, idx }))
            .filter((entry) => entry.chat.folderId === folder.id)}
          <div data-risu-chat-folder-idx={folderIdx} class="flex flex-col">
            <div
              role="button"
              tabindex="0"
              onclick={() => {
                void handleToggleFolder(folder);
              }}
              onkeydown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  void handleToggleFolder(folder);
                }
              }}
              class="group flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-xs font-medium text-textcolor2 hover:text-textcolor hover:bg-selected/40 transition-colors cursor-pointer"
            >
              {#if folder.folded}
                <ChevronRightIcon size={13} class="shrink-0" />
              {:else}
                <ChevronDownIcon size={13} class="shrink-0" />
              {/if}
              <FolderIcon size={13} class="shrink-0" />
              <span class="flex-1 truncate">{folder.name ?? m.folder()}</span>
              <button
                type="button"
                onclick={(event) => {
                  void handleDeleteFolder(event, folder);
                }}
                title={m.deleteFolder()}
                aria-label={m.deleteFolder()}
                class="p-0.5 rounded opacity-0 group-hover:opacity-100 text-textcolor2 hover:text-red-400 transition-opacity cursor-pointer"
              >
                <Trash2Icon size={12} />
              </button>
            </div>
            <div
              class="risu-new-chat-list flex flex-col gap-0.5 pl-3 ml-2.5 border-l border-darkborderc/50 my-0.5 min-h-7"
              class:hidden={folder.folded}
            >
              {#if folderChats.length === 0}
                <span
                  class="no-sort pointer-events-none px-2 py-1 text-[11px] text-textcolor2/60 select-none"
                >
                  {m.empty()}
                </span>
              {:else}
                {#each folderChats as entry (entry.chat.id)}
                  {@render chatRow(entry.chat, entry.idx)}
                {/each}
              {/if}
            </div>
          </div>
        {/each}
      </div>

      <div class="risu-new-chat-list flex flex-col gap-0.5 flex-1 min-h-10">
        {#each chats as chat, idx (chat.id)}
          {#if !chat.folderId || !validFolderIds.has(chat.folderId)}
            {@render chatRow(chat, idx)}
          {/if}
        {/each}
      </div>
    </div>
  {/key}
</div>

<style>
  :global(.rs-chat-sort-ghost) {
    opacity: 0.35;
  }

  :global(.rs-chat-sort-chosen) {
    background-color: var(--risu-theme-selected);
  }
</style>
