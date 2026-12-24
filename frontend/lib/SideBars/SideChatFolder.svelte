<script lang="ts">
  import {
    MenuIcon,
    PencilIcon,
    TrashIcon,
  } from "@lucide/svelte";
  import type { ChatFolder } from "@risuai/protocol/domain/database.ts";
  import type { SqlChatListItem } from "@risuai/storage-core/sqlStorage";
  import TextInput from "../UI/GUI/TextInput.svelte";
  import SideChatActionButton from "./SideChatActionButton.svelte";
  import SideChatItem from "./SideChatItem.svelte";

  type EditableChatFolder = ChatFolder & { name: string };

  interface Props {
    folder: EditableChatFolder;
    folderIndex: number;
    chats: SqlChatListItem[];
    editMode: boolean;
    activeChatIndex: number;
    onToggleFold: (folder: ChatFolder, folderIndex: number) => void;
    onFolderMenu: (
      event: MouseEvent,
      folder: ChatFolder,
      folderIndex: number,
    ) => void;
    onDeleteFolder: (
      event: MouseEvent,
      folder: ChatFolder,
      folderIndex: number,
    ) => void;
    onToggleEdit: () => void;
    onSelectChat: (index: number) => void;
    onChatMenu: (chat: SqlChatListItem, index: number) => void;
    onRenameChatWithAI: (event: MouseEvent, chat: SqlChatListItem) => void;
    onExportChat: (event: MouseEvent, chat: SqlChatListItem) => void;
    onDeleteChat: (event: MouseEvent, chat: SqlChatListItem) => void;
  }

  let {
    folder,
    folderIndex,
    chats,
    editMode,
    activeChatIndex,
    onToggleFold,
    onFolderMenu,
    onDeleteFolder,
    onToggleEdit,
    onSelectChat,
    onChatMenu,
    onRenameChatWithAI,
    onExportChat,
    onDeleteChat,
  }: Props = $props();

  let folderChats = $derived(
    chats
      .map((chat, idx) => ({ chat, idx }))
      .filter(({ chat }) => chat.folderId === folder.id),
  );
</script>

<div
  data-risu-chat-folder-idx={folderIndex}
  class="rs-sidechat-folder flex flex-col mb-2 border-solid border-1 border-darkborderc cursor-pointer rounded-md"
>
  <button
    onclick={() => {
      if (!editMode) {
        onToggleFold(folder, folderIndex);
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
        bind:value={folder.name}
        className="grow min-w-0"
        padding={false}
      />
    {:else}
      <span class="truncate">{folder.name}</span>
    {/if}
    <div class="grow flex justify-end">
      <SideChatActionButton
        onClick={(event: MouseEvent) => {
          onFolderMenu(event, folder, folderIndex);
        }}
      >
        <MenuIcon size={18} />
      </SideChatActionButton>
      <SideChatActionButton onClick={onToggleEdit}>
        <PencilIcon size={18} />
      </SideChatActionButton>
      <SideChatActionButton
        margin={false}
        onClick={(event: MouseEvent) => {
          onDeleteFolder(event, folder, folderIndex);
        }}
      >
        <TrashIcon size={18} />
      </SideChatActionButton>
    </div>
  </button>
  <div
    class="risu-chat flex flex-col w-full text-textcolor border-solid border-0 border-darkborderc p-2 cursor-pointer rounded-md {folder.folded
      ? 'hidden'
      : ''}"
  >
    {#if folderChats.length === 0}
      <span class="no-sort flex justify-center text-textcolor2">Empty</span>
      <div></div>
    {:else}
      {#each folderChats as { chat, idx } (chat.id)}
        <SideChatItem
          chat={chat}
          chatIdx={idx}
          inFolder
          {editMode}
          active={idx === activeChatIndex}
          onSelect={onSelectChat}
          onMenu={onChatMenu}
          onRenameWithAI={onRenameChatWithAI}
          {onToggleEdit}
          onExport={onExportChat}
          onDelete={onDeleteChat}
        />
      {/each}
    {/if}
  </div>
</div>
