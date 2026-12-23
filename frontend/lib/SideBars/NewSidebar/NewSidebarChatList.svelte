<script lang="ts">
  import { v4 } from "uuid";
  import {
    ChevronDownIcon,
    ChevronRightIcon,
    EllipsisIcon,
    FolderIcon,
    FolderPlusIcon,
    PencilIcon,
    PlusIcon,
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
  import { persistNewChatMessages } from "src/ts/storage/sql/messagePersistence";
  import { releaseInactiveChatMessages } from "src/ts/storage/sql/chatMemoryControl";
  import { getProtectedChatIds } from "src/ts/memory/chatWorkingSet";
  import { pruneChatTargets } from "src/ts/chat/chatTabs.svelte";
  import { duplicateChat } from "src/ts/process/chat/io";
  import {
    alertChatOptions,
    alertConfirm,
    alertError,
  } from "src/ts/gui/alert";
  import { readSideChatCharacterInfo } from "../sideChatListHelpers";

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
  const chats = $derived<SqlChatListItem[]>(chatsQuery.data ?? []);
  const chatFolders = $derived<ChatFolder[]>(chatFoldersQuery.data ?? []);
  const validFolderIds = $derived(new Set(chatFolders.map((f) => f.id)));

  let editingChatId = $state<string | null>(null);
  let editingChatName = $state("");

  /**
   * Switches the active chat session and releases inactive chat messages.
   * 활성 채팅 세션을 전환하고 비활성 채팅 메시지를 메모리에서 해제함.
   *
   * @param chatId - Target chat identifier. 대상 채팅 ID.
   */
  function handleSelectChat(chatId: string | undefined): void {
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
    chatsQuery.refresh();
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
    chatFoldersQuery.refresh();
  }

  /**
   * Toggles the folded state of a chat folder.
   * 채팅 폴더의 접힘 상태를 전환함.
   *
   * @param folder - Target chat folder. 대상 채팅 폴더.
   */
  async function handleToggleFolder(folder: ChatFolder): Promise<void> {
    const chaId = activeSelection.chaId;
    if (!chaId) return;
    const sql = await getSqlStorage();
    await sql.chat.folder.update(chaId, folder.id, { folded: !folder.folded });
    chatFoldersQuery.refresh();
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
    chatFoldersQuery.refresh();
    chatsQuery.refresh();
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
    chatsQuery.refresh();
  }

  /**
   * Opens the chat options menu for duplicate, rename by AI, or export actions.
   * 복제, AI 제목 변경 등의 채팅 옵션 메뉴를 염.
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
      chatsQuery.refresh();
      return;
    }
    if (option === 4 && chat.id && activeSelection.chaId) {
      try {
        const { renameChatWithAI } = await import(
          "src/ts/process/chat/chatTitle"
        );
        await renameChatWithAI({
          characterId: activeSelection.chaId,
          chatId: chat.id,
        });
        chatsQuery.refresh();
      } catch (error) {
        void alertError(error instanceof Error ? error : String(error));
      }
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
    chatsQuery.refresh();
  }
</script>

{#snippet chatRow(chat: SqlChatListItem, chatIdx: number)}
  {@const isActive = chat.id === activeSelection.chatId}
  <div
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
          title="Rename"
          aria-label="Rename chat"
          class="p-1 rounded text-textcolor2 hover:text-textcolor hover:bg-bgcolor/60 cursor-pointer"
        >
          <PencilIcon size={12} />
        </button>
        <button
          type="button"
          onclick={(event) => {
            void handleChatOptions(event, chat, chatIdx);
          }}
          title="More options"
          aria-label="Chat options"
          class="p-1 rounded text-textcolor2 hover:text-textcolor hover:bg-bgcolor/60 cursor-pointer"
        >
          <EllipsisIcon size={12} />
        </button>
        <button
          type="button"
          onclick={(event) => {
            void handleDeleteChat(event, chat);
          }}
          title="Delete"
          aria-label="Delete chat"
          class="p-1 rounded text-textcolor2 hover:text-red-400 hover:bg-bgcolor/60 cursor-pointer"
        >
          <Trash2Icon size={12} />
        </button>
      </div>
    {/if}
  </div>
{/snippet}

<div class="flex flex-col flex-1 min-h-0 gap-1.5">
  <div class="flex items-center gap-1.5 shrink-0">
    <button
      type="button"
      onclick={() => {
        void handleCreateChat();
      }}
      data-testid="new-sidebar-new-chat"
      class="flex-1 flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg text-xs font-medium text-textcolor2 hover:text-textcolor bg-bgcolor/60 hover:bg-selected/60 border border-borderc/40 transition-colors cursor-pointer"
    >
      <PlusIcon size={14} />
      <span>{m.newChat()}</span>
    </button>
    <button
      type="button"
      onclick={() => {
        void handleCreateFolder();
      }}
      title="New folder"
      aria-label="New folder"
      class="h-8 w-8 shrink-0 rounded-lg flex items-center justify-center text-textcolor2 hover:text-textcolor hover:bg-selected/60 transition-colors cursor-pointer"
    >
      <FolderPlusIcon size={15} />
    </button>
  </div>

  <div class="flex-1 min-h-0 overflow-y-auto flex flex-col gap-0.5 pr-0.5">
    {#each chatFolders as folder (folder.id)}
      {@const folderChats = chats
        .map((chat, idx) => ({ chat, idx }))
        .filter((entry) => entry.chat.folderId === folder.id)}
      <div class="flex flex-col">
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
          <span class="flex-1 truncate">{folder.name ?? "Folder"}</span>
          <button
            type="button"
            onclick={(event) => {
              void handleDeleteFolder(event, folder);
            }}
            title="Delete folder"
            aria-label="Delete folder"
            class="p-0.5 rounded opacity-0 group-hover:opacity-100 text-textcolor2 hover:text-red-400 transition-opacity cursor-pointer"
          >
            <Trash2Icon size={12} />
          </button>
        </div>
        {#if !folder.folded}
          <div class="flex flex-col gap-0.5 pl-3 ml-2.5 border-l border-borderc/40 my-0.5">
            {#each folderChats as entry (entry.chat.id)}
              {@render chatRow(entry.chat, entry.idx)}
            {/each}
          </div>
        {/if}
      </div>
    {/each}

    {#each chats as chat, idx (chat.id)}
      {#if !chat.folderId || !validFolderIds.has(chat.folderId)}
        {@render chatRow(chat, idx)}
      {/if}
    {/each}
  </div>
</div>
