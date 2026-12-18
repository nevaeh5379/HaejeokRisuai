<script lang="ts">
  import { v4 } from "uuid";
  import {
    DownloadIcon,
    PencilIcon,
    HardDriveUploadIcon,
    MenuIcon,
    TrashIcon,
    SplitIcon,
    BookmarkCheckIcon,
    PlusIcon,
  } from "@lucide/svelte";

import type { groupChat } from "@risuai/protocol/domain/database.ts";
import type { CharacterFields, CharacterUpdate } from "@risuai/protocol/domain/character.ts";
import type { SqlChatListItem } from "@risuai/storage-core/sqlStorage";
  import {
    selectedCharID,
    bookmarkListOpen,
  } from "src/ts/stores.svelte";
  import { displayController } from "src/ts/chatRender";
  import { activeSelection, selectChat } from "src/ts/storage/sql/activeSelection.svelte";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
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
    alertStore,
  } from "src/ts/alert";
  import { language } from "src/lang";
  import Toggles from "./Toggles.svelte";
  import { releaseInactiveChatMessages } from "src/ts/storage/sql/chatMemoryControl";
  import { getProtectedChatIds } from "src/ts/memory/chatWorkingSet";
  import { pruneChatTargets } from "src/ts/chatTabs.svelte";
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

  let chats = $state<SqlChatListItem[]>([]);
  let activeChatIndex = $derived(chats.findIndex((chat) => chat.id === activeSelection.chatId));

    /** Group-only fields are not typed CharacterFields keys; cast on read. */
    let groupChar = $derived(
        (characterQuery.data ?? null) as unknown as
            | (groupChat & { orderByOrder?: boolean })
            | null,
    )

  let listEle: HTMLDivElement | undefined = $state();
  let parentContainerEl: HTMLDivElement | undefined = $state();
  let bottomContainerEl: HTMLDivElement | undefined = $state();
  let separatorEl: HTMLDivElement | undefined = $state();
  let isResizing = $state(false);

  const MIN_CHAT_LIST_HEIGHT = 80;
  const MIN_BOTTOM_HEIGHT = 80;
  const STORAGE_KEY = "risu_sidechat_bottom_height";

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
          "src/ts/windowsShortcut"
        );
        await createWindowsChatShortcut($selectedCharID, chatIdx);
        break;
      }
      case 4: {
        const chaId = activeSelection.chaId;
        if (!chat.id || !chaId) break;
        try {
          const { renameChatWithAI } = await import("src/ts/process/chatTitle");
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

{#snippet chatItem(chat: SqlChatListItem, chatIdx: number)}
  <button
    data-risu-chat-idx={chatIdx}
    onclick={() => {
      if (!editMode) {
        changeChatTo(chatIdx);
        displayController.reload();
      }
    }}
    class="rs-sidechat-item flex items-center text-textcolor border-solid border-0 border-darkborderc p-2 cursor-pointer rounded-md [content-visibility:auto] [contain-intrinsic-size:40px]"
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

  <div
    class="flex flex-col mt-2 overflow-y-auto flex-1 min-h-[80px]"
    bind:this={listEle}
  >
    <div class="risu-chat flex flex-col">
      {#each chats as chat, i (chat.id)}
        {@render chatItem(chat, i)}
      {/each}
    </div>
  </div>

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
            await import("src/ts/process/coldstorage.svelte");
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