<script lang="ts">
  import { tick } from "svelte";
  import { v4 } from "uuid";
  import type Sortable from "sortablejs";
  import {
    DownloadIcon,
    PencilIcon,
    HardDriveUploadIcon,
    MenuIcon,
    TrashIcon,
    SplitIcon,
    FolderPlusIcon,
    BookmarkCheckIcon,
    PlusIcon,
  } from "@lucide/svelte";

import type { ChatFolder, groupChat } from "@risuai/protocol/domain/database.ts";
import type { CharacterFields, CharacterUpdate } from "@risuai/protocol/domain/character.ts";
import type { SqlChatListItem } from "@risuai/storage-core/sqlStorage";
  import {
    selectedCharID,
    bookmarkListOpen,
  } from "src/ts/core/stores.svelte";
  import { displayController } from "src/ts/chatRender";
  import { activeSelection, selectChat } from "src/ts/storage/sql/activeSelection.svelte";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import { batchStorageNotifications } from "src/ts/storage/sql/storageEvents.svelte";
  import type { ExactChatUpdate } from "@risuai/protocol/domain/chat.ts";
  import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";

  async function updateActiveCharacter(patch: CharacterUpdate, storage?: ISqlStorage) {
    const chaId = activeSelection.chaId;
    if (!chaId) return;
    const sql = storage ?? (await getSqlStorage());
    await sql.character.update(chaId, patch);
  }

  async function updateActiveChat<T extends ExactChatUpdate<T>>(patch: T, storage?: ISqlStorage) {
    const chatId = activeSelection.chatId;
    if (!chatId) return;
    const sql = storage ?? (await getSqlStorage());
    await sql.chat.update(chatId, patch);
  }

  async function loadActivePersona(storage?: ISqlStorage) {
    const sql = storage ?? (await getSqlStorage());
    const active = await sql.persona.active.get();
    if (active) return active.get();
    const first = await sql.persona.list(
      { offset: 0, limit: 1 },
      "name",
      "icon",
      "personaPrompt",
      "note",
      "largePortrait",
    );
    return first[0] ?? null;
  }
  import { persistNewChatMessages } from "src/ts/storage/sql/messagePersistence";

  import CheckInput from "../UI/GUI/CheckInput.svelte";
  import Button from "../UI/GUI/Button.svelte";
  import TextInput from "../UI/GUI/TextInput.svelte";

  import {
    alertChatOptions,
    alertConfirm,
    alertError,
    alertNormal,
    alertSelect,
    alertStore,
  } from "src/ts/gui/alert";
  import { language } from "src/lang";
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
      const base = await sql.character.read(chaId, "type") as unknown as { type: "character" | "group" };
      let groupFields: { characters?: string[]; orderByOrder?: boolean } = {};
      if (base.type === "group") {
        const groupKeys = ["characters", "orderByOrder"] as unknown as [keyof CharacterFields, ...(keyof CharacterFields)[]];
        groupFields = await sql.character.read(chaId, ...groupKeys) as unknown as { characters?: string[]; orderByOrder?: boolean };
      }
      return {
        type: base.type,
        characters: groupFields.characters,
        orderByOrder: groupFields.orderByOrder,
      };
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

    /** Group-only fields are not typed CharacterFields keys; cast on read. */
    let groupChar = $derived(
        (characterQuery.data ?? null) as unknown as
            | (groupChat & { orderByOrder?: boolean })
            | null,
    )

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
    const btn = parentContainerEl.firstElementChild as HTMLElement | null;
    let btnHeight = btn ? btn.offsetHeight : 42;
    if (btn) {
      const style = window.getComputedStyle(btn);
      btnHeight +=
        (parseFloat(style.marginTop) || 0) +
        (parseFloat(style.marginBottom) || 0);
    }
    let sepHeight = 20;
    const sep =
      separatorEl ??
      (parentContainerEl.querySelector(
        '[role="separator"]',
      ) as HTMLElement | null);
    if (sep) {
      const style = window.getComputedStyle(sep);
      sepHeight =
        sep.offsetHeight +
        (parseFloat(style.marginTop) || 0) +
        (parseFloat(style.marginBottom) || 0);
    }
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

    const target = event.currentTarget as HTMLElement;
    try {
      target.setPointerCapture(event.pointerId);
    } catch {}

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
      } catch {}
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
    const target = chats[index];
    if (!target) return;
    selectChat(target.id);
    releaseInactiveChatMessages(() =>
      getProtectedChatIds([target.id]),
    );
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
        const timer = setTimeout(async () => {
            try {
                const entries = JSON.parse(json) as Array<[string, string]>;
                const prev = JSON.parse(prevJson) as Array<[string, string]>;
                const sql = await getSqlStorage();
                for (const [id, name] of entries) {
                    const oldEntry = prev.find((p) => p[0] === id);
                    if (!oldEntry || oldEntry[1] === name) continue;
                    await sql.chat.update(id, { name });
                }
            } catch {}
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
            chatFolders.map((f) => [f.id, f.name ?? ""]),
        );
        if (json === lastFolderNamesJson) return;
        const prevJson = lastFolderNamesJson;
        lastFolderNamesJson = json;
        if (!prevJson) return;
        const timer = setTimeout(async () => {
            try {
                const entries = JSON.parse(json) as Array<[string, string]>;
                const prev = JSON.parse(prevJson) as Array<[string, string]>;
                const sql = await getSqlStorage();
                for (const [id, name] of entries) {
                    const oldEntry = prev.find((p) => p[0] === id);
                    if (!oldEntry || oldEntry[1] === name) continue;
                    await sql.chat.folder.update(chaId, id, { name });
                }
            } catch {}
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
      } catch {}
      folderStb = null;
    }
    for (const sortable of chatsStb) {
      try {
        sortable.destroy();
      } catch {}
    }
    chatsStb = [];
  };

  /**
   * Computes minimal `move(id, index)` operations to turn `currentIds` into `targetIds`.
   * `currentIds`를 `targetIds` 순서로 바꾸기 위한 최소 `move(id, index)` 연산을 계산합니다.
   *
   * @param currentIds - Current ordered IDs. 현재 정렬된 ID 목록입니다.
   * @param targetIds - Desired ordered IDs. 목표 정렬 ID 목록입니다.
   * @returns Ordered move operations. 순서대로 적용할 이동 연산 목록입니다.
   */
  function computeMinimalMoves(
    currentIds: readonly string[],
    targetIds: readonly string[],
  ): Array<{ id: string; position: number }> {
    const sim = [...currentIds];
    const moves: Array<{ id: string; position: number }> = [];
    for (let i = 0; i < targetIds.length; i += 1) {
      const id = targetIds[i];
      const curIdx = sim.indexOf(id);
      if (curIdx === -1 || curIdx === i) continue;
      sim.splice(curIdx, 1);
      sim.splice(i, 0, id);
      moves.push({ id, position: i });
    }
    return moves;
  }

  /**
   * Reads the post-drag DOM order of chats across folders and root, updates local
   * state optimistically, and persists folder assignment and position changes to SQL.
   * 드래그 이후 폴더와 루트에 걸친 채팅의 DOM 순서를 읽어 로컬 상태를 먼저 반영하고,
   * 폴더 지정과 위치 변경을 SQL에 영구 저장합니다.
   *
   * @param folders - Folder container elements in DOM order. DOM 순서의 폴더 컨테이너 요소들입니다.
   * @param assignFolderId - Whether to update each chat's `folderId` from its container. 컨테이너에 따라 각 채팅의 `folderId`를 갱신할지 여부입니다.
   * @returns Promise resolving after SQL persistence finishes. SQL 저장이 완료되면 resolve되는 프로미스입니다.
   */
  const syncSortedChats = async (
    folders: Iterable<Element>,
    assignFolderId: boolean,
  ): Promise<void> => {
    if (!listEle) return;
    const prevChats = chats;
    const prevIds = prevChats.map((c) => c.id);
    const seenIds = new Set<string>();
    const newChats: SqlChatListItem[] = [];
    const folderUpdates: Array<{ id: string; folderId: string | null }> = [];

    for (const folder of folders) {
      const rawFolderIdx = folder.getAttribute("data-risu-chat-folder-idx");
      const folderIdx = rawFolderIdx !== null ? parseInt(rawFolderIdx, 10) : -1;
      const folderId = chatFolders[folderIdx]?.id;
      folder
        .querySelectorAll("[data-risu-chat-idx]")
        .forEach((chatInFolder) => {
          const rawChatIdx = chatInFolder.getAttribute("data-risu-chat-idx");
          const chatIdx = rawChatIdx !== null ? parseInt(rawChatIdx, 10) : -1;
          const orig = prevChats[chatIdx];
          if (!orig || seenIds.has(orig.id)) return;
          seenIds.add(orig.id);
          const nextFolderId = assignFolderId ? folderId : orig.folderId;
          if (assignFolderId && (orig.folderId ?? null) !== (nextFolderId ?? null)) {
            folderUpdates.push({ id: orig.id, folderId: nextFolderId ?? null });
          }
          newChats.push({
            ...orig,
            folderId: nextFolderId,
            position: newChats.length,
          });
        });
    }

    listEle.querySelectorAll("[data-risu-chat-idx]").forEach((chatEle) => {
      const rawIdx = chatEle.getAttribute("data-risu-chat-idx");
      const idx = rawIdx !== null ? parseInt(rawIdx, 10) : -1;
      const orig = prevChats[idx];
      if (!orig || seenIds.has(orig.id)) return;
      seenIds.add(orig.id);
      const nextFolderId = assignFolderId ? undefined : orig.folderId;
      if (assignFolderId && orig.folderId != null) {
        folderUpdates.push({ id: orig.id, folderId: null });
      }
      newChats.push({
        ...orig,
        folderId: nextFolderId,
        position: newChats.length,
      });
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
   * `editMode`가 활성화된 동안 폴더와 채팅 목록의 SortableJS 인스턴스를 지연 초기화합니다.
   */
  const createStb = async () => {
    const loadId = ++sortableLoadId;
    destroySortable();
    if (!editMode) return;

    await tick();
    const { default: Sortable } = await import("sortablejs");
    if (!editMode || loadId !== sortableLoadId || !listEle || !folderEles)
      return;

    for (const chatContainer of listEle.querySelectorAll<HTMLElement>(".risu-chat")) {
      const stb = new Sortable(chatContainer, {
        group: "chats",
        onEnd: async () => {
          if (!listEle) return;
          const folderNodes = Array.from(
            listEle.querySelectorAll("[data-risu-chat-folder-idx]"),
          );
          await syncSortedChats(folderNodes, true);
          try {
            stb.destroy();
          } catch {}
          sorted += 1;
        },
        ...sortableOptions,
      });
      chatsStb.push(stb);
    }

    folderStb = Sortable.create(folderEles, {
      group: "folders",
      onEnd: async (event: Sortable.SortableEvent) => {
        const chaId = activeSelection.chaId;
        if (!chaId) return;
        const folderNodes = Array.from(event.to.children) as HTMLElement[];
        const prevFolderIds = chatFolders.map((f) => f.id);
        const newFolders: EditableChatFolder[] = folderNodes
          .map((folderEl) => {
            const rawIdx = folderEl.getAttribute("data-risu-chat-folder-idx");
            const folderIdx = rawIdx !== null ? parseInt(rawIdx, 10) : -1;
            return chatFolders[folderIdx];
          })
          .filter((folder): folder is EditableChatFolder => Boolean(folder));

        const folderMoves = computeMinimalMoves(
          prevFolderIds,
          newFolders.map((f) => f.id),
        );

        await batchStorageNotifications(async () => {
          await syncSortedChats(folderNodes, false);
          chatFolders = newFolders;
          lastFolderNamesJson = JSON.stringify(
            chatFolders.map((f) => [f.id, f.name ?? ""]),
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
        } catch {}
        sorted += 1;
      },
      ...sortableOptions,
    });
  };

  $effect(() => {
    editMode;
    sorted;
    chatFolders.length;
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
      chatFolders.map((f) => [f.id, f.name ?? ""]),
    );
    chatFoldersQuery.refresh();
  };

  const handleToggleFolderFold = async (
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
      await alertSelect([language.changeFolderColor, language.cancel]),
      10,
    );
    if (sel === 0) {
      const colorSel = parseInt(await alertSelect([...FOLDER_COLORS]), 10);
      const color = FOLDER_COLORS[colorSel];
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
    const d = await alertConfirm(`${language.removeConfirm}${folder.name ?? ""}`);
    if (!d) return;
    const sql = await getSqlStorage();
    await sql.chat.folder.delete(chaId, folder.id);
    chatFolders = chatFolders.filter((_, idx) => idx !== folderIdx);
    chats = chats.map((chat) =>
      chat.folderId === folder.id ? { ...chat, folderId: undefined } : chat,
    );
    lastFolderNamesJson = JSON.stringify(
      chatFolders.map((f) => [f.id, f.name ?? ""]),
    );
    chatFoldersQuery.refresh();
    chatsQuery.refresh();
  };

  const handleKeyActivate = (e: KeyboardEvent) => {
    if (e.key === "Enter") {
      (e.currentTarget as HTMLElement).click();
    }
  };

  const toggleEditMode = () => {
    editMode = !editMode;
  };

  const handleChatMenu = async (
    chat: SqlChatListItem,
    chatIdx: number,
  ) => {
    const option = await alertChatOptions();
    switch (option) {
      case 0: {
        await duplicateChat($selectedCharID, chatIdx, { selectNew: true });
        break;
      }
      case 1: {
        if (!chat.id) break;
        const sql = await getSqlStorage();
        const isCurrent = chat.id === activeSelection.chatId;
        const currentBind = isCurrent
          ? (activeChatQuery.data?.bindedPersona ?? "")
          : ((await sql.chat.read(chat.id, "bindedPersona"))
              .bindedPersona ?? "");
        if (currentBind) {
          const confirm = await alertConfirm(
            language.doYouWantToUnbindCurrentPersona,
          );
          if (confirm) return;
          if (isCurrent) {
            void updateActiveChat({ bindedPersona: "" });
          } else {
            await sql.chat.update(chat.id, { bindedPersona: "" });
          }
          alertNormal(language.personaUnbindedSuccess);
        } else {
          const confirm = await alertConfirm(
            language.doYouWantToBindCurrentPersona,
          );
          if (!confirm) return;
          const currentPersona = activePersonaQuery.data;
          if (!currentPersona) {
            console.warn("activePersona is null");
            return;
          }

          if (isCurrent) {
            void updateActiveChat({ bindedPersona: currentPersona.id });
          } else {
            await sql.chat.update(chat.id, {
              bindedPersona: currentPersona.id,
            });
          }
          alertNormal(language.personaBindedSuccess);
        }
        break;
      }
      case 2: {
        changeChatTo(chatIdx);
        const { createMultiuserRoom } = await import("src/ts/sync/multiuser");
        void createMultiuserRoom();
        break;
      }
      case 3: {
        const { createWindowsChatShortcut } = await import(
          "src/ts/desktop/windowsShortcut"
        );
        await createWindowsChatShortcut($selectedCharID, chatIdx);
        break;
      }
      case 4: {
        const chaId = activeSelection.chaId;
        if (!chat.id || !chaId) break;
        try {
          const { renameChatWithAI } = await import("src/ts/process/chat/chatTitle");
          await renameChatWithAI({
            characterId: chaId,
            chatId: chat.id,
          });
        } catch (error) {
          alertError(error instanceof Error ? error : String(error));
        }
        break;
      }
    }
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
      alertError(language.errors.onlyOneChat);
      return;
    }
    const d = await alertConfirm(`${language.removeConfirm}${chat.name}`);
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
        const next = remaining[0] ?? null;
        if (next) {
          selectChat(next.id);
          releaseInactiveChatMessages(() => getProtectedChatIds([next.id]));
        } else {
          selectChat(null);
        }
      }
      chatsQuery.refresh();
      displayController.reload();
    }
  };
</script>

{#snippet actionButton(onclick: (e: MouseEvent) => void, Icon: typeof MenuIcon, mr = true)}
  <div
    role="button"
    tabindex="0"
    onkeydown={handleKeyActivate}
    class="text-textcolor2 hover:text-green-500 {mr
      ? 'mr-1'
      : ''} cursor-pointer"
    {onclick}
  >
    <Icon size={18} />
  </div>
{/snippet}

{#snippet chatItem(chat: SqlChatListItem, chatIdx: number, inFolder = false)}
  <button
    data-risu-chat-idx={chatIdx}
    onclick={() => {
      if (!editMode) {
        changeChatTo(chatIdx);
        displayController.reload();
      }
    }}
    class="{inFolder
      ? 'risu-chats '
      : ''}rs-sidechat-item flex items-center text-textcolor border-solid border-0 border-darkborderc p-2 cursor-pointer rounded-md [content-visibility:auto] [contain-intrinsic-size:40px]"
    class:bg-selected={chatIdx === activeChatIndex}
  >
    {#if editMode}
      <TextInput
        bind:value={chats[chatIdx].name}
        className="grow min-w-0"
        padding={false}
      />
    {:else}
      <span class="flex items-center min-w-0 gap-1.5">
        <span class="truncate">{chat.name}</span>
      </span>
    {/if}
    <div class="rs-sidechat-actions grow flex justify-end">
      {@render actionButton(() => handleChatMenu(chat, chatIdx), MenuIcon)}
      {@render actionButton(toggleEditMode, PencilIcon)}
      {@render actionButton((e) => handleExportChat(e, chat), DownloadIcon)}
      {@render actionButton(
        (e) => handleDeleteChat(e, chat),
        TrashIcon,
        false,
      )}
    </div>
  </button>
{/snippet}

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
        const docs =
          (await sql.character.readMany?.(memberIds, ["firstMessage"])) ?? [];
        const firstMessages = new Map(
          docs.map((d) => [d.chaId, d.firstMessage ?? ""]),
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
      displayController.reload();
    }}
  >
    <PlusIcon size={16} />
    <span>{language.newChat}</span>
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
          {@const folderChats = chats
            .map((chat, idx) => ({ chat, idx }))
            .filter(({ chat }) => chat.folderId === folder.id)}
          <div
            data-risu-chat-folder-idx={i}
            class="rs-sidechat-folder flex flex-col mb-2 border-solid border-1 border-darkborderc cursor-pointer rounded-md"
          >
            <!-- folder header -->
            <button
              onclick={() => {
                if (!editMode) {
                  void handleToggleFolderFold(folder, i);
                }
              }}
              class="rs-sidechat-folder-header flex items-center text-textcolor border-solid border-0 border-darkborderc p-2 cursor-pointer rounded-md"
              class:bg-red-900={folder.color === "red"}
              class:bg-yellow-900={folder.color === "yellow"}
              class:bg-green-900={folder.color === "green"}
              class:bg-blue-900={folder.color === "blue"}
              class:bg-indigo-900={folder.color === "indigo"}
              class:bg-purple-900={folder.color === "purple"}
              class:bg-pink-900={folder.color === "pink"}
            >
              {#if editMode}
                <TextInput
                  bind:value={chatFolders[i].name}
                  className="grow min-w-0"
                  padding={false}
                />
              {:else}
                <span class="truncate">{folder.name}</span>
              {/if}
              <div class="grow flex justify-end">
                {@render actionButton(
                  (e) => handleFolderMenu(e, folder, i),
                  MenuIcon,
                )}
                {@render actionButton(toggleEditMode, PencilIcon)}
                {@render actionButton(
                  (e) => handleDeleteFolder(e, folder, i),
                  TrashIcon,
                  false,
                )}
              </div>
            </button>
            <!-- chats in folder -->
            <div
              class="risu-chat flex flex-col w-full text-textcolor border-solid border-0 border-darkborderc p-2 cursor-pointer rounded-md {folder.folded
                ? 'hidden'
                : ''}"
            >
              {#if folderChats.length === 0}
                <span class="no-sort flex justify-center text-textcolor2"
                  >Empty</span
                >
                <div></div>
              {:else}
                {#each folderChats as { chat, idx } (chat.id)}
                  {@render chatItem(chat, idx, true)}
                {/each}
              {/if}
            </div>
          </div>
        {/each}
      </div>
      <!-- chat without folder div -->
      <div class="risu-chat flex flex-col">
        {#each chats as chat, i (chat.id)}
          {#if !chat.folderId || !validFolderIds.has(chat.folderId)}
            {@render chatItem(chat, i, false)}
          {/if}
        {/each}
      </div>
    </div>
  {/key}

  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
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
    <div
      class="rs-sidechat-toolbar flex items-center px-1 py-1.5 shrink-0 border-b border-darkborderc/40 gap-2 mb-2"
    >
      <button
        class="text-textcolor2 hover:text-green-500 mr-1 cursor-pointer"
        onclick={async () => {
          const { exportAllChats } = await import("src/ts/process/chat/io");
          await exportAllChats();
        }}
      >
        <DownloadIcon size={18} />
      </button>
      <button
        class="text-textcolor2 hover:text-green-500 mr-1 cursor-pointer"
        onclick={async () => {
          const { importChat } = await import("src/ts/process/chat/io");
          await importChat();
        }}
      >
        <HardDriveUploadIcon size={18} />
      </button>
      <button
        class="text-textcolor2 hover:text-green-500 mr-1 cursor-pointer"
        onclick={toggleEditMode}
      >
        <PencilIcon size={18} />
      </button>
      <button
        class="text-textcolor2 hover:text-green-500 mr-1 cursor-pointer"
        title={language.branchGraphTitle}
        onclick={async () => {
          const targetChatId = activeSelection.chatId;
          if (!targetChatId) return;
          const { preLoadChat } =
            await import("src/ts/process/coldstorage/coldstorage.svelte");
          await preLoadChat({ full: true });
          if (activeSelection.chatId !== targetChatId) return;
          alertStore.set({
            type: "branches",
            msg: targetChatId,
          });
        }}
      >
        <SplitIcon size={18} />
      </button>
      <button
        class="text-textcolor2 hover:text-green-500 mr-1 cursor-pointer"
        onclick={() => {
          $bookmarkListOpen = true;
        }}
      >
        <BookmarkCheckIcon size={18} />
      </button>
      <button
        class="ml-auto text-textcolor2 hover:text-green-500 mr-1 cursor-pointer"
        onclick={() => void handleCreateFolder()}
      >
        <FolderPlusIcon size={18} />
      </button>
    </div>

    <div class="flex-1 min-h-0 overflow-y-auto flex flex-col gap-2 pr-0.5">
      {#if activeSelection.chaId !== "§playground"}
        <Toggles noContainer />
      {/if}
      {#if characterQuery.data?.type === "group"}
        <div class="flex mt-2 items-center">
          <CheckInput
            check={groupChar?.orderByOrder ?? false}
            onChange={(v: boolean) =>
              void updateActiveCharacter({ orderByOrder: v } as unknown as CharacterUpdate)}
            name={language.orderByOrder}
          />
        </div>
      {/if}
    </div>
  </div>
</div>